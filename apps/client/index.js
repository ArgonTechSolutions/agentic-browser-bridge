import {WebSocket} from 'ws';
import {createInterface} from 'node:readline/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {validateArgs} from '../engine/browser.js';
import {load, save} from '../state.js';

function endpoint(address) {
  const url = new URL(address);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/device' ||
      !(url.protocol === 'wss:' || (url.protocol === 'ws:' && url.hostname === '127.0.0.1')))
    throw Error('Use wss://HOST/device (ws allowed only on 127.0.0.1).');
  return url;
}

function dial(address) {
  return new WebSocket(endpoint(address), {handshakeTimeout:10000, maxPayload:512*1024, perMessageDeflate:false});
}

async function pair(address) {
  if (load('client.json', null)) throw Error('Already paired. Use a fresh private directory.');
  const url = endpoint(address);
  const workspace = process.env.ABB_WORKSPACE;
  if (!workspace || !/^[a-z][a-z0-9-]{0,31}$/.test(workspace))
    throw Error('Set ABB_WORKSPACE to the local workspace to share.');
  const prompt = createInterface({input:process.stdin, output:process.stderr});
  let code;
  try {
    const answer = await prompt.question('Allow ' + url.origin + ' to control workspace ' + workspace + '? Type yes: ');
    if (answer !== 'yes') throw Error('Cancelled.');
    code = (await prompt.question('One-time invitation: ')).trim();
  } finally { prompt.close(); }
  const ws = dial(address);
  const timer = setTimeout(() => ws.terminate(), 15000);
  try {
    const response = await new Promise((resolve, reject) => {
      ws.once('error', reject);
      ws.once('close', () => reject(Error('Pairing failed. Check the gateway and invitation.')));
      ws.once('open', () => ws.send(JSON.stringify({type:'pair', code})));
      ws.once('message', resolve);
    });
    let message;
    try { message = JSON.parse(response); } catch { throw Error('Invalid response.'); }
    const {type, device, token} = message;
    if (type !== 'paired' || typeof device !== 'string' || typeof token !== 'string') throw Error('Invalid response.');
    save('client.json', {address, device, token, workspace});
    console.log('Paired device', device);
  } finally { clearTimeout(timer); ws.terminate(); }
}

// The remote peer never chooses the executable, arguments, workspace or environment.
async function session({address, device, token, workspace}, signal, ready) {
  const client = new Client({name:'abb-device', version:'0.1.0'});
  const transport = new StdioClientTransport({command:'abb', args:['mcp'], env:{...process.env, ABB_WORKSPACE:workspace}});
  let ws, timer;
  const stop = () => ws?.terminate();
  signal.addEventListener('abort', stop, {once:true});
  try {
    await client.connect(transport, {timeout:15000, signal});
    if (signal.aborted) return;
    ws = dial(address);
    client.onclose = stop;
    let active = false, busy = false;
    function heartbeat() {
      clearTimeout(timer);
      timer = setTimeout(stop, 45000);
    }
    heartbeat();
    ws.on('ping', heartbeat);
    ws.on('error', stop);
    ws.once('open', () => ws.send(JSON.stringify({type:'connect', device, token})));
    ws.on('message', async raw => {
      try {
        const msg = JSON.parse(raw);
        if (!active && msg.type === 'ready') {
          active = true;
          ready();
          return;
        }
        const {id, name, args} = msg;
        if (!active || busy || typeof id !== 'string') return stop();
        if (name === 'browser_files') {
          const result={isError:true,content:[{type:'text',text:'File transfer requires a desktop device.'}]};
          ws.send(JSON.stringify({id,result}));
          return;
        }
        validateArgs(name, args);
        busy = true;
        const result = await client.callTool({name, arguments:args}, undefined,
          {timeout:name === 'browser_wake' ? 70000 : 35000, signal});
        busy = false;
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({id, result}));
      } catch { stop(); }
    });
    return await new Promise(resolve => ws.once('close', resolve));
  } finally {
    signal.removeEventListener('abort', stop);
    clearTimeout(timer);
    stop();
    await client.close();
  }
}

async function run() {
  const config = load('client.json');
  endpoint(config.address);
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(config.workspace ?? '')) throw Error('Missing workspace.');
  const controller = new AbortController();
  const {signal} = controller;
  for (const event of ['SIGTERM','SIGINT']) process.once(event, () => controller.abort());
  let delay = 1000;
  while (!signal.aborted) {
    const status = await session(config, signal, () => {
      console.error('Device online');
      delay = 1000;
    }).catch(() => undefined);
    if (signal.aborted) break;
    if (status === 4003) throw Error('Device revoked or not recognized. Re-pair with a new invitation.');
    console.error('Disconnected. Retrying in', delay / 1000, 'seconds.');
    await sleep(delay, undefined, {signal}).catch(() => {});
    delay = Math.min(delay * 2, 30000);
  }
}

switch (process.argv[2]) {
  case 'pair': await pair(process.argv[3]); break;
  case 'run': await run(); break;
  default: throw Error('Expected pair wss://HOST/device or run.');
}
