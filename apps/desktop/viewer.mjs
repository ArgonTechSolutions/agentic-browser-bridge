import {viewerFrame} from './assist.mjs';

// One controller per worker. Input targets the exact live page the phone saw.
// Never send CDP, the desktop, the OS clipboard, or arbitrary key combinations.
export class Phone {
  controller;
  previewPage;
  until=0;
  clear(){this.controller=undefined;this.previewPage=undefined;this.until=0;}
  owns({viewer}){return !!viewer && viewer===this.controller && Date.now()<this.until;}
  async run(args,tools,control,request,{take,share}){
    const {op,tab,viewer,until}=args;
    const now=Date.now();
    if(!viewer || !Number.isSafeInteger(until) || until<=now) throw Error('Expired');
    const awaitingHelp=control.lockSource==='help'&&request&&!this.controller;
    if(op==='take'){
      if(control.mode==='human' && !awaitingHelp && control.lockSource!=='phone')throw Error('Local lock');
      if(this.controller && !this.owns(args) && this.until>now)throw Error('Busy');
      await take();
      this.previewPage=undefined;
      this.controller=viewer;
      this.until=until;
      return {mine:true};
    }
    const mine=this.owns(args);
    if(op!=='frame' && !mine)throw Error('Take control first');
    if(op==='share'){
      await share();
      return {shared:true};
    }
    const preview=control.mode==='human'&&!mine;
    if(preview&&!awaitingHelp){
      return {locked:true,canTake:control.lockSource==='phone'&&this.until<=now};
    }
    if(op==='frame'){
      // Before takeover only the exact page selected at handoff may be viewed.
      // Never honor a different viewer-supplied ID or fall back to another tab.
      if(!preview)await tools.pages(AbortSignal.timeout(3000));
      const tabs=preview?tools.liveTabs().filter(t=>t.tab===request.tab):tools.liveTabs();
      let id=preview?request.tab:tab;
      if(preview&&(!this.previewPage||!tabs.length||tools.desktopTab(id)!==this.previewPage)){
        return {locked:true,help:request.reason,canTake:true};
      }
      if(!id)id=tabs.find(t=>t.tab===request?.tab)?.tab ?? tabs.at(-1)?.tab;
      const meta={mine,tabs,help:request?.reason,steps:request?.steps?.map(s=>s.text)};
      if(!id || !tabs.some(t=>t.tab===id))return meta;
      const page=tools.desktopTab(id);
      const frame=await viewerFrame(page,{type:'jpeg',quality:60,scale:'css',timeout:3000});
      if(frame.length>4*1024*1024)throw Error('Frame too large');
      return {...meta,tab:id,image:frame.toString('base64')};
    }
    if(op==='open' || op==='navigate'){
      const url=new URL(args.url);
      if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('Invalid URL');
      const page=op==='open'?await tools.desktopPage(tools.runtime.browser,AbortSignal.timeout(5000)):tools.desktopTab(tab);
      await page.goto(url.href,{waitUntil:'commit',timeout:10000});
      await page.bringToFront();
      await tools.pages(AbortSignal.timeout(3000));
      return {tab:tools.liveTabs().find(t=>tools.desktopTab(t.tab)===page)?.tab};
    }
    const page=tools.desktopTab(tab);
    if(!/^https?:/.test(page.url()))throw Error('Unsupported page');
    await page.bringToFront();
    switch(op){
      case 'tap':await page.mouse.click(args.x,args.y);break;
      case 'scroll':await page.mouse.move(args.x,args.y);await page.mouse.wheel(0,args.dy);break;
      case 'text':await page.keyboard.insertText(args.text);break;
      case 'key':await page.keyboard.press(args.key);break;
      case 'back':await page.goBack({waitUntil:'commit',timeout:8000});break;
      case 'forward':await page.goForward({waitUntil:'commit',timeout:8000});break;
      case 'reload':await page.reload({waitUntil:'commit',timeout:8000});break;
      case 'resize':await page.setViewportSize({width:args.width,height:args.height});break;
      case 'close':await page.close();break;
      default:throw Error('Unknown operation');
    }
    return {};
  }
}
