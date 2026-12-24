import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import tls from 'node:tls';
import net from 'node:net';
import {once} from 'node:events';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {scryptSync} from 'node:crypto';
import {mkdtemp, rm, writeFile, stat, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {WebSocket} from 'ws';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {start} from '../src/server.js';

test('outbound device → gateway MCP → Chromium, reconnect, Human lock and revoke', {timeout:60000}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'abb-connected-'));
  const gateway = 'apps/gateway/index.js', device = 'apps/client/index.js';
  const env = {...process.env, ABB_CONNECTED_DIR:join(dir,'hub')};
  const cli = async (...args) => JSON.parse((await promisify(execFile)(process.execPath, [gateway,...args], {env})).stdout);
  const processes = new Set(), clients = [];
  let app, context, proxy;
  const waiting = Promise.withResolvers();
  let attempts = 0;
  const site = http.createServer((req,res) => {
    if (req.url === '/pending') {
      attempts++;
      waiting.resolve(res);
      return;
    }
    res.end('<title>Connected fixture</title><button>Test device</button>');
  });
  t.after(async () => {
    for (const client of clients) await client.close();
    await Promise.all([...processes].map(child => { child.kill('SIGKILL'); return once(child,'exit'); }));
    await app?.close();
    await context?.close();
    site.close();
    proxy?.close();
    await rm(dir, {recursive:true,force:true});
  });
  function launch(args, vars = env) {
    const child = spawn(process.execPath, args, {env:vars, stdio:['pipe','pipe','pipe']});
    processes.add(child);
    child.once('exit', () => processes.delete(child));
    return child;
  }
  async function waitFor(child, stream, pattern) {
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => reject(Error('Timeout waiting for ' + pattern)), 12000);
      child[stream].on('data', data => {
        const match = pattern.exec(String(data));
        if (match) { clearTimeout(timer); resolve(match); }
      });
      child.once('exit', () => { clearTimeout(timer); reject(Error('Exited before ' + pattern)); });
    });
  }
  site.listen(0,'127.0.0.1');
  await once(site,'listening');
  context = await chromium.launchPersistentContext(join(dir,'profile'), {executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    headless:true, args:['--no-sandbox','--remote-debugging-port=19224']});
  const passwordHash = '00'.repeat(16) + ':' + scryptSync('fixture', Buffer.alloc(16), 64).toString('hex');
  app = await start({passwordHash, port:0, socket:join(dir,'control.sock'), endpoint:'http://127.0.0.1:19224'});
  // Stand in only for the installed Docker launcher. Use the real stdio adapter and control socket.
  await writeFile(join(dir,'abb'), '#!/bin/sh\n[ "$1" = mcp ] && [ "$ABB_WORKSPACE" = dedicated ] || exit 2\nexec node src/mcp.js\n', {mode:0o700});
  const local = {...env, ABB_WORKSPACE:'dedicated', NODE_EXTRA_CA_CERTS:join(dir,'cert.pem'), ABB_CONNECTED_DIR:join(dir,'pc'), ABB_SOCKET:app.socket, PATH:dir+':'+process.env.PATH};
  let hub = launch([gateway,'serve','0']);
  const [,port] = await waitFor(hub,'stdout',/loopback port (\d+)/);
  // A disposable TLS terminator models the only route exposed by the reverse proxy.
  const cert = local.NODE_EXTRA_CA_CERTS, key = join(dir,'key.pem');
  await promisify(execFile)('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert]);
  proxy = tls.createServer({cert:await readFile(cert),key:await readFile(key)}, socket => {
    const upstream = net.connect(Number(port),'127.0.0.1');
    socket.on('error', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
    upstream.on('close', () => socket.destroy());
    socket.pipe(upstream).pipe(socket);
  });
  proxy.listen(0,'127.0.0.1');
  await once(proxy,'listening');
  const {code} = await cli('invite','PC');
  async function pair(vars) {
    const child = launch([device,'pair','wss://127.0.0.1:'+proxy.address().port+'/device'],vars);
    const exit = once(child,'exit');
    await waitFor(child,'stderr',/Type yes/);
    const prompt = waitFor(child,'stderr',/One-time/);
    child.stdin.write('yes\n');
    await prompt;
    child.stdin.end(code+'\n');
    return (await exit)[0];
  }
  assert.equal(await pair(local),0);
  assert.equal((await stat(join(dir,'pc','client.json'))).mode & 0o777,0o600);
  assert.equal(await pair({...local,ABB_CONNECTED_DIR:join(dir,'repeat')}),1);
  const paired = JSON.parse(await readFile(join(dir,'pc','client.json'),'utf8'));
  async function rejected(token) {
    const ws = new WebSocket(paired.address,{ca:await readFile(cert)});
    await once(ws,'open');
    const closed = once(ws,'close');
    ws.send(JSON.stringify({type:'connect',device:paired.device,token}));
    assert.equal((await closed)[0],4003);
  }
  await rejected('incorrect');
  const pc = launch([device,'run'],{...local, ABB_WORKSPACE:'other'});
  await waitFor(pc,'stderr',/Device online/);
  async function agent() {
    const client = new Client({name:'connected-test',version:'1.0.0'});
    clients.push(client);
    await client.connect(new StdioClientTransport({command:process.execPath,args:[gateway,'mcp'],env}));
    assert.ok((await client.listTools()).tools.some(tool => tool.name === 'browser_select_device'));
    return (name,args={}) => client.callTool({name,arguments:args});
  }
  const call = await agent();
  const data = result => {
    assert.ok(!result.isError,result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const [record] = data(await call('browser_devices')).devices;
  assert.deepEqual(Object.keys(record).sort(),['device','name','online']);
  assert.equal(record.online,true);
  assert.equal(data(await call('browser_select_device',{device:record.device})).selected,record.device);
  assert.equal((await call('browser_downloads')).isError,true);
  const other = await agent();
  assert.equal((await other('browser_tabs')).isError,true);
  assert.equal(data(await call('browser_status')).mode,'human');
  assert.equal((await call('browser_tabs')).isError,true);
  const viewer = 'http://127.0.0.1:'+app.viewer.address().port;
  const cookie = app.sessions.name+'='+app.sessions.login('fixture');
  const control = mode => fetch(viewer+'/api/control',{method:'POST',headers:{Cookie:cookie,Origin:viewer,'Content-Type':'application/json','X-ABB-Control':'1'},body:JSON.stringify({mode})});
  assert.ok((await control('agent')).ok);
  const url = 'http://127.0.0.1:'+site.address().port;
  const {tab,url:opened} = data(await call('browser_open',{url}));
  assert.equal(new URL(opened).origin,url);
  assert.match((await call('browser_snapshot',{tab})).content[0].text,/Test device/);
  const pending = call('browser_open',{url:url+'/pending'});
  const response = await waiting.promise;
  const exit = once(hub,'exit');
  hub.kill();
  await exit;
  const interrupted = await pending;
  assert.equal(interrupted.isError,true);
  assert.match(interrupted.content[0].text,/Outcome unknown/);
  response.end('Done');
  const reconnect = waitFor(pc,'stderr',/Device online/);
  hub = launch([gateway,'serve',port]);
  await waitFor(hub,'stdout',/loopback port/);
  await reconnect;
  assert.match((await call('browser_snapshot',{tab})).content[0].text,/Test device/);
  assert.equal(attempts,1);
  assert.ok((await control('human')).ok);
  assert.equal(data(await call('browser_status')).mode,'human');
  assert.equal((await call('browser_tabs')).isError,true);
  const stopped = once(pc,'exit');
  assert.equal((await cli('revoke',record.device)).revoked,record.device);
  assert.equal((await stopped)[0],1);
  assert.deepEqual(await cli('devices'),[]);
  await rejected(paired.token);
  assert.equal((await call('browser_status')).isError,true);
});
