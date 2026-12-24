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
let selected = process.env.ABB_DEVICE_ID;
const text = value => ({content:[{type:'text', text:JSON.stringify(value)}]});
server.setRequestHandler(ListToolsRequestSchema, async () => ({tools:[
  {name:'browser_devices', description:'List paired browsers and this session’s selection.',
    inputSchema:{type:'object', properties:{}, additionalProperties:false}},
  {name:'browser_select_device', description:'Select an online device by ID for this MCP session. Refresh browser_tabs after switching.',
    inputSchema:{type:'object', properties:{device:{type:'string'}}, required:['device'], additionalProperties:false}},
  ...browserTools, ...fileTools,
]}));
server.setRequestHandler(CallToolRequestSchema, async ({params}, {signal}) => {
  const {name, arguments:args = {}} = params;
  try {
    if (name === 'browser_devices') return text({selected:selected ?? null, devices:await request('devices', {}, signal)});
    if (name === 'browser_select_device') {
      const devices = await request('devices', {}, signal);
      if (!devices.some(d => d.device === args.device && d.online)) throw Error('Unknown or offline device.');
      selected = args.device;
      return text({selected});
    }
    if (!selected) throw Error('Call browser_devices and browser_select_device first.');
    if (fileTools.some(tool=>tool.name===name)) return text(await transfer(selected,name,args,signal));
    if (!browserTools.some(tool=>tool.name===name)) throw Error('Unknown tool.');
    return await request('call', {device:selected, name, args}, signal);
  } catch (err) {
    const message = err.code === 'ECONNRESET'
      ? 'Gateway disconnected. Outcome unknown. Inspect browser_tabs before retrying.'
      : err.message;
    return {isError:true, content:[{type:'text', text:message}]};
  }
});
process.stdin.once('end', () => server.close());
await server.connect(new StdioServerTransport());
