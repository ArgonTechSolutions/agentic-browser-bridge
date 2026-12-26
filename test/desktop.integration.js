import test from 'node:test';
import {chromium} from 'playwright-core';
import {point,scrollPointer,quietPointer,hintHelp,showHelp,viewerFrame,hasLocalHint} from '../apps/desktop/assist.mjs';
import {Recorder} from '../apps/desktop/record.mjs';
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {digest,secret} from "../apps/gateway/auth.js";
import {cp,mkdir,chmod,mkdtemp,rm,readFile,writeFile,readdir,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

test('a new move replaces a fading or paused cursor for the same participant',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium'});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const box={x:80,y:60,width:40,height:20};
  const cursors=page.locator('html > div[aria-hidden=true]');
  await point(page,box);
  await scrollPointer(page,300);
  await scrollPointer(page,-300);
  assert.equal(await cursors.count(),1);
  await sleep(3200);
  assert.equal(await cursors.count(),1);
  await quietPointer(page);
  // Hold the actual fade open to avoid racing its 190 ms duration.
  await page.waitForFunction(()=>{
    const fade=document.querySelector('html > div').getAnimations()[0];
    if(!fade)return false;
    fade.pause();
    return true;
  },null,{timeout:5000});
  await point(page,{...box,x:220});
  assert.equal(await cursors.count(),1);
  await quietPointer(page);
  await point(page,box);
  assert.equal(await cursors.count(),1);
  await point(page,box,false,{id:'peer',label:'Peer',color:'#345678'});
  await point(page,{...box,x:180});
  assert.equal(await cursors.count(),2);
  await quietPointer(page,null);
  assert.equal(await cursors.count(),1);
});

test('help hint leaves the site in front and instructions are isolated on demand',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium'});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.setContent('<button>Continue</button>');
  let review=false,ready=false;
  const clean=await page.screenshot();
  const dismiss=await hintHelp(page,()=>{review=true;});
  const desktop=await page.screenshot();
  assert.ok(!desktop.equals(clean));
  assert.ok((await viewerFrame(page)).equals(clean));
  assert.ok((await page.screenshot()).equals(desktop));
  await assert.rejects(viewerFrame(page,{clip:{x:0,y:0,width:0,height:0}}));
  assert.ok((await page.screenshot()).equals(desktop));
  await assert.rejects(new Recorder().start(page),/help request/);
  const bounds=await page.locator('html > div').boundingBox();
  await page.mouse.click(bounds.x+bounds.width/2+110,bounds.y+bounds.height/2);
  await sleep(100);
  assert.equal(review,true);
  assert.equal(ready,false);
  assert.equal(browser.contexts().length,1);
  assert.equal(await page.locator('html > div').count(),1);
  const help=await showHelp(browser,{tab:6,reason:'Local only',steps:[]},'Principal',{},()=>{ready=true;});
  assert.equal(await help.page.locator('p').textContent(),'Local only');
  assert.equal((await page.content()).includes('Local only'),false);
  await help.page.locator('#ready').evaluate(el=>el.click());
  assert.equal(ready,false);
  await help.page.locator('#ready').click();
  await sleep(100);
  assert.equal(ready,true);
  await help.close();
  await dismiss();
  assert.equal(hasLocalHint(page),false);
  assert.equal(await page.locator('html > div').count(),0);
  assert.equal(browser.contexts().length,1);
  const stale=await hintHelp(page);
  await page.goto('data:text/html,<p>Next document</p>');
  assert.equal(hasLocalHint(page),false);
  assert.ok((await viewerFrame(page)).equals(await page.screenshot()));
  await stale();
});

for (const shared of [false,true]) test((shared?'shared':'personal')+' desktop pairing, sleeping, wake, private takeover, release and re-wake', {timeout:60000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'abb-desk-'));
  const env={...process.env,ABB_CONNECTED_DIR:dir};
  const gateway='apps/gateway/index.js';
  const serverEnv={...env};
  if(shared){
    const socket=join(dir,'run','bridge.sock'),credential=secret();
    await mkdir(join(dir,'run'));
    await chmod(join(dir,'run'),0o2750);
    serverEnv.ABB_GATEWAY_SOCKET=env.ABB_GATEWAY_SOCKET=socket;
    env.ABB_CONNECTED_DIR=join(dir,'agent');
    await mkdir(env.ABB_CONNECTED_DIR,{mode:0o700});
    await writeFile(join(env.ABB_CONNECTED_DIR,'session.json'),JSON.stringify({credential,socket}),{mode:0o600});
    await writeFile(join(dir,'auth.json'),JSON.stringify({strategy:'tokens',accounts:[{id:'user',sha256:digest(credential)}]}));
  }
  const hub=spawn(process.execPath,[gateway,shared?'serve-shared':'serve','0'],{env:serverEnv,stdio:['ignore','pipe','inherit']});
  const agent=new Client({name:'desktop-test',version:'1'});
  const bytes=Buffer.alloc(280000,65);
  const hits=[];
  const site=http.createServer((req,res)=>{
    if(req.url!=='/favicon.ico')hits.push(req.url);
    res.setHeader('Cache-Control','no-store');
    if(req.url==='/report'){res.setHeader('Content-Disposition','attachment; filename="sample.csv"');res.end(bytes);return;}
    res.end(`<!doctype html><html lang="es"><meta charset="utf-8"><title>Fixture</title>
      <style>
        body{margin:0;display:grid;place-items:center;height:100vh;background:#edf2f5;color:#193347;font:14px system-ui}
        main{width:420px;padding:32px;background:white;border:1px solid #d9e3eb;border-radius:20px;box-shadow:0 12px 40px #13334d0a}
        small{font-weight:700;letter-spacing:2px;color:#007466}
        h1{letter-spacing:-1px;margin:8px 0 20px;font-size:26px}
        section{display:flex;gap:14px}
        button{font:600 15px system-ui;flex:1;color:#264258;background:white;border:1px solid #cbd8e0;border-radius:9px;padding:14px}
        button[aria-pressed=true]{background:#e0f6ef;color:#006454;border-color:#16977e}
        button:disabled{color:#86949d;background:#f2f5f7}
        footer{margin-top:30px;color:#557084}
        a,input{position:absolute;top:110vh}a{left:20px}input{left:150px}
      </style>
      <main><small>BROWSER BRIDGE</small><h1>Prueba de interacción</h1>
      <section><button id="toggle">Vista previa</button><button id="apply">Aplicar cambios</button></section>
      <footer>Elige una acción para continuar.</footer></main>
      <a href="/report">Download</a><input type="file" onchange="document.title=this.files[0].size">
      <script>for(const b of document.querySelectorAll('button'))b.onclick=()=>{
        for(const item of document.querySelectorAll('button'))item.setAttribute('aria-pressed',item===b);
        if(b.id==='apply')document.getElementById('toggle').disabled=true;
        document.querySelector('footer').textContent=b.id==='toggle'?'Vista previa activa.':'Cambios aplicados.';
      }</script></html>`);
  });
  let pc,proxy;
  t.after(async()=>{
    await agent.close();
    pc?.stdin.end();
    if (pc?.exitCode===null) await once(pc,'exit');
    hub.kill();
    site.close();
    proxy?.close();
    await rm(dir,{recursive:true,force:true});
  });
  const port=Number(/port (\d+)/.exec(String((await once(hub.stdout,'data'))[0]))[1]);
  const cert=join(dir,'cert.pem'),key=join(dir,'key.pem');
  const run=promisify(execFile);
  await run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert]);
  proxy=tls.createServer({key:await readFile(key),cert:await readFile(cert)},socket=>{
    const upstream=net.connect(port,'127.0.0.1');
    socket.on('error',()=>upstream.destroy());
    upstream.on('error',()=>socket.destroy());
    socket.on('close',()=>upstream.destroy());
    upstream.on('close',()=>socket.destroy());
    socket.pipe(upstream).pipe(socket);
  });
  proxy.listen(0,'127.0.0.1');
  await once(proxy,'listening');
  site.listen(0,'127.0.0.1');
  await once(site,'listening');
  const {stdout}=await run(process.execPath,[gateway,'invite','Desktop','wss://127.0.0.1:'+proxy.address().port+'/device'],{env});
  pc=spawn('work/desktop/desktop-test',['-test.run','TestDesktopHarness'],{env:{...env,SSL_CERT_FILE:cert,ABB_TEST_DESKTOP:'1'},stdio:['pipe','pipe','inherit']});
  let log='';
  pc.stdout.on('data',b=>{log+=b;});
  pc.stdin.write(stdout);
  await agent.connect(new StdioClientTransport({command:process.execPath,args:[gateway,'mcp'],env}));
  const call=async(name,args={})=>{
    const r=await agent.callTool({name,arguments:args});
    assert.ok(!r.isError,r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  async function until(fn) {
    for(let i=0;i<80;i++){const value=await fn();if(value)return value;await sleep(100);}
    assert.fail('Timed out waiting for '+fn);
  }
  const online=async()=> (await call('browser_devices')).devices.find(d=>d.online);
  const {device}=await until(online);
  await call('browser_select_device',{device});
  const tasks='/proc/'+pc.pid+'/task/';
  const children=async()=> (await Promise.all((await readdir(tasks)).map(tid=>readFile(tasks+tid+'/children','utf8').catch(()=>'')))).join('').trim();
  assert.equal((await call('browser_status')).phase,'sleeping');
  assert.equal(await children(),'');
  assert.equal((await call('browser_wake')).phase,'running');
  const {tab,status}=await call('browser_open',{url:'http://127.0.0.1:'+site.address().port});
  assert.equal(status,200);
  assert.ok(await children());
  await until(()=>log.includes('PEERS') && log.includes('Desktop true true'));
  if(shared){
    const clients=await Promise.all(['one','two'].map(async label=>{
      const client=new Client({name:label,version:'1'});
      await client.connect(new StdioClientTransport({command:process.execPath,args:[gateway,'mcp'],env}));
      t.after(()=>client.close());
      const run=async(name,args={})=>{
        const r=await client.callTool({name,arguments:args});
        assert.ok(!r.isError,r.content[0].text);
        return JSON.parse(r.content[0].text);
      };
      await run('browser_select_device',{device});
      await run('browser_new_instance');
      assert.deepEqual(await run('browser_tabs'),[]);
      await run('browser_open',{url:'http://127.0.0.1:'+site.address().port+'/'+label});
      return run;
    }));
    for(const [i,label] of ['one','two'].entries()){
      const tabs=await clients[i]('browser_tabs');
      assert.equal(tabs.length,1);
      assert(tabs[0].url.endsWith('/'+label));
    }
    const childHelp=await clients[0]('browser_request_human',{reason:'Hold A'});
    assert(childHelp.humanLock && !childHelp.panel);
    assert.match(childHelp.instance,/^Hilo [12]$/);
    pc.stdin.write('thread '+childHelp.instance.split(' ')[1]+' help\n');
    assert.equal((await clients[1]('browser_tabs')).length,1);
    assert.equal((await clients[0]('browser_wait_for_human')).ready,true);
    await until(async()=>!(await clients[0]('browser_status')).humanLock);
    await Promise.all(clients.map(run=>run('browser_release')));
    assert.equal((await call('browser_tabs')).length,1);
    await call('browser_scroll',{tab,pixels:100});
    await call('browser_scroll',{tab,pixels:-100});
    const handoff=await call('browser_request_human',{tab,reason:'Local help',steps:[{text:'Check',selector:'#toggle'}]});
    assert(handoff.humanLock && handoff.helpAvailable && handoff.panel===false);
    pc.stdin.write('help\nhelp\n');
    assert((await call('browser_status')).humanLock);
    for(const name of ['browser_tabs','browser_downloads','browser_release'])
      assert((await agent.callTool({name,arguments:{}})).isError);
    assert(!log.includes('Un agente solicita ayuda'));
    const handback=call('browser_wait_for_human');
    await sleep(150);
    pc.stdin.write('share\n');
    assert.equal((await handback).ready,true);
    await until(async()=>!(await call('browser_status')).humanLock);
    assert.equal((await call('browser_tabs')).length,1);
    const rejected=agent.callTool({name:'browser_record_start',arguments:{tab}});
    await until(()=>log.includes('Grabar pestaña'));
    pc.stdin.write('record-no\n');
    assert((await rejected).isError);
    log=log.replaceAll('Grabar pestaña','previous');
    const start=call('browser_record_start',{tab});
    await until(()=>log.includes('Grabar pestaña'));
    pc.stdin.write('record-yes\n');
    assert((await start).recording);
    await sleep(550);
    await call('browser_click',{tab,selector:'#toggle'});
    await sleep(420);
    await call('browser_click',{tab,selector:'#apply'});
    await sleep(700);
    const blocked=await agent.callTool({name:'browser_click',arguments:{tab,selector:'#toggle'}});
    assert(blocked.isError && blocked.content[0].text.includes('disabled'));
    await sleep(1100);
    const take=await call('browser_record_stop');
    assert(take.frames>1 && take.events>0);
    const evidence=JSON.parse(await readFile(take.manifest,'utf8'));
    const arrival=evidence.events.find(e=>e.type==='pointermove');
    const press=evidence.events.find(e=>e.type==='pointerdown');
    assert(arrival && press && evidence.events.some(e=>e.type==='click'));
    assert(Math.hypot(arrival.x-press.x,arrival.y-press.y)<2);
    assert(press.epochSeconds-arrival.epochSeconds>=0.49);
    assert(evidence.frames.some(f=>f.epochSeconds>=arrival.epochSeconds && f.epochSeconds<press.epochSeconds));
    const presses=evidence.events.filter(e=>e.type==='pointerdown');
    assert.equal(presses.length,2);
    const secondMove=evidence.events.find(e=>e.type==='pointermove' && e.epochSeconds>press.epochSeconds);
    assert(presses[1].epochSeconds-secondMove.epochSeconds>=0.49);
    assert(evidence.frames.every(frame=>frame.metadata.timestamp===frame.epochSeconds));
    assert.equal(evidence.viewport.height%2,0);
    log=log.replaceAll('Grabar pestaña','previous');
    const discarded=call('browser_record_start',{tab});
    await until(()=>log.includes('Grabar pestaña'));
    pc.stdin.write('record-yes\n');
    assert((await discarded).recording);
    const helpDuringTake=await call('browser_request_human',{tab,reason:'Discard the take before showing help'});
    assert.ok(helpDuringTake.humanLock);
    assert((await agent.callTool({name:'browser_record_start',arguments:{tab}})).isError);
    pc.stdin.write('share\n');
    await until(async()=>!(await call('browser_status')).humanLock);
    assert((await agent.callTool({name:'browser_record_stop',arguments:{}})).isError);
    log=log.replaceAll('Grabar pestaña','previous');
    const lockTake=call('browser_record_start',{tab});
    await until(()=>log.includes('Grabar pestaña'));
    pc.stdin.write('record-yes\n');
    assert((await lockTake).recording);
    pc.stdin.write('lock\n');
    await until(async()=>(await call('browser_status')).humanLock);
    pc.stdin.write('share\n');
    await until(async()=>!(await call('browser_status')).humanLock);
    assert((await agent.callTool({name:'browser_record_stop',arguments:{}})).isError);
    if(process.env.ABB_TEST_TAKE)await cp(join(take.manifest,'..'),process.env.ABB_TEST_TAKE,{recursive:true});
  }
  await call('browser_click',{tab,selector:'a'});
  const download=await until(async()=>(await call('browser_downloads')).find(f=>f.ready));
  const saved=await call('browser_download',{id:download.id});
  assert.deepEqual(await readFile(saved.path),bytes);
  const {dir:uploads}=await call('browser_uploads');
  if(shared){
    const prefix=uploads.slice(0,-'uploads'.length);
    assert.ok(prefix.startsWith(env.ABB_CONNECTED_DIR+'/'));
    assert.ok(saved.path.startsWith(prefix+'downloads/'));
  }
  await writeFile(join(uploads,'report.csv'),bytes);
  await symlink(saved.path,join(uploads,'linked.csv'));
  for(const file of ['../key.pem','linked.csv']){
    assert.equal((await agent.callTool({name:'browser_upload',arguments:{file,tab,selector:'input'}})).isError,true);
  }
  await call('browser_upload',{file:'report.csv',tab,selector:'input'});
  assert.equal((await call('browser_tabs')).find(p=>p.tab===tab).title,String(bytes.length));
  assert.equal(log.match(/CONSENT/g)?.length,1);
  pc.stdin.write('private\n');
  await until(async()=>!await online());
  assert.equal((await agent.callTool({name:'browser_tabs',arguments:{}})).isError,true);
  pc.stdin.write('resume\n');
  await until(online);
  assert.ok((await call('browser_tabs')).some(page=>page.tab===tab));
  assert.deepEqual(await call('browser_downloads'),[]);
  assert.equal(log.match(/CONSENT/g)?.length,2);
  const second=await call('browser_open',{url:'http://127.0.0.1:'+site.address().port+'/second?item=2'});
  await call('browser_release');
  await until(async()=>(await call('browser_status')).phase==='sleeping');
  assert.equal(await children(),'');
  hits.length=0;
  assert.equal((await call("browser_wake")).phase,"running");
  const restored=await call('browser_tabs');
  assert.equal(restored.length,2);
  assert.ok(restored.every(t=>t.suspended && !t.visible && !t.url.includes('?')));
  assert.equal((await agent.callTool({name:'browser_snapshot',arguments:{tab}})).isError,true);
  assert.deepEqual(hits,[]);
  assert.equal((await call('browser_resume',{tab:second.tab})).tab,second.tab);
  assert.deepEqual(hits,['/second?item=2']);
  assert.equal((await call('browser_tabs')).find(t=>t.tab===tab).suspended,true);
  pc.stdin.write('sleep\n');
  await until(async()=>(await call('browser_status')).phase==='sleeping');
});
