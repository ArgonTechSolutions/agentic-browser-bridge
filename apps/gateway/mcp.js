import {choose,inventory} from './devices.js';
import {fileTools,transfer} from './files.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {CallToolRequestSchema, ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {definitions} from '../engine/browser.js';
import {request,shared,credentials} from './local.js';

if (shared) credentials();

const browserTools = definitions.map(([name, description, fields, optional]) => ({
  name, description,
  inputSchema: {type: 'object', properties: {...Object.fromEntries(Object.entries(fields).map(([key, type]) => [key, {type}])), ...optional}, required: Object.keys(fields), additionalProperties: false},
  annotations: {readOnlyHint: ['browser_status', 'browser_tabs', 'browser_snapshot', 'browser_screenshot', 'browser_logs'].includes(name), openWorldHint: true},
}));

const server = new Server({name:'abb-connected', version:'0.1.0'}, {capabilities:{tools:{}}});
let selected;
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
    if (name === 'browser_select_device') {
      const devices = await request('devices', {}, signal);
      if (!devices.some(d => d.device === args.device && d.online)) throw Error('Unknown or offline device.');
      selected = args.device;
      return text({selected});
    }
    if (fileTools.some(tool=>tool.name===name)) return text(await transfer(await target(signal),name,args,signal));
    if (!browserTools.some(tool=>tool.name===name)) throw Error('Unknown tool.');
    return await request('call', {device:await target(signal), name, args}, signal);
  } catch (err) {
    const message = err.code === 'ECONNRESET'
      ? 'Gateway disconnected. Outcome unknown. Inspect browser_tabs before retrying.'
      : err.message;
    return {isError:true, content:[{type:'text', text:message}]};
  }
});
process.stdin.once('end', () => server.close());
await server.connect(new StdioServerTransport());
