import http from 'node:http';
import {EventEmitter} from 'node:events';
import {once} from 'node:events';
import {unlinkSync, lstatSync, chmodSync, rmSync} from 'node:fs';
import {randomBytes, randomUUID} from 'node:crypto';
import {WebSocketServer} from 'ws';
import {CallToolResultSchema} from '@modelcontextprotocol/sdk/types.js';
import {validateArgs} from '../engine/browser.js';
import {load, save, stateDir} from '../state.js';
import {request, socketPath, shared} from './local.js';
import {digest, secret, sharedAuth} from './auth.js';
import {dirname, join} from 'node:path';
import {endpoint, network} from './network.js';
import {setTimeout as wait} from 'node:timers/promises';

const uncertain = 'Connection interrupted. Outcome unknown. Inspect browser_tabs before retrying.';

async function serve(override, multi) {
  if (multi !== shared) throw Error('Set ABB_GATEWAY_SOCKET only for serve-shared.');
  const path = socketPath();
  if (multi) {
    const parent = lstatSync(dirname(path));
    if (!parent.isDirectory() || parent.uid !== process.getuid() || parent.mode & 0o022 ||
        !(parent.mode & 0o2000)) throw Error('Use an owned setgid socket directory without group or other write access.');
  } else {
    const {folder}=await import('./files.js');
    await Promise.all(['uploads','downloads'].map(folder));
  }
  const auth = multi ? sharedAuth(load('auth.json')) : null;
  const registry = multi ? 'shared-devices.json' : 'devices.json';
  const devices = new Map(load(registry, []));
  if (multi && [...devices.values()].some(r => !/^[a-f0-9]{64}$/.test(r.owner)))
    throw Error('Missing device ownership.');
  const online = new Map();
  // A paired desktop receives names and connectivity only, from its own
  // registry. Never send credentials, account identifiers or browser data.
  const rosterChecks=new Map();
  const requireList=multi && !!load('auth.json').authorization;
  async function presence(owner) {
    let permitted=!requireList;
    const check=rosterChecks.get(owner);
    if(check){
      try {await check('list');permitted=true;} catch {
        if(rosterChecks.get(owner)===check)rosterChecks.delete(owner);
      }
    }
    const peers=[...devices].filter(([,d])=>d.owner===owner);
    for (const [id] of peers) {
      const socket=online.get(id);
      if (!socket?.desktop || socket.readyState!==socket.OPEN) continue;
      socket.send(JSON.stringify({name:'presence',presence:(permitted?peers:[]).slice(0,100).map(([key,d])=>({
        name:d.name,online:online.has(key),self:key===id
      }))}));
    }
  }
  const invitations = new Map();
  const belongs = (device,owner) => devices.has(device) && (!multi || devices.get(device).owner === owner);
  const config=load('gateway.json',{});
  const {server:remote,host,port,url,loopback,setViewer} = network(config,override);
  if(config.viewer){
    if(!multi)throw Error('Viewer requires a shared gateway');
    const {makeViewer}=await import('./viewer.js');
    setViewer(makeViewer(load('auth.json'),url,async ({owner,check,op,device,slot,binding,args})=>{
      if(op==='devices')return [...devices].filter(([id])=>belongs(id,owner)).map(([id,d])=>{
        const ws=online.get(id);
        return {device:id,name:d.name,online:!!ws,viewer:!!ws?.views,slots:[0,...(ws?.views?.keys()??[])],bindings:Object.fromEntries([...(ws?.views??[])].map(([n,key])=>[n,digest(key)]))};
      });
      if(!belongs(device,owner))throw Error('Unknown device');
      const ws=online.get(device);
      const instance=slot?ws?.views?.get(slot):undefined;
      if(!ws?.views || (slot && (!instance || digest(instance)!==binding)))throw Error('Unavailable');
      // A phone losing reception must never terminate a desktop socket.
      const wake=args.op==='wake';
      const result=await handle('/call',{name:wake?'browser_wake':'browser_viewer',device,instance,args:wake?{}:args},
        new EventEmitter(),owner,check,ws);
      if(result.isError)return {unavailable:true,sleeping:result.content[0]?.text?.startsWith('Browser sleeping.')};
      return wake?{awake:true}:JSON.parse(result.content[0].text);
    }));
  }
  const sockets = new WebSocketServer({server:remote, path:'/device', maxPayload:17*1024*1024,
    verifyClient:({req}) => !req.headers.origin && req.url === '/device'});
  sockets.on('connection', ws => {
    let id, handshakeSeen = false;
    ws.jobs=new Map();
    const interrupt=()=>{for(const job of ws.jobs.values())job.finish(Error(uncertain));};
    const deadline = setTimeout(() => ws.terminate(), 10000);
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearTimeout(deadline);
      if (online.get(id) === ws) { online.delete(id); presence(devices.get(id)?.owner); }
      interrupt();
    });
    ws.on('message', async (buf, binary) => {
      try {
        if (binary || (!id && buf.length > 1024)) return ws.terminate();
        const msg = JSON.parse(buf);
        if (!id) {
          if (handshakeSeen) return ws.terminate();
          handshakeSeen = true;
          const key = typeof msg.code === 'string' ? digest(msg.code) : null;
          const invite = invitations.get(key);
          if (msg.type === 'pair' && invite && Date.now() < invite.until) {
            if (invite.check) {
              try { await invite.check('pair'); } catch { return ws.close(4003); }
              if (invitations.get(key) !== invite || Date.now() >= invite.until || ws.readyState !== ws.OPEN)
                return ws.close(4003);
            }
            const token = secret();
            const device = randomUUID();
            const record = {name:invite.name, hash:digest(token)};
            if (multi) record.owner = invite.owner;
            invitations.delete(key);
            save(registry, [...devices, [device, record]]);
            devices.set(device, record);
            presence(record.owner);
            return ws.send(JSON.stringify({type:'paired', device, token}), () => ws.close());
          }
          if (msg.type !== 'connect' || typeof msg.token !== 'string' ||
              devices.get(msg.device)?.hash !== digest(msg.token)) return ws.close(4003);
          if (online.has(msg.device)) return ws.close(4009);
          id = msg.device;
          clearTimeout(deadline);
          online.set(id, ws);
          ws.desktop=msg.desktopV2==='yes';
          if(ws.desktop && msg.viewerV1==='yes')ws.views=new Map();
          ws.send(JSON.stringify({type:'ready'}));
          presence(devices.get(id).owner);
          return;
        }
        const job=[...ws.jobs.values()].find(j=>j.id===msg.id);
        if (online.get(id) !== ws || !job) return;
        const result = CallToolResultSchema.parse(msg.result);
        job.finish(null, result);
      } catch { ws.terminate(); }
    });
  });
  const heartbeat = setInterval(() => {
    for (const ws of sockets.clients) {
      if (ws.readyState !== ws.OPEN) continue;
      if (!ws.alive) ws.terminate();
      else { ws.alive = false; ws.ping(); }
    }
  }, 15000);
  heartbeat.unref();

  async function handle(path, {name, device, args, instance, create}, res, owner, check, viewerSocket) {
    switch (path) {
      case '/identity':
        await check?.(name === 'uploads' ? 'upload' : name === 'downloads' ? 'download' : 'login');
        return {owner};
      case '/invite': {
        await check?.('pair');
        if (typeof name !== 'string' || !/^[\p{L}\p{N} ._-]{1,48}$/u.test(name) || !name.trim())
          throw Error('Provide a device name (1–48 letters, digits, spaces, . _ -).');
        const code = randomBytes(16).toString('base64url');
        for (const [key, previous] of invitations)
          if (previous.owner === owner || previous.until <= Date.now()) invitations.delete(key);
        const invite = {owner, name, check, until:Date.now()+300000};
        invitations.set(digest(code), invite);
        return {code, name, expires:invite.until, url};
      }
      case '/devices':
        await check?.('list');
        if(requireList && check){rosterChecks.set(owner,check);void presence(owner);}
        return [...devices].filter(([id]) => belongs(id,owner)).map(([device, {name}]) => ({device, name, online:online.has(device),...(online.get(device)?.desktop?{instances:true}:{})}));
      case '/revoke': {
        if (!belongs(device,owner)) throw Error('Unknown device.');
        save(registry, [...devices].filter(([id]) => id !== device));
        devices.delete(device);
        const ws = online.get(device);
        online.delete(device);
        if(ws)for(const job of ws.jobs.values())job.finish(Error(uncertain));
        presence(owner);
        ws?.close(4003);
        return {revoked:device};
      }
      case '/call': {
        if (multi && !belongs(device,owner)) throw Error('Unknown device.');
        if (name !== 'browser_files' && !(viewerSocket && name==='browser_viewer')) validateArgs(name, args);
        let action = 'operate';
        if (name === 'browser_files') {
          if (['list','info','read','record_start','record_stop','record_read','record_clear'].includes(args?.op)) action = 'download';
          else if (['begin','write','attach'].includes(args?.op)) action = 'upload';
          else throw Error('Unknown file operation.');
        }
        if(check && name==='browser_files' && args.op.startsWith('record_')){
          const authorize=check;
          check=async()=>{await authorize('operate',device);await authorize('download',device);};
        }
        if (check) {
          await check(action,device);
          if (!belongs(device,owner) || res.destroyed) throw Error('Request cancelled.');
        }
        const ws = online.get(device);
        if (!ws || ws.readyState !== ws.OPEN) throw Error('Device offline. Check browser_devices.');
        if (instance!==undefined && (!ws.desktop || typeof instance!=='string' ||
            !/^[a-f0-9-]{36}$/.test(instance))) throw Error('Isolated instance unavailable.');
        if (create && (!instance || name!=='browser_wake')) throw Error('Invalid instance request.');
        if(viewerSocket && viewerSocket!==ws)throw Error('Device changed');
        if(!viewerSocket && ws.jobs.get(instance)?.frame){
          for(let i=0;i<80 && ws.jobs.get(instance)?.frame;i++)await wait(50);
          if(res.destroyed||online.get(device)!==ws)throw Error('Request cancelled');
          await check?.(action,device);
        }
        if (ws.jobs.has(instance) || ws.jobs.size>=4) throw Error('Device busy.');
        const result = await new Promise((resolve, reject) => {
          const id = randomUUID();
          const cancel = () => {
            finish(Error(uncertain));
            ws.terminate();
          };
          const timer = setTimeout(cancel, name === 'browser_wake' ? 75000 : 40000);
          async function recheck() {
            try { await check(action,device); }
            catch { if (ws.jobs.get(instance)?.id === id) cancel(); return; }
            if (ws.jobs.get(instance)?.id === id) review = setTimeout(recheck,3000);
          }
          let review = check && setTimeout(recheck,3000);
          function finish(error, result) {
            clearTimeout(review);
            clearTimeout(timer);
            res.off('close', cancel);
            ws.jobs.delete(instance);
            if (error) reject(error);
            else resolve(result);
          }
          ws.jobs.set(instance,{id,finish,frame:viewerSocket && args.op==='frame'});
          res.once('close', cancel);
          ws.send(JSON.stringify({id, name, args, instance, create}), error => { if (error) ws.terminate(); });
        });
        if (check) {
          try { await check(action,device); }
          catch { throw Error(uncertain); }
        }
        if(ws.views && instance && !result.isError){
          if(create){
            const label=JSON.parse(result.content[0].text).instance;
            const slot=/^Hilo ([123])$/.exec(label)?.[1];
            if(slot)ws.views.set(Number(slot),instance);
          }
          if(name==='browser_release')for(const [n,key] of ws.views)if(key===instance)ws.views.delete(n);
        }
        return result;
      }
      default: throw Error('Unknown operation.');
    }
  }

  const local = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.headers.origin) return res.writeHead(403).end();
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 256*1024) throw Error('Request too large.');
        chunks.push(chunk);
      }
      if (res.destroyed) return;
      const body = JSON.parse(Buffer.concat(chunks));
      let owner, check;
      if (auth) {
        try {
          const result = await auth(req.url, req.headers.authorization, body);
          if (result.reply) return res.end(JSON.stringify(result.reply));
          owner = result.owner;
          check = result.check;
        } catch {
          return res.writeHead(401).end(JSON.stringify({error:'Authentication failed. Check login or provider settings.'}));
        }
      }
      if (res.destroyed) return;
      res.end(JSON.stringify(await handle(req.url, body, res, owner, check)));
    } catch (err) { res.writeHead(400).end(JSON.stringify({error:err.message})); }
  });
  try {
    if (!lstatSync(path).isSocket()) throw Error('Invalid gateway socket.');
    await request('devices',{},undefined,false);
    throw Error('Gateway already running.');
  } catch (err) {
    if (err.code === 'ECONNREFUSED') unlinkSync(path);
    else if (err.code !== 'ENOENT') throw err;
  }
  local.listen(path);
  await once(local, 'listening');
  if (multi) chmodSync(path,0o660);
  remote.listen(port, host);
  await once(remote, 'listening');
  console.log('Gateway listening on',loopback ? 'loopback' : host,'port', remote.address().port);
}

const [command, value] = process.argv.slice(2);
switch (command) {
  case 'serve-shared':
  case 'serve': await serve(value === undefined ? undefined : Number(value), command === 'serve-shared'); break;
  case 'login': {
    if (!shared || !process.stderr.isTTY) throw Error('Use a private terminal and set ABB_GATEWAY_SOCKET.');
    stateDir();
    const {ticket,url,code,interval} = await request('login',{},undefined,false);
    console.error('Open',url,'and enter',code);
    let result = {interval};
    while (result.interval) {
      await wait(result.interval*1000+100);
      result = await request('poll',{ticket},undefined,false);
    }
    if (!result.credential) throw Error('Login failed.');
    save('session.json',{...result,socket:socketPath()});
    console.error('Signed in until',new Date(result.until).toISOString());
    break;
  }
  case 'logout': {
    if (!shared) throw Error('Set ABB_GATEWAY_SOCKET.');
    await request('logout');
    rmSync(join(stateDir(),'session.json'));
    break;
  }
  case 'invite': {
    const explicit = process.argv[4] === undefined ? undefined : endpoint(process.argv[4]);
    const invite = await request('invite', {name:value});
    if (!explicit && !invite.url) console.log(JSON.stringify(invite));
    else {
      const url = explicit ?? endpoint(invite.url);
      url.hash = invite.code;
      console.log(url.href);
    }
    break;
  }
  case 'status': {
    const {choose,inventory} = await import('./devices.js');
    const devices = await request('devices');
    const view = await inventory(devices,choose(devices),false);
    console.table(view.devices.map(d=>({name:d.name,state:d.state,
      priority:d.device===view.preferred?'preferred':d.device===view.fallback?'fallback':'',
      next:d.device===view.selected && d.online?'*':'',device:d.device})));
    break;
  }
  case 'devices': console.log(JSON.stringify(await request('devices'))); break;
  case 'revoke': console.log(JSON.stringify(await request('revoke', {device:value}))); break;
  case 'mcp': await import('./mcp.js'); break;
  default: throw Error('Expected serve [port], serve-shared [port], login, logout, invite NAME, devices, status, revoke ID or mcp.');
}
