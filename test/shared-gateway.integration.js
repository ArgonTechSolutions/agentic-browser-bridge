import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {chmod, mkdir, mkdtemp, rm, readFile, writeFile, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import http from 'node:http';
import https from 'node:https';
import {WebSocket} from 'ws';
import {exportJWK,generateKeyPair,SignJWT} from 'jose';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {digest,secret} from '../apps/gateway/auth.js';

const gateway='apps/gateway/index.js';
const exec=promisify(execFile);
const cli=async (env,...args)=>JSON.parse((await exec(process.execPath,[gateway,...args],{env})).stdout);

async function setup(t) {
  const dir=await mkdtemp(join(tmpdir(),'abb-share-'));
  const socket=join(dir,'run','gateway.sock');
  const env={...process.env,ABB_CONNECTED_DIR:join(dir,'state'),ABB_GATEWAY_SOCKET:socket};
  const children=new Set();
  t.after(async ()=>{
    for(const child of children){child.kill('SIGKILL');await once(child,'exit');}
    await rm(dir,{recursive:true,force:true});
  });
  await mkdir(join(dir,'run'));
  await chmod(join(dir,'run'),0o2750);
  await mkdir(env.ABB_CONNECTED_DIR,{mode:0o700});
  async function serve(config) {
    await writeFile(join(env.ABB_CONNECTED_DIR,'auth.json'),JSON.stringify(config),{mode:0o600});
    const hub=spawn(process.execPath,[gateway,'serve-shared','0'],{env,stdio:['ignore','pipe','inherit']});
    children.add(hub);
    hub.once('exit',()=>children.delete(hub));
    const [line]=await Promise.race([once(hub.stdout,'data'),once(hub,'exit').then(()=>{throw Error('Startup failed');})]);
    const port=Number(String(line).match(/loopback port (\d+)/)[1]);
    assert.equal((await stat(socket)).mode & 0o777,0o660);
    return {port,hub};
  }
  async function user(id,credential) {
    const path=join(dir,id);
    await mkdir(path,{mode:0o700});
    if (credential) await writeFile(join(path,'session.json'),JSON.stringify({socket,credential}),{mode:0o600});
    return {...env,ABB_CONNECTED_DIR:path};
  }
  function post(path,credential,body={}) {
    return new Promise((resolve,reject)=>{
      const req=http.request({socketPath:socket,path,method:'POST',
        headers:credential?{authorization:'Bearer '+credential}:{}},res=>{
        let result='';
        res.on('data',chunk=>result+=chunk);
        res.on('end',()=>resolve([res.statusCode,JSON.parse(result)]));
      });
      req.on('error',reject);
      req.end(JSON.stringify(body));
    });
  }
  return {serve,user,post,dir,env};
}

test('shared gateway isolates two MCP clients, file operations and persistent ownership',{timeout:30000},async t=>{
  const {serve,user,post}=await setup(t);
  const a=secret(), b=secret();
  const config={strategy:'tokens',accounts:[{id:'alice',sha256:digest(a)},{id:'bob',sha256:digest(b)}]};
  const alice=await user('alice',a), bob=await user('bob',b);
  let {hub,port}=await serve(config);
  for (const token of [null,secret()]) assert.equal((await post('/devices',token))[0],401);
  const inviteA=await cli(alice,'invite','Laptop'),inviteB=await cli(bob,'invite','Laptop');
  async function handshake(message) {
    const ws=new WebSocket('ws://127.0.0.1:'+port+'/device');
    t.after(()=>ws.terminate());
    await once(ws,'open');
    ws.send(JSON.stringify(message));
    const [response]=await once(ws,'message');
    return {ws,data:JSON.parse(response)};
  }
  const pair=async ({code})=>(await handshake({type:'pair',code})).data;
  const [da,db]=await Promise.all([pair(inviteA),pair(inviteB)]);
  const calls=[];
  async function connect(record) {
    const {ws,data}=await handshake({...record,type:'connect'});
    assert.equal(data.type,'ready');
    ws.on('message',buf=>{
      const msg=JSON.parse(buf);
      calls.push(record.device);
      ws.send(JSON.stringify({id:msg.id,result:{content:[{type:'text',text:JSON.stringify({phase:'sleeping'})}]}}));
    });
    return ws;
  }
  await Promise.all([connect(da),connect(db)]);
  async function agent(env) {
    const client=new Client({name:'shared-test',version:'1'});
    await client.connect(new StdioClientTransport({command:process.execPath,args:[gateway,'mcp'],env}));
    t.after(()=>client.close());
    return async (name,args={},failure=false)=>{
      const r=await client.callTool({name,arguments:args});
      assert.equal(!!r.isError,failure);
      return failure?null:JSON.parse(r.content[0].text);
    };
  }
  const [ca,cb]=await Promise.all([agent(alice),agent(bob)]);
  for(const [call,own,other] of [[ca,da,db],[cb,db,da]]){
    assert.deepEqual((await call('browser_devices')).devices.map(d=>d.device),[own.device]);
    await call('browser_select_device',{device:other.device},true);
    await call('browser_select_device',{device:own.device});
    assert.equal((await call('browser_status')).phase,'sleeping');
  }
  const injected=await agent({...alice,ABB_DEVICE_ID:db.device});
  await injected('browser_status',{},true);
  await injected('browser_downloads',{},true);
  for(const path of ['/revoke','/call']){
    const spoof={device:da.device,owner:(await post('/identity',a))[1].owner,name:'browser_files',args:{op:'list'}};
    assert.deepEqual(await post(path,b,spoof),[400,{error:'Unknown device.'}]);
  }
  assert.deepEqual(calls,[da.device,db.device]);
  const folder=(await ca('browser_uploads')).dir;
  await writeFile(join(folder,'only-a.txt'),'fixture');
  assert.equal((await ca('browser_uploads')).files.length,1);
  assert.deepEqual((await cb('browser_uploads')).files,[]);
  assert.notEqual((await cb('browser_uploads')).dir,folder);
  hub.kill('SIGKILL');
  await once(hub,'exit');
  ({hub,port}=await serve(config));
  assert.deepEqual(await cli(alice,'devices'),[{device:da.device,name:'Laptop',online:false}]);
  const backup=await pair(await cli(alice,'invite','Backup'));
  const prefs={...alice,ABB_DEVICE_ID:da.device,ABB_FALLBACK_DEVICE_ID:backup.device};
  const auto=await agent(prefs);
  await auto('browser_status',{},true);
  const backupWS=await connect(backup);
  const view=await auto('browser_devices',{details:true});
  assert.deepEqual(view.devices.map(d=>d.state),['offline','sleeping']);
  assert.equal(view.selected,backup.device);
  assert.equal(view.pinned,false);
  assert.equal((await auto('browser_status')).phase,'sleeping');
  const ws=await connect(da);
  assert.equal((await auto('browser_devices')).selected,backup.device);
  const fresh=await agent(prefs);
  assert.equal((await fresh('browser_devices')).selected,da.device);
  assert.equal((await fresh('browser_status')).phase,'sleeping');
  const closed=once(backupWS,'close');
  await cli(alice,'revoke',backup.device);
  await closed;
  await auto('browser_status',{},true);
  assert.equal((await auto('browser_select_device',{device:da.device})).selected,da.device);
  assert.equal((await auto('browser_status')).phase,'sleeping');
  const close=once(ws,'close');
  await cli(alice,'revoke',da.device);
  assert.equal((await close)[0],4003);
  assert.deepEqual(await cli(alice,'devices'),[]);
  assert.equal((await cli(bob,'devices'))[0].device,db.device);
});

test('OIDC login via private terminal, issuer validation, logout and session isolation',{timeout:30000},async t=>{
  const {serve,user,post,dir,env}=await setup(t);
  const cert=join(dir,'cert.pem'),key=join(dir,'key.pem');
  await exec('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert]);
  env.NODE_EXTRA_CA_CERTS=cert;
  const external = process.env.ABB_TEST_POLICY;
  if (external) await writeFile(cert,await readFile(process.env.ABB_TEST_CA),{flag:'a'});
  const identities = {first:process.env.ABB_TEST_ONE ?? 'one', second:process.env.ABB_TEST_TWO ?? 'two'};
  const authority = process.env.ABB_TEST_ISSUER ?? 'https://identity.example.org';
  let operations=0, blocked=false;
  const {privateKey,publicKey}=await generateKeyPair('RS256');
  const jwk=await exportJWK(publicKey);
  let subject='first',bad='',polls=0;
  const provider=https.createServer({key:await readFile(key),cert:await readFile(cert)},async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/keys') return res.end(JSON.stringify({keys:[{...jwk,kid:'test'}]}));
    let body='';
    for await (const chunk of req) body+=chunk;
    if (req.url==='/decide') {
      assert.equal(req.headers.authorization,'Bearer '+'a'.repeat(43));
      const query=JSON.parse(body);
      assert.equal(query.issuer,authority);
      assert.ok(Object.values(identities).includes(query.subject));
      const allowed = query.action==='browser:operate' ? !blocked && ++operations!==3 :
        ['browser:login','browser:list','browser:pair'].includes(query.action);
      return res.end(JSON.stringify({allowed,id:'decision',revision:'1',
        reason:allowed?'granted':'no_grant',expires:Date.now()+3000}));
    }
    const fields=new URLSearchParams(body);
    assert.equal(fields.get('client_id'),'abb');
    if(req.url==='/device') {
      assert.equal(fields.get('scope'),'openid');
      return res.end(JSON.stringify({user_code:'TEST-CODE',verification_uri:issuer+'/verify',
        device_code:'fixture',interval:1,expires_in:60}));
    }
    assert.equal(req.url,'/token');
    assert.equal(fields.get('device_code'),'fixture');
    if(++polls===1) return res.writeHead(400).end(JSON.stringify({error:'authorization_pending'}));
    const id_token=await new SignJWT({email:'same@example.org',iam_subject:bad==='link'?undefined:identities[subject]}).setProtectedHeader({alg:'RS256',kid:'test'})
      .setSubject(subject).setAudience(bad==='aud'?'other':'abb').setIssuer(bad==='iss'?issuer+'/other':issuer)
      .setIssuedAt().setExpirationTime(bad==='exp'?'0s':'1m').sign(privateKey);
    res.end(JSON.stringify({id_token}));
  });
  provider.listen(0,'127.0.0.1');
  await once(provider,'listening');
  t.after(()=>provider.close());
  const issuer='https://127.0.0.1:'+provider.address().port;
  const {port}=await serve({strategy:'oidc',issuer,clientId:'abb',jwksUri:issuer+'/keys',
    authorization:{endpoint:external ?? issuer+'/decide',mode:'enforce',issuer:authority,
      subjectClaim:'iam_subject',credential:'a'.repeat(43)},
    deviceEndpoint:issuer+'/device',tokenEndpoint:issuer+'/token'});
  const one=await user('one'),two=await user('two');
  const login=async vars=>{
    const {stdout}=await exec('script',['-qec','node apps/gateway/index.js login','/dev/null'],{env:vars});
    assert.match(stdout,/TEST-CODE/);
    const path=join(vars.ABB_CONNECTED_DIR,'session.json');
    assert.equal((await stat(path)).mode & 0o777,0o600);
    const {credential}=JSON.parse(await readFile(path));
    assert.ok(!stdout.includes(credential));
    return credential;
  };
  const a=await login(one);
  assert.deepEqual(await cli(one,'devices'),[]);
  const invite=await cli(one,'invite','Test');
  async function handshake(msg) {
    const ws=new WebSocket('ws://127.0.0.1:'+port+'/device');
    t.after(()=>ws.terminate());
    await once(ws,'open');
    ws.send(JSON.stringify(msg));
    const [data]=await once(ws,'message');
    return [ws,JSON.parse(data)];
  }
  const [,record]=await handshake({type:'pair',code:invite.code});
  const [device]=await handshake({...record,type:'connect'});
  let delivered=0;
  device.on('message',buf=>{
    const {id,name}=JSON.parse(buf);
    assert.equal(name,'browser_status');
    delivered++;
    if (delivered===3) { blocked=true; return; }
    device.send(JSON.stringify({id,result:{content:[{type:'text',text:'ok'}]}}));
  });
  const client=new Client({name:'policy-test',version:'1'});
  await client.connect(new StdioClientTransport({command:process.execPath,args:[gateway,'mcp'],
    env:{...one,ABB_DEVICE_ID:record.device}}));
  t.after(()=>client.close());
  const run=async name=>client.callTool({name,arguments:{}});
  assert.equal((await run('browser_status')).content[0].text,'ok');
  assert.equal((await run('browser_status')).isError,true);
  assert.equal(delivered,1);
  assert.equal((await run('browser_status')).content[0].text,'ok');
  assert.equal((await run('browser_downloads')).isError,true);
  assert.equal((await run('browser_uploads')).isError,true);
  assert.equal(delivered,2);
  if (!external) {
    const closed=once(device,'close');
    assert.equal((await run('browser_status')).isError,true);
    await closed;
    assert.equal(delivered,3);
  }
  subject='second';
  const b=await login(two);
  const owner=async c=>(await post('/identity',c))[1].owner;
  assert.notEqual(await owner(a),await owner(b));
  assert.deepEqual(await cli(two,'devices'),[]);
  assert.equal((await post('/call',b,{device:record.device,name:'browser_status',args:{}}))[0],400);
  await exec(process.execPath,[gateway,'logout'],{env:one});
  assert.equal((await post('/devices',a))[0],401);
  assert.equal((await post('/devices',b))[0],200);
  for(bad of ['iss','aud','exp','link']){
    const [,flow]=await post('/login');
    assert.ok(flow.ticket);
    await new Promise(resolve=>setTimeout(resolve,1100));
    assert.equal((await post('/poll',null,{ticket:flow.ticket}))[0],401);
    assert.equal((await post('/poll',null,{ticket:flow.ticket}))[0],401);
  }
});

test('configured endpoint, proxy isolation and direct TLS', {timeout:20000},async t=>{
  const {network}=await import('../apps/gateway/network.js');
  const publicUrl='wss://bridge.example.org:8443/device';
  for (const invalid of [
    {listenHost:'0.0.0.0',publicUrl}, {listenHost:'0.0.0.0',trustedProxy:true},
    {port:65536},{tls:null},{listenHost:'localhost'},{host:'::1'},
    {publicUrl:'ws://bridge.example.org/device'},{publicUrl:publicUrl+'#secret'},
    {publicUrl:'wss://user@bridge.example.org/device'}, {tls:{keyFile:'relative'}}
  ]) assert.throws(()=>network(invalid));
  const proxied=network({listenHost:'0.0.0.0',trustedProxy:true,publicUrl,port:9999});
  assert.equal(proxied.port,9999);
  assert.equal(proxied.url,publicUrl);
  const {dir,env,user,serve}=await setup(t);
  const certFile=join(dir,'cert.pem'),keyFile=join(dir,'key.pem');
  await exec('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',keyFile,'-out',certFile]);
  await writeFile(join(env.ABB_CONNECTED_DIR,'gateway.json'),JSON.stringify({publicUrl,tls:{keyFile,certFile}}));
  const token=secret(),caller=await user('alice',token);
  const {port}=await serve({strategy:'tokens',accounts:[{id:'alice',sha256:digest(token)}]});
  const {stdout}=await exec(process.execPath,[gateway,'invite','Laptop'],{env:caller});
  const invitation=new URL(stdout.trim());
  const code=invitation.hash.slice(1);
  invitation.hash='';
  assert.equal(invitation.href,publicUrl);
  const ws=new WebSocket('wss://127.0.0.1:'+port+'/device',{ca:await readFile(certFile)});
  t.after(()=>ws.terminate());
  await once(ws,'open');
  ws.send(JSON.stringify({type:'pair',code}));
  assert.equal(JSON.parse((await once(ws,'message'))[0]).type,'paired');
});

test('policy adapter rejects unsafe configuration and fails closed without caching',async t=>{
  const {policyClient}=await import('../apps/gateway/authorization.js');
  const issuer='https://identity.example.org';
  const authorization={issuer,mode:'enforce',credential:'a'.repeat(43),endpoint:'https://policy.example.org/decide'};
  const config={strategy:'oidc',issuer,authorization};
  assert.equal(policyClient({strategy:'oidc'}),undefined);
  for (const patch of [{mode:'invalid'},{dnsServer:'not-an-ip'},{issuer:'https://other.example.org'},
      {endpoint:'http://policy.example.org'},{credential:''},{subjectClaim:'email'}])
    assert.throws(()=>policyClient({...config,authorization:{...authorization,...patch}}));
  assert.throws(()=>policyClient({...config,strategy:'tokens'}));
  let reply;
  t.mock.method(globalThis,'fetch',async()=>{
    if (!reply) throw Error('offline');
    return Response.json(reply);
  });
  const check=policyClient(config)({sub:'first'});
  const allow=()=>({id:'1',revision:'2',allowed:true,reason:'granted',expires:Date.now()+3000});
  reply=allow();
  await check('operate');
  for (reply of [undefined,{}, {...allow(),expires:Date.now()-1}, {...allow(),allowed:false}])
    await assert.rejects(check('operate'),/not authorized/);
  reply=allow();
  await check('operate');
  reply=undefined;
  await policyClient({...config,authorization:{...authorization,mode:'observe'}})({sub:'first'})('list');
});

test('private policy DNS keeps the TLS name and refuses ambiguous answers',async t=>{
  const {Resolver}=await import('node:dns');
  const {policyClient}=await import('../apps/gateway/authorization.js');
  const dir=await mkdtemp(join(tmpdir(),'policy-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cert=join(dir,'cert.pem'), key=join(dir,'key.pem');
  await exec('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=policy.invalid','-addext','subjectAltName=DNS:policy.invalid','-keyout',key,'-out',cert]);
  const tls=await import('node:tls');
  const original=tls.getCACertificates();
  tls.setDefaultCACertificates([...original,await readFile(cert,'utf8')]);
  t.after(()=>tls.setDefaultCACertificates(original));
  let requests=0;
  const server=https.createServer({key:await readFile(key),cert:await readFile(cert)},(req,res)=>{
    assert.equal(req.socket.servername,'policy.invalid');
    requests++;
    res.end(JSON.stringify({allowed:true,reason:'granted',id:'one',revision:'1',expires:Date.now()+3000}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  let answers=['127.0.0.1'];
  t.mock.method(Resolver.prototype,'resolve4',function(host,cb){
    assert.deepEqual(this.getServers(),['192.0.2.1']);
    queueMicrotask(()=>cb(null,answers));
  });
  const issuer='https://identity.invalid';
  const check=host=>policyClient({strategy:'oidc',issuer,authorization:{issuer,mode:'enforce',
    dnsServer:'192.0.2.1',credential:'a'.repeat(43),endpoint:'https://'+host+':'+server.address().port+'/decide'}})({sub:'one'})('list');
  await check('policy.invalid');
  await assert.rejects(check('wrong.invalid'),/not authorized/);
  answers.push('127.0.0.2');
  await assert.rejects(check('policy.invalid'),/not authorized/);
  assert.equal(requests,1);
});

test('renewable sessions rotate once, survive restart, pin identity and fail closed', {timeout:45000}, async t=>{
  const {serve,post,dir,env}=await setup(t);
  const cert=join(dir,'refresh.pem'),key=join(dir,'refresh.key');
  await exec('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert]);
  env.NODE_EXTRA_CA_CERTS=cert;
  const {privateKey,publicKey}=await generateKeyPair('RS256');
  const jwk=await exportJWK(publicKey);
  let count=0, mode='', next, revoked, grant=true;
  const provider=https.createServer({key:await readFile(key),cert:await readFile(cert)},async(req,res)=>{
    const reply=d=>res.end(JSON.stringify(d));
    res.setHeader('content-type','application/json');
    if(req.url==='/keys')return reply({keys:[{...jwk,kid:'refresh'}]});
    let raw='';
    for await(const b of req)raw+=b;
    const fields=new URLSearchParams(raw);
    if(req.url==='/decide')return reply({id:'a',revision:'1',expires:Date.now()+3000,
      allowed:grant,reason:grant?'granted':'no_grant'});
    if(req.url==='/device'){
      assert.equal(fields.get('scope'),'openid offline_access');
      return reply({device_code:'device',verification_uri:issuer+'/verify',user_code:'test',interval:1,expires_in:60});
    }
    if(req.url==='/revoke'){revoked=fields.get('token');return reply({});}
    if(fields.get('grant_type')==='refresh_token'){
      assert.equal(fields.get('refresh_token'),next);
      count++;
      if(mode==='invalid')return reply({error:'invalid_grant'});
      if(mode==='offline')return res.writeHead(503).end('{}');
    }
    const id_token=await new SignJWT({iam_subject:mode==='link'?'other':'account'})
      .setProtectedHeader({alg:'RS256',kid:'refresh'}).setIssuer(issuer)
      .setSubject(mode==='subject'?'other':'owner').setAudience('test').setIssuedAt().setExpirationTime(mode==='short'?'3s':'5m').sign(privateKey);
    if(mode==='norotation')return reply({id_token});
    next=secret();
    reply({id_token,refresh_token:next});
  });
  provider.listen(0,'127.0.0.1');
  await once(provider,'listening');
  t.after(()=>provider.close());
  const issuer='https://127.0.0.1:'+provider.address().port;
  const config={strategy:'oidc',issuer,clientId:'test',renewSessions:true,revocationEndpoint:issuer+'/revoke',
    deviceEndpoint:issuer+'/device',tokenEndpoint:issuer+'/token',jwksUri:issuer+'/keys',
    authorization:{mode:'enforce',issuer:'https://identity.invalid',subjectClaim:'iam_subject',
      credential:'a'.repeat(43),endpoint:issuer+'/decide'}};
  let {hub}=await serve(config);
  async function restart(){
    const exit=once(hub,'exit');hub.kill();await exit;
    ({hub}=await serve(config));
  }
  async function login(){
    const [,start]=await post('/login');
    await new Promise(resolve=>setTimeout(resolve,1100));
    const [status,data]=await post('/poll',null,{ticket:start.ticket});
    assert.equal(status,200);
    assert(!JSON.stringify(data).includes(next));
    return data.credential;
  }
  const a=await login();
  const directory=join(env.ABB_CONNECTED_DIR,'sessions');
  const file=join(directory,digest(a)+'.json');
  assert.equal((await stat(directory)).mode&0o777,0o700);
  assert.equal((await stat(file)).mode&0o777,0o600);
  const owner=(await post('/identity',a))[1].owner;
  await restart();
  const results=await Promise.all(Array.from({length:5},()=>post('/identity',a)));
  assert(results.every(([status,data])=>status===200 && data.owner===owner));
  assert.equal(count,1);
  assert.equal(JSON.parse(await readFile(file)).token,next);
  grant=false;
  assert.equal((await post('/devices',a))[0],400);
  grant=true;
  for (mode of ['offline','subject','link']) {
    await restart();
    const original=next;
    assert.equal((await post('/devices',a))[0],401);
    next=original;
  }
  mode='short';
  assert.equal((await post('/devices',a))[0],200);
  const before=count;
  await new Promise(resolve=>setTimeout(resolve,3100));
  mode='norotation';
  assert.equal((await post('/devices',a))[0],200);
  assert.equal(count,before+1);
  assert.equal((await post('/logout',a))[0],200);
  assert.equal(revoked,next);
  await restart();
  assert.equal((await post('/devices',a))[0],401);
  mode='';
  const b=await login();
  mode='invalid';
  await restart();
  assert.equal((await post('/devices',b))[0],401);
  await assert.rejects(stat(join(directory,digest(b)+'.json')),{code:'ENOENT'});
});
