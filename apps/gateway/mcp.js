import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {choose,inventory} from './devices.js';
import {fileTools,transfer} from './files.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {CallToolRequestSchema, ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {definitions} from '../engine/browser.js';
import {request,shared,credentials} from './local.js';

if (shared) credentials();

const browserTools = definitions.map(([name, description, fields, optional]) => ({
  name, description:name==='browser_request_human'
    ? 'Ask for local help. On desktop v2 this locks the instance and discards recording. Tell the user which site needs attention by name, never by tab number. Call browser_wait_for_human until the user returns control, then refresh tabs. Never include secrets.'
    : description,
  inputSchema: {type: 'object', properties: {...Object.fromEntries(Object.entries(fields).map(([key, type]) => [key, {type}])), ...optional}, required: Object.keys(fields), additionalProperties: false},
  annotations: {readOnlyHint: ['browser_status', 'browser_tabs', 'browser_snapshot', 'browser_screenshot', 'browser_logs'].includes(name), openWorldHint: true},
}));

const server = new Server({name:'abb-connected', version:'0.1.0'}, {capabilities:{tools:{}}});
let selected, instance, handoff, isolated=false;
const automatic = process.env.ABB_DEVICE_ID && process.env.ABB_FALLBACK_DEVICE_ID;
async function target(signal) {
  if (selected) return selected;
  const devices = automatic ? await request('devices',{},signal) : [];
  // An explicit selection made while the list was loading takes precedence.
  selected ??= choose(devices);
  if (!selected) throw Error('No configured device available. Check browser_devices and select an online device.');
  return selected;
}
const text = value => ({content:[{type:'text', text:JSON.stringify(value)}]});
server.setRequestHandler(ListToolsRequestSchema, async () => ({tools:[
  {name:'browser_devices', description:'List paired browsers and this session’s selection. Set details=true to check phases without waking them. A pinned session never switches automatically.',
    inputSchema:{type:'object', properties:{details:{type:'boolean'}}, additionalProperties:false}},
  {name:'browser_select_device', description:'Select an online device by ID for this MCP session. Refresh browser_tabs after switching.',
    inputSchema:{type:'object', properties:{device:{type:'string'}}, required:['device'], additionalProperties:false}},
  {name:'browser_new_instance', description:'Start a fresh isolated Chrome profile for this MCP thread. Use before parallel work. No prior cookies or tabs. Release to finish. Up to three extra profiles per desktop.',
    inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'browser_wait_for_human',description:'Wait up to 20 seconds for your current desktop help request. Call again while waiting. Only continue on ready=true, then refresh browser_tabs. Never reissue a pending action automatically.',
    inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true}},
  ...browserTools, ...fileTools,
]}));
server.setRequestHandler(CallToolRequestSchema, async ({params}, {signal}) => {
  const {name, arguments:args = {}} = params;
  try {
    if (name === 'browser_devices') {
      const devices = await request('devices',{},signal);
      const candidate = selected ?? choose(devices);
      if (args.details === true) return text(await inventory(devices,candidate,!!selected,signal));
      return text({selected:candidate??null,pinned:!!selected,devices});
    }
    if (name === 'browser_new_instance') {
      const device=await target(signal);
      if(instance)throw Error('Release this instance first.');
      isolated=true;
      const records=await request('devices',{},signal);
      if(!records.some(d=>d.device===device && d.instances))throw Error('Update the gateway and desktop for isolated instances.');
      const key=randomUUID();
      instance=key;
      try {
        const r=await request('call',{device,instance:key,create:true,name:'browser_wake',args:{}},signal);
        if(r.isError)instance=undefined;
        return r;
      } catch(err){instance=undefined;throw err;}
    }
    if (name === 'browser_select_device') {
      if(instance)throw Error('Release this instance before switching devices.');
      const devices = await request('devices', {}, signal);
      if (!devices.some(d => d.device === args.device && d.online)) throw Error('Unknown or offline device.');
      selected = args.device;
      isolated=false;
      return text({selected});
    }
    if(isolated && !instance)throw Error('Request a new instance, or explicitly select a device to return to its main profile.');
    if(name==='browser_wait_for_human'){
      const active=handoff;
      if(!active || active.device!==selected || active.instance!==instance)throw Error('No matching handoff in this session. Check browser_status.');
      const deadline=Date.now()+20000;
      for(;;){
        const status=await request('call',{device:active.device,instance:active.instance,name:'browser_status',args:{}},signal);
        if(status.isError)return status;
        if(active!==handoff || active.device!==selected || active.instance!==instance)throw Error('Handoff changed. Check browser_status.');
        const state=JSON.parse(status.content[0].text);
        if(!state.humanLock){
          if(state.completedHandoff!==active.id || state.phase!=='running' || state.mode!=='shared' ||
            state.actionsPaused || state.pausedMs>0)throw Error('Cannot confirm handback. Check browser_status.');
          handoff=undefined;
          return text({ready:true,message:'Human returned control. Refresh browser_tabs and inspect the current page before continuing.'});
        }
        if(Date.now()>=deadline)return text({ready:false,waitingForHuman:true});
        await delay(1000,undefined,{signal});
      }
    }
    if (fileTools.some(tool=>tool.name===name)) return text(await transfer(await target(signal),name,args,signal,instance));
    if (!browserTools.some(tool=>tool.name===name)) throw Error('Unknown tool.');
    const device=await target(signal);
    const current=instance;
    const r=await request('call',{device,instance:current,name,args},signal);
    if(name==='browser_request_human' && !r.isError){
      const {handoffId}=JSON.parse(r.content[0].text);
      handoff=handoffId?{id:handoffId,device,instance:current}:undefined;
    }
    if(name==='browser_release' && !r.isError && instance===current)instance=undefined;
    return r;
  } catch (err) {
    const message = err.code === 'ECONNRESET'
      ? 'Gateway disconnected. Outcome unknown. Inspect browser_tabs before retrying.'
      : err.message;
    return {isError:true, content:[{type:'text', text:message}]};
  }
});
process.stdin.once('end', () => server.close());
await server.connect(new StdioServerTransport());
