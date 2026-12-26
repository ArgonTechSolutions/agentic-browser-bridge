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
  const site=http.createServer((req,res)=>res.writeHead(200,{'Content-Type':'text/html'}).end(`<!doctype html><meta charset="utf-8">
    <style>body{font:16px system-ui;background:#f8f8fb;color:#232034;margin:0}
    header{padding:20px;background:white;border-bottom:1px solid #ddd}
    main{padding:32px 20px;max-width:720px;margin:auto}input{width:100%;box-sizing:border-box;border:1px solid #ccc;padding:15px;border-radius:10px}
    small{color:#6454bd}h1{margin:8px 0 32px;font-size:32px;letter-spacing:-1px}</style>
    <header><b>Agenda</b></header><main><small>Mi espacio</small><h1>Próximas reuniones</h1>
    <input placeholder="Buscar reuniones" oninput="document.title=this.value"></main>`));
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
  const convert=inputs=>page.evaluate(async values=>{
    const {destination}=await import('/viewer/app.js');
    return values.map(v=>destination(v)?.url??null);
  },inputs);
  assert.deepEqual(await convert(['  example.org  ','www.example.com/a b?q=2#c','http://example.com',
    'localhost:8080','[::1]:8080','//example.org','cómo va el día','Argon']),
    ['https://example.org/','https://www.example.com/a%20b?q=2#c','http://example.com/',
      'http://localhost:8080/','http://[::1]:8080/','https://example.org/',
      'https://www.google.com/search?q=c%C3%B3mo+va+el+d%C3%ADa','https://www.google.com/search?q=Argon']);
  for(const url of await convert(['javascript:alert(1)','javascript:123','data:text/html,test','file:///etc','user:pass@example.org',
    'https://a:b@site.com','https://','https://foo bar','example.org:99999','   ']))assert.equal(url,null);
  const frame=page.locator('#frame');
  const fit=()=>page.waitForFunction(()=>{
    const img=document.getElementById('frame'),box=document.getElementById('screen');
    return img.complete&&img.naturalHeight===box.clientHeight&&img.naturalWidth===box.clientWidth;
  });
  const layout=async()=>{
    const {width,height}=page.viewportSize();
    const box=await page.locator('#screen').boundingBox();
    assert.ok(box.height>=height-116,JSON.stringify(box));
    assert.equal(box.width,width);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.documentElement.scrollHeight<=innerHeight));
  };
  await page.fill('#address','javascript:alert(1)');await click('go');
  assert.equal(await page.locator('#address').evaluate(a=>a.validity.valid),false);
  await page.fill('#address',target.slice(7));await click('go');
  await frame.waitFor();await page.locator('#fit').waitFor();await layout();await shot('viewer');
  await click('more');await shot('menu');await click('zoom');
  assert.ok(await frame.evaluate(i=>i.clientWidth===i.naturalWidth));
  await click('more');await click('zoom');await click('fit');await fit();await shot('mobile');
  await click('tabs');await click('new');
  await page.fill('#address','buscar en la web');
  assert.equal(await page.textContent('#go'),'Buscar');await shot('search');
  const search=[];
  await page.route('**/viewer/api',route=>{
    const args=route.request().postDataJSON();
    if(!['open','navigate'].includes(args.op))return route.continue();
    search.push([args.op,args.url]);
    return route.fulfill({json:{unavailable:true}});
  });
  await page.press('#address','Enter');
  await page.locator('#message').filter({hasText:'Acción no disponible'}).waitFor();
  assert.deepEqual(search,[['open','https://www.google.com/search?q=buscar+en+la+web']]);
  assert.equal(await page.inputValue('#address'),'buscar en la web');
  await page.unroute('**/viewer/api');
  await click('cancel');
  await page.fill('#address',target+'/actual');await page.press('#address','Enter');
  await page.waitForFunction(()=>!document.querySelector('#viewer').classList.contains('editing'));
  await click('tabs');assert.equal(await page.locator('#sites button').count(),1);await shot('tabs');
  await click('new');await page.fill('#address',target+'/segunda');await click('go');
  await page.locator('#count').filter({hasText:'2'}).waitFor();
  await click('tabs');await page.locator('#sites button').first().click();await fit();
  await click('tabs');await page.locator('#sites button').last().click();
  await page.locator('#fit').waitFor();
  page.once('dialog',d=>d.accept());await click('tabs');await click('close');
  await page.locator('#count').filter({hasText:'1'}).waitFor();await fit();
  for(const [width,height] of [[320,568],[844,390],[390,844]]){
    await page.setViewportSize({width,height});await layout();await shot('width-'+width);
  }
  assert.ok((await agent('browser_tabs')).isError);
  await frame.tap({position:{x:60,y:225}});
  await delay(350);
  await click('keys');await shot('keyboard');
  assert.ok(await page.locator('#nav').isHidden());
  await page.fill('#text','hola');await page.locator('#keyboard button').first().click();
  await delay(350);await click('control');await page.locator('#keys').waitFor({state:'hidden'});
  const tabs=await agent('browser_tabs');
  assert.equal(JSON.parse(tabs.content[0].text)[0].title,'hola');
  await page.locator('#frame').waitFor();await shot('watch');
  assert.ok(await page.locator('#address').isDisabled());
  assert.ok(await page.locator('#keys').isHidden());
  await agent('browser_request_human',{reason:'Verifica la página'});
  await page.locator('#help').waitFor();await shot('help');
  await click('control');await page.locator('#keys').waitFor();await click('control');
  await page.locator('#keys').waitFor({state:'hidden'});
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
