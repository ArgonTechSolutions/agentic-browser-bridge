import {Transfers} from './files.mjs';
// This process and its browser exist only while the desktop workspace is awake.
import {readFile,writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {chromium} from 'playwright-core';
import {BrowserTools, validateArgs} from '../engine/browser.js';
import {Control} from '../engine/control.js';

export async function serve(profile, options) {
  const lines = createInterface({input:process.stdin, crlfDelay:Infinity});
  const control = new Control();
  const tools = new BrowserTools(control);
  const files=new Transfers();
  let context, ready = false;
  const inventory = join(profile,'abb-tabs.json');
  async function checkpoint() {
    if (!ready || files.hidden || !context?.browser()?.isConnected()) return;
    const tabs = await tools.desktopInventory();
    const tmp = inventory + '.tmp';
    await writeFile(tmp,JSON.stringify(tabs),{mode:0o600});
    await rename(tmp,inventory);
  }
  const send = message => process.stdout.write(JSON.stringify(message) + '\n');
  async function start() {
    context = await chromium.launchPersistentContext(profile, {
      headless:false, chromiumSandbox:true, viewport:null, timeout:25000,
      // Playwright normally disables Google Sync, background networking and the
      // platform keyring. Keep the dedicated Chrome profile's native settings.
      ignoreDefaultArgs:['--disable-sync','--disable-background-networking','--password-store=basic',
        '--use-mock-keychain','--disable-component-update','--disable-client-side-phishing-detection',
        '--disable-background-timer-throttling','--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows'],
      args:['--disable-background-mode','--disable-session-crashed-bubble'],
      ...options
    });
    context.once('close', () => {
      lines.close();
      process.stdin.destroy();
    });
    context.on('page',page=>files.watch(page));
    for(const page of context.pages())files.watch(page);
    const browser = context.browser();
    tools.runtime = {browser, cdp:await browser.newBrowserCDPSession()};
    const saved = await readFile(inventory,'utf8').catch(err => {
      if (err.code === 'ENOENT') return '[]';
      throw err;
    });
    tools.restoreDesktopTabs(JSON.parse(saved),context.pages().find(p=>p.url()==='about:blank'));
    ready = true;
    tools.wake = async () => ({...control.status(), phase:'running'});
  }
  const failure = message => ({isError:true, content:[{type:'text', text:message}]});
  try {
    for await (const line of lines) {
      const {name, args} = JSON.parse(line);
      if (name === 'shutdown') break;
      try {
        if (name==='local_reset') {
          // Local handoff has no reply frame. Never emit one for this message.
          if (args.hidden) await checkpoint().catch(()=>{});
          files.clear(args.hidden);
          continue;
        }
        if (name==='browser_files') {
          send({content:[{type:'text',text:JSON.stringify(await files.run(args,tools))}]});
          continue;
        }
        if(name==='browser_release')files.clear();
        validateArgs(name, args);
        if (!context) {
          if (name !== 'browser_wake') throw Error('Call browser_wake first.');
          try { await start(); }
          catch {
            send(failure('Cannot open the dedicated browser. Check Google Chrome Stable and the profile.'));
            break;
          }
        }
        const result = await tools.call(name, args);
        if (name === 'browser_status') {
          result.content[0].text = JSON.stringify({...JSON.parse(result.content[0].text),phase:'running'});
        }
        send(result);
      } catch (err) { send(failure(err.message)); }
    }
  } finally {
    try { await checkpoint(); }
    finally { await context?.close().catch(() => {}); }
  }
}

if (process.argv[2]) {
  const browser = process.env.ABB_DESKTOP_BROWSER || 'chrome';
  const legacy = process.platform === 'win32' ? 'msedge' : 'chromium';
  if (browser !== 'chrome' && browser !== legacy) throw Error('Unsupported desktop browser.');
  // Never open an existing Chromium or Edge profile with a different product.
  const profile = process.argv[2];
  const options = browser === 'chromium' ? {executablePath:'/usr/bin/chromium'} : {channel:browser};
  await serve(profile, options);
}
