import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {execFileSync,spawn} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,chmodSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import http from 'node:http';
import https from 'node:https';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {generateKeyPair,exportJWK,SignJWT} from 'jose';
import {viewerArgs} from '../apps/gateway/viewer.js';

test('viewer command allowlist',()=>{
  for(const args of [{op:'browser_files'},{op:'key',tab:1,key:'Control+O'},{op:'open',url:'file:///etc'},{op:'tap',tab:1,x:-1,y:1}]){
    assert.throws(()=>viewerArgs(args));
  }
  assert.deepEqual(viewerArgs({op:'take',viewer:'fake'}),{op:'take'});
});

test('mobile OIDC, IAM, desktop, takeover, input and return',{timeout:60000},async t=>{
  const dir=mkdtempSync(tmpdir()+'/abb-phone-');
  const cert=dir+'/cert.pem',key=dir+'/key.pem';
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore'});
  const env={...process.env,NODE_EXTRA_CA_CERTS:cert,ABB_CONNECTED_DIR:dir,ABB_GATEWAY_SOCKET:dir+'/run/bridge.sock'};
  mkdirSync(dir+'/run');chmodSync(dir+'/run',0o2750);
  const {privateKey,publicKey}=await generateKeyPair('RS256');
  const jwk=await exportJWK(publicKey);
  let denied=false,subject='alice';
  const provider=https.createServer({key:readFileSync(key),cert:readFileSync(cert)},async(req,res)=>{
    const reply=data=>res.end(JSON.stringify(data));
    let body='';for await(const chunk of req)body+=chunk;
    if(req.url==='/device'){
      assert.equal(new URLSearchParams(body).get('scope'),'openid');
      return reply({user_code:'DEMO',verification_uri:issuer+'/verify',device_code:'fixture',interval:1,expires_in:60});
    }
    if(req.url==='/keys')return reply({keys:[{...jwk,kid:'test'}]});
    if(req.url==='/decide')return reply({allowed:!denied,reason:denied?'deny':'granted',id:'1',revision:'1',expires:Date.now()+3000});
    reply({id_token:await new SignJWT({}).setIssuer(issuer).setAudience('test').setSubject(subject)
      .setIssuedAt().setExpirationTime('5m').setProtectedHeader({alg:'RS256',kid:'test'}).sign(privateKey)});
  });
  const site=http.createServer((req,res)=>res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><input style="position:absolute;left:0;top:0;width:240px;height:60px" oninput="document.title=this.value">'));
  const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return '127.0.0.1:'+s.address().port;};
  const issuer='https://'+await listen(provider),target='http://'+await listen(site);
  const temp=http.createServer(),host=await listen(temp);
  temp.close();await once(temp,'close');
  const origin='https://'+host;
  writeFileSync(dir+'/auth.json',JSON.stringify({strategy:'oidc',issuer,clientId:'test',jwksUri:issuer+'/keys',
    deviceEndpoint:issuer+'/device',tokenEndpoint:issuer+'/token',authorization:{issuer,mode:'enforce',endpoint:issuer+'/decide',credential:'a'.repeat(43)}}));
  writeFileSync(dir+'/gateway.json',JSON.stringify({viewer:true,tls:{certFile:cert,keyFile:key},publicUrl:'wss://'+host+'/device',port:Number(host.split(':')[1])}));
  const server=spawn(process.execPath,['apps/gateway/index.js','serve-shared'],{env,stdio:['ignore','pipe','inherit']});
  let pc,browser;
  t.after(async()=>{await browser?.close();pc?.stdin.end();server.kill();site.close();provider.close();rmSync(dir,{recursive:true,force:true});});
  await once(server.stdout,'data');
  let credential;
  const local=(path,data={})=>new Promise((resolve,reject)=>{
    const r=http.request({socketPath:env.ABB_GATEWAY_SOCKET,method:'POST',path,headers:{authorization:'Bearer '+credential}},res=>{
      let s='';res.on('data',c=>s+=c);res.on('end',()=>resolve(JSON.parse(s)));
    });r.on('error',reject);r.end(JSON.stringify(data));
  });
  const flow=await local('/login');await delay(1100);
  credential=(await local('/poll',{ticket:flow.ticket})).credential;
  const inv=await local('/invite',{name:'Laptop Arch'});
  pc=spawn('work/desktop/desktop-test',['-test.run','TestDesktopHarness'],{env:{...env,SSL_CERT_FILE:cert,ABB_TEST_DESKTOP:'1'},stdio:['pipe','ignore','inherit']});
  pc.stdin.write('wss://'+host+'/device#'+inv.code+'\n');
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,ignoreHTTPSErrors:true});
  const shot=async name=>{if(process.env.PROOF)await page.screenshot({path:process.env.PROOF+'/'+name+'.png'});};
  page.setDefaultTimeout(7000);
  page.on('pageerror',e=>console.error(e.message));
  await page.goto(origin+'/viewer/');
  const click=id=>page.locator('#'+id).click();
  await page.locator('#start').waitFor();await shot('login');await click('start');
  await page.locator('#list button').waitFor();await shot('devices');
  const [cookie]=await page.context().cookies();assert.ok(cookie.httpOnly&&cookie.secure&&cookie.sameSite==='Strict');
  const [{device}]=await local('/devices');
  const agent=(name,args={})=>local('/call',{name,args,device});
  assert.ok((await agent('browser_viewer',{op:'take'})).error);
  await page.locator('#list button').click();
  await click('wake');await click('control');
  await page.fill('#address',target);await page.locator('#nav button').click();
  await page.locator('#frame').waitFor();
  await shot('viewer');
  assert.ok((await agent('browser_tabs')).isError);
  await page.locator('#frame').tap({position:{x:16,y:8}});
  await delay(350);
  await page.fill('#text','hola');await page.locator('#keyboard button').click();
  await delay(350);await click('control');await page.locator('#controls').waitFor({state:'hidden'});
  const tabs=await agent('browser_tabs');
  assert.equal(JSON.parse(tabs.content[0].text)[0].title,'hola');
  await agent('browser_request_human',{reason:'Verifica la página'});
  await page.locator('#help').waitFor();
  await click('control');await page.locator('#controls').waitFor();await click('control');
  await page.locator('#controls').waitFor({state:'hidden'});
  const instance='12345678-9012-3456-7890-123456789012';
  const child=await local('/call',{device,instance,create:true,name:'browser_wake',args:{}});
  assert.equal(JSON.parse(child.content[0].text).instance,'Hilo 1');
  await click('exit');await page.locator('#list button').click();
  await page.selectOption('#slot','1');
  await page.locator('#empty').filter({hasText:'Sin pestañas'}).waitFor();
  await page.selectOption('#slot','0');await page.locator('#frame').waitFor();
  await local('/call',{device,instance,name:'browser_release',args:{}});
  pc.stdin.write('lock\n');
  await page.locator('#frame').waitFor({state:'hidden'});
  assert.ok(await page.locator('#control').isHidden());
  denied=true;
  await click('exit');await page.locator('#message').filter({hasText:'sin acceso'}).waitFor();
  denied=false;
  await click('logout');subject='bob';await click('start');
  await page.locator('#list').filter({hasText:'Todavía'}).waitFor();
  const status=await page.evaluate(async device=>(await fetch('/viewer/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'take',device,slot:0})})).status,device);
  assert.equal(status,409);
});
