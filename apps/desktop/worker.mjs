import {Phone} from './viewer.mjs';
import {Recorder} from './record.mjs';
import {point,scrollPointer,quietPointer,showHelp,hintHelp} from './assist.mjs';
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
  const phone=new Phone();
  const recorder=new Recorder();
  let help,request,hint,completedHandoff;
  const label=process.env.ABB_INSTANCE_LABEL || 'Principal';
  tools.desktopPoint=point;
  tools.desktopScroll=scrollPointer;
  tools.blockedPoint=page=>quietPointer(page,'No disponible');
  const pausePointers=state=>Promise.all(context?.pages().map(page=>quietPointer(page,state))??[]);
  const dismissHint=async()=>{
    await hint?.();
    hint=undefined;
  };
  // The tray closes stdin to interrupt an in-flight action. Abort a pending
  // preview immediately instead of allowing its click during shutdown.
  lines.once('close',()=>{
    if(control.active)void control.takeHuman('Local interruption','tray');
  });
  tools.previewDelay=page=>recorder.take?.page===page ? 500 : 0;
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
    tools.desktopContext=context;
    tools.runtime = {browser, cdp:await browser.newBrowserCDPSession()};
    const saved = await readFile(inventory,'utf8').catch(err => {
      if (err.code === 'ENOENT') return '[]';
      throw err;
    });
    tools.restoreDesktopTabs(JSON.parse(saved),context.pages().find(p=>p.url()==='about:blank'));
    ready = true;
    tools.wake = async () => ({...control.status(), phase:'running',instance:label});
  }
  const failure = message => ({isError:true, content:[{type:'text', text:message}]});
  try {
    for await (const line of lines) {
      const {name, args} = JSON.parse(line);
      if (name === 'shutdown') break;
      try {
        if(['local_lock','local_reset','browser_request_human'].includes(name))await pausePointers();
        if(name==='local_discard'){await recorder.clear();continue;}
        if(['local_share','local_lock','local_reset','browser_release','browser_request_human'].includes(name))
          await recorder.clear();
        if(name==='local_help'){
          // Local tray commands must never produce a reply on the MCP stream.
          if(request && control.mode==='human'){
            if(help?.page.isClosed()){await help.close().catch(()=>{});help=undefined;}
            if(help)await help.page.bringToFront().catch(()=>{});
            else {
              const active=request;
              help=await showHelp(context.browser(),active,label,tools,()=>{
                if(request===active)send({localReady:active.id});
              }).catch(()=>undefined);
            }
          }
          continue;
        }
        const share=async()=>{
          phone.clear();
          completedHandoff=request?.id;
          request=undefined;
          await dismissHint();
          await pausePointers(null).catch(()=>{});
          await help?.close().catch(()=>{});
          help=undefined;
          control.share();
          files.clear();
        };
        if(name==='local_share'){await share();continue;}
        if(name==='browser_viewer'){
          const data=await phone.run(args,tools,control,request,{share,take:async()=>{
            await recorder.clear();
            // A phone tap must reach the page behind the desktop-only button.
            await dismissHint();
            files.clear(true);
            await pausePointers('Control móvil');
            await control.takeHuman('Control móvil','phone');
          }});
          send({content:[{type:'text',text:JSON.stringify(data)}]});
          continue;
        }
        if(name==='local_lock'){
          phone.clear();
          await dismissHint();
          files.clear(true);
          await control.takeHuman('Control local','tray');
          continue;
        }
        if (name==='local_reset') {
          // Local handoff has no reply frame. Never emit one for this message.
          if (args.hidden) await checkpoint().catch(()=>{});
          files.clear(args.hidden);
          continue;
        }
        if(control.mode==='human' && name!=='browser_status')throw Error('Human lock active.');
        if (name==='browser_files') {
          let value;
          if(args.op==='record_start')value=await recorder.start(tools.desktopTab(args.tab));
          else if(args.op==='record_stop')value=await recorder.stop();
          else if(args.op==='record_read')value=recorder.read(args.offset);
          else if(args.op==='record_clear'){await recorder.clear();value={recording:false};}
          else value=await files.run(args,tools);
          send({content:[{type:'text',text:JSON.stringify(value)}]});
          continue;
        }
        if(name==='browser_release'){await pausePointers(null);files.clear();}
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
        if(name==='browser_request_human'){
          request=control.humanRequest;
          completedHandoff=undefined;
          files.clear(true);
          await control.takeHuman('Ayuda solicitada','help');
          const pages=context.pages();
          let target;
          if(request.tab){
            try{target=tools.desktopTab(request.tab);}catch{} // Never substitute a different tab.
          }else if(pages.length===1)target=pages[0];
          phone.previewPage=request.tab&&target&&/^https?:/.test(target.url())?target:undefined;
          if(target){
            await target.bringToFront().catch(()=>{});
            const active=request;
            hint=await hintHelp(target,()=>{
              if(request===active)send({localReview:active.id});
            }).catch(()=>undefined);
          }
          result.content[0].text=JSON.stringify({...control.status(),waitingForHuman:true,
            handoffId:request.id,
            message:'Human lock active. Ask the user to confirm Listo in Browser Bridge. Call browser_wait_for_human on supported clients or check browser_status before continuing.',
            instance:label,panel:false,helpAvailable:true});
        }
        if (name === 'browser_status') {
          result.content[0].text = JSON.stringify({...JSON.parse(result.content[0].text),phase:'running',instance:label,completedHandoff,recording:!!recorder.take});
        }
        send(result);
      } catch (err) { send(failure(err.message)); }
    }
  } finally {
    await recorder.clear();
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
