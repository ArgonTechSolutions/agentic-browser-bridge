import {chunkSize,limit,size} from '../files.js';
import {hasLocalHint} from './assist.mjs';

// One approved document, no desktop/audio/keyboard capture. Frames stay
// bounded in memory until the authenticated gateway finishes the transfer.
export class Recorder {
  async clear() {
    const take=this.take;
    this.take=undefined;
    this.data=undefined;
    if(take){
      clearTimeout(take.timer);
      take.page.off('framenavigated',take.navigation);
      take.page.off('close',take.cancel);
      await take.session.send('Page.stopScreencast').catch(()=>{});
      await take.session.send('Runtime.evaluate',{contextId:take.world,expression:'globalThis.stopJournal?.()'}).catch(()=>{});
      await take.session.send('Emulation.clearDeviceMetricsOverride').catch(()=>{});
      await take.session.detach().catch(()=>{});
    }
  }
  async start(page) {
    if(this.take)throw Error('Recording active.');
    if(hasLocalHint(page))throw Error('Finish the help request before recording.');
    if(!/^https?:/.test(page.url()))throw Error('Record an HTTP(S) page.');
    await this.clear();
    await page.bringToFront();
    const session=await page.context().newCDPSession(page);
    const take=this.take={page,session,frames:[],images:[],bytes:0};
    take.cancel=()=>{if(this.take===take)void this.clear();};
    take.navigation=frame=>{if(frame===page.mainFrame())take.cancel();};
    page.on('framenavigated',take.navigation);
    page.on('close',take.cancel);
    take.timer=setTimeout(take.cancel,120000);
    try {
      // Cirro requires even dimensions. Establish the recording viewport
      // before collecting timing or pixels, then restore the native view.
      const {cssLayoutViewport:view}=await session.send('Page.getLayoutMetrics');
      const width=Math.min(1920,view.clientWidth)&~1;
      const height=Math.min(1080,view.clientHeight)&~1;
      if(width<2 || height<2)throw Error('Invalid recording viewport.');
      await session.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
      const {frameTree}=await session.send('Page.getFrameTree');
      const {executionContextId}=await session.send('Page.createIsolatedWorld',{frameId:frameTree.frame.id,worldName:'bridge-take'});
      take.world=executionContextId;
      const journal=await session.send('Runtime.callFunctionOn',{executionContextId,returnByValue:true,
        functionDeclaration:function(){
          const listeners=new AbortController(),events=[];
          const widthCss=innerWidth,heightCss=innerHeight,dpr=devicePixelRatio,root=document.documentElement;
          let invalid=false;
          for(const type of ['pointermove','pointerdown','pointerup','click']){
            document.addEventListener(type,e=>{
              if(!e.isTrusted)return;
              if(events.length>=10000){invalid=true;return;}
              events.push({type,x:e.clientX,y:e.clientY,buttons:e.buttons,button:e.button,
                epochSeconds:(performance.timeOrigin+e.timeStamp)/1000});
            },{capture:true,signal:listeners.signal});
          }
          addEventListener('resize',()=>{invalid=true;},{signal:listeners.signal});
          globalThis.stopJournal=()=>{
            listeners.abort();
            delete globalThis.stopJournal;
            if(invalid || root!==document.documentElement)return null;
            return {events,stopEpochSeconds:(performance.timeOrigin+performance.now())/1000};
          };
          return {widthCss,heightCss,dpr,timeOrigin:performance.timeOrigin};
        }.toString()});
      take.geometry=journal.result.value;
      if(!take.geometry)throw Error('Journal unavailable.');
      session.on('Page.screencastFrame',frame=>{
        void session.send('Page.screencastFrameAck',{sessionId:frame.sessionId}).catch(()=>{});
        if(this.take!==take || take.ended)return;
        const image=Buffer.from(frame.data,'base64');
        take.bytes+=image.length;
        if(take.bytes>limit || take.frames.length>=3600)return take.cancel();
        take.frames.push({metadata:frame.metadata,epochSeconds:frame.metadata.timestamp,length:image.length});
        take.images.push(image);
      });
      await session.send('Page.startScreencast',{format:'png',maxWidth:1920,maxHeight:1080});
      for(let i=0;i<50 && this.take===take && !take.frames.length;i++)await new Promise(r=>setTimeout(r,80));
      if(this.take!==take || !take.frames.length)throw Error('No stable frame.');
      return {recording:true};
    } catch(err){await this.clear();throw err;}
  }
  async stop(){
    const take=this.take;
    if(!take)throw Error('No active take. Navigation, privacy, time or size limit may have ended it.');
    try {
      const {result}=await take.session.send('Runtime.evaluate',{contextId:take.world,
        expression:'globalThis.stopJournal()',returnByValue:true});
      take.ended=true;
      if(!result.value || this.take!==take)throw Error('Document changed.');
      const header=Buffer.from(JSON.stringify({...result.value,geometry:take.geometry,frames:take.frames})+'\n');
      const total=size(header.length+take.bytes);
      await this.clear();
      this.data=Buffer.concat([header,...take.images],total);
      return {recording:false,total};
    } catch(err){await this.clear();throw err;}
  }
  read(offset){
    if(!this.data || size(offset)>=this.data.length)throw Error('No recording available.');
    return {data:this.data.subarray(offset,offset+chunkSize).toString('base64')};
  }
}
