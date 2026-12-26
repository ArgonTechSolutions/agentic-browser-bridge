// The agent is the first participant. Only display metadata enters the
// renderer. Authorization and handback stay outside the visited document.
const agent = Object.freeze({id:'agent',label:'Agente',color:'#202328'});
const pointers=new WeakMap();
const idleMs=30_000;

function drawPointer({rect,previous,label,color,idleMs,guide,direction}) {
  const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const host=document.createElement('div');
  host.setAttribute('aria-hidden','true');
  host.style.cssText='all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important';
  const root=host.attachShadow({mode:'closed'});
  const el=(parent,style)=>{
    const item=document.createElement('div');
    item.style.cssText='position:absolute;pointer-events:none;'+style;
    parent.append(item);
    return item;
  };
  const x=rect?rect.x+rect.width/2:innerWidth/2,y=rect?rect.y+rect.height/2:innerHeight/2;
  if(guide){
    const highlight=el(root,'outline:2px solid #099780;border-radius:6px;background:#27ceaf12');
    Object.assign(highlight.style,{left:rect.x+'px',top:rect.y+'px',width:rect.width+'px',height:rect.height+'px'});
  }
  const tip=el(root,'transform-origin:0 0;');
  tip.style.left=x+'px';
  tip.style.top=y+'px';
  const arrow=el(tip,'left:-4px;top:-4px;transform-origin:4px 4px;filter:drop-shadow(0 1px 2px #0005)');
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('width','30');
  svg.setAttribute('height','34');
  svg.setAttribute('viewBox','0 0 30 34');
  const path=document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d','M3 5 Q3 1.6 6 3.6 L25.6 18.5 Q28.5 21 24.5 21 L15 21 Q13.8 21 13 22 L6.8 30 Q3 34 3 29 Z');
  path.setAttribute('fill',color);
  path.setAttribute('stroke','#fff');
  path.setAttribute('stroke-linejoin','round');
  path.setAttribute('stroke-width','2.1');
  svg.append(path);
  arrow.append(svg);
  const badge=el(tip,'box-sizing:border-box;white-space:nowrap;max-width:165px;text-overflow:ellipsis;overflow:hidden;font:600 12px/16px system-ui,sans-serif;color:white;padding:4px 10px;border:1px solid #ffffffd9;box-shadow:0 2px 6px #0002');
  badge.style.background=color;
  badge.textContent=label;
  document.documentElement.append(host);
  const left=x+badge.offsetWidth+26>innerWidth;
  const above=y+54>innerHeight;
  badge.style.left=(left?-badge.offsetWidth-8:16)+'px';
  badge.style.top=(above?-31:22)+'px';
  badge.style.borderRadius=above?'10px 10px 10px 4px':left?'10px 4px 10px 10px':'4px 10px 10px 10px';
  const dx=previous?previous.x-x:0,dy=previous?previous.y-y:0;
  const distance=Math.hypot(dx,dy);
  const moving=distance>3;
  const travel=reduced||direction?0:moving?Math.min(440,210+7*Math.sqrt(distance)):310;
  if(travel){
    const settle='cubic-bezier(.37,0,.63,1)';
    const pose=(offset,angle,scale,easing=settle)=>({
      offset,easing,transform:'rotate('+angle+'deg) scale('+scale+')'
    });
    if(moving){
      // Ease in and out along a straight line, keeping the hotspot pinned on arrival.
      tip.animate([
        {transform:'translate('+dx+'px,'+dy+'px)'},
        {transform:'translate(0px,0px)'}
      ],{duration:travel,easing:'cubic-bezier(.45,0,.25,1)'});

      // Follow through around the tip. Scale down the gesture for nearby targets.
      const strength=Math.min(1,distance/180);
      const lean=-dx/distance*strength*10;
      arrow.animate([
        pose(0,0,1),pose(.56,lean,1+.065*strength),
        pose(.83,-lean*.35,1-.045*strength),pose(1,0,1)
      ],{duration:travel});

      // Let the name tag catch up a beat after the arrow stops.
      const trail=(offset,amount)=>({
        offset,easing:settle,
        transform:'translate('+dx*amount+'px,'+dy*amount+'px) rotate('+(-lean*amount*7)+'deg)'
      });
      const lag=Math.min(.08,15/distance);
      const duration=travel+100;
      badge.animate([
        trail(0,0),trail(.62*travel/duration,lag),
        trail(travel/duration,-lag*.25),trail(1,0)
      ],{duration});
    }else{
      tip.animate([
        {...pose(0,-7,.62,'ease-out'),opacity:0},
        {...pose(.42,3,1.15),opacity:1},
        pose(.7,-1,.96),pose(1,0,1)
      ],{duration:travel});
    }
  }
  // Match the arrow's four quadratic corners and straight edges so Chrome
  // interpolates one outline in both directions without cross-fading icons.
  let timer,fading=false,morph,chevron;
  const scroll=sign=>{
    if(fading || !host.isConnected)return false;
    clearTimeout(timer);
    timer=setTimeout(fade,idleMs);
    // Anchor the capsule to the arrow's left stem, not the SVG center.
    // Only the leading end stretches. Keep the label and hotspot fixed.
    const capsule=(top,bottom)=>'path("M3 '+(top+6.5)+' Q3 '+top+' 9.5 '+top+' L9.5 '+top+
      ' Q16 '+top+' 16 '+(top+6.5)+' L16 '+(bottom-6.5)+' Q16 '+bottom+' 9.5 '+bottom+
      ' L9.5 '+bottom+' Q3 '+bottom+' 3 '+(bottom-6.5)+' Z")';
    const slim=capsule(5,29);
    const stretch=sign>0?capsule(5,32.5):capsule(1.5,29);
    const shape='path("'+path.getAttribute('d')+'")';
    const current=getComputedStyle(path).d;
    morph?.cancel();
    chevron?.remove();
    chevron=document.createElementNS(svg.namespaceURI,'path');
    chevron.setAttribute('d','M6.5 15.5 L9.5 18.5 L12.5 15.5');
    chevron.setAttribute('fill','none');
    chevron.setAttribute('stroke','white');
    chevron.setAttribute('stroke-width','1.6');
    chevron.setAttribute('stroke-linecap','round');
    chevron.setAttribute('stroke-linejoin','round');
    chevron.style.transformOrigin='9.5px 17px';
    svg.append(chevron);
    const easing='cubic-bezier(.42,0,.2,1)';
    const frames=reduced?[{d:slim},{d:slim}]:[
      {d:current,easing},{d:slim,offset:.19,easing},{d:stretch,offset:.4,easing},
      {d:slim,offset:.61,easing},{d:slim,offset:.72,easing},{d:shape}
    ];
    morph=path.animate(frames,{duration:820});
    const at=(offset,dy,opacity)=>({offset,opacity,transform:'translateY('+sign*dy+'px) scaleY('+sign+')'});
    const glyph=chevron;
    glyph.animate(reduced?[at(0,0,1),at(1,0,1)]:[
      at(0,-3,0),at(.13,-3,0),at(.22,-2,1),at(.4,5,1),
      at(.62,1,1),at(.71,2,1),at(.8,3,0),at(1,4,0)
    ],{duration:820}).onfinish=()=>glyph.remove();
    return true;
  };
  const stop=()=>{
    clearTimeout(timer);
    morph?.cancel();
    chevron?.remove();
    document.removeEventListener('pointerdown',press,true);
  };
  const fade=()=>{
    fading=true;
    stop();
    if(reduced){host.remove();return;}
    host.animate([{opacity:1},{opacity:0}],{duration:190,fill:'forwards'}).finished.then(()=>host.remove());
  };
  const press=e=>{
    if(!e.isTrusted || !host.isConnected || Math.hypot(e.clientX-x,e.clientY-y)>6)return;
    document.removeEventListener('pointerdown',press,true);
    if(reduced)return;
    arrow.animate([{transform:'scale(1)'},{transform:'scale(.78)',offset:.22},
      {transform:'scale(1.12)',offset:.53},{transform:'scale(.97)',offset:.78},
      {transform:'scale(1)'}],{duration:310});
    for(const angle of [-82,-47,-12,23]){
      const ray=el(tip,'height:9px;width:2.5px;left:-1.25px;top:-4.5px;border-radius:2px;box-shadow:0 0 0 1px #fff9');
      ray.style.background=color;
      const rotate='rotate('+angle+'deg) ';
      ray.animate([{transform:rotate+'translateY(-7px) scaleY(.2)',opacity:0},
        {transform:rotate+'translateY(-15px)',opacity:1,offset:.32},
        {transform:rotate+'translateY(-24px) scaleY(.22)',opacity:0}],
        {duration:310,easing:'ease-out',fill:'forwards'});
    }
  };
  if(!guide)document.addEventListener('pointerdown',press,true);
  timer=setTimeout(fade,travel+(guide?2000:idleMs));
  if(direction)scroll(direction);
  return {travel,scroll,dispose(state){
    // Replacement is immediate even during the outgoing opacity animation.
    stop();
    if(!state){host.remove();return;}
    if(fading)return;
    badge.style.background='#526173';
    badge.textContent=state;
    tip.style.filter='grayscale(1)';
    timer=setTimeout(fade,460);
  }};
}

export async function quietPointer(page,state='En pausa',participant=agent){
  await pointers.get(page)?.get(participant.id)?.dispose(state);
}

export async function scrollPointer(page,pixels){
  if(!pixels)return;
  const sign=Math.sign(pixels);
  const prior=pointers.get(page)?.get(agent.id);
  if(await prior?.scroll?.(sign))return;
  await point(page,null,false,agent,false,sign);
}

export async function point(page,box,recording=false,participant=agent,guide=false,direction=0) {
  let entries=pointers.get(page);
  if(!entries){entries=new Map();pointers.set(page,entries);}
  const prior=entries.get(participant.id);
  const previous=prior?.position && Date.now()-prior.time<idleMs ? prior.position : null;
  await prior?.dispose();
  const session=await page.context().newCDPSession(page);
  let timer,objectId,closed=false;
  const close=async()=>{
    if(closed)return;
    closed=true;
    clearTimeout(timer);
    await session.detach().catch(()=>{});
  };
  try {
    const {frameTree}=await session.send('Page.getFrameTree');
    const {executionContextId}=await session.send('Page.createIsolatedWorld',{
      frameId:frameTree.frame.id,worldName:'bridge-pointer'});
    const {result}=await session.send('Runtime.callFunctionOn',{executionContextId,
      arguments:[{value:{rect:box,previous,label:participant.label,color:participant.color,idleMs,guide,direction}}],
      functionDeclaration:drawPointer.toString()});
    objectId=result.objectId;
    if(!objectId)throw Error('Pointer unavailable.');
    const dispose=async state=>{
      if(closed)return;
      await session.send('Runtime.callFunctionOn',{objectId,functionDeclaration:'function(s){this.dispose(s)}',
        arguments:[{value:state??null}]}).catch(()=>{});
      // Keep the paused overlay reachable until replacement or the session timeout.
      if(!state)await close();
    };
    const entry={position:box?{x:box.x+box.width/2,y:box.y+box.height/2}:null,dispose};
    const refresh=()=>{
      entry.time=Date.now();
      clearTimeout(timer);
      timer=setTimeout(()=>dispose(),guide?2900:idleMs+1000);
      timer.unref();
    };
    if(!guide)entry.scroll=async sign=>{
      if(closed)return false;
      const reply=await session.send('Runtime.callFunctionOn',{objectId,
        functionDeclaration:'function(sign){return this.scroll(sign)}',arguments:[{value:sign}]}).catch(()=>null);
      if(!reply?.result.value)return false;
      refresh();
      return true;
    };
    entries.set(participant.id,entry);
    refresh();
    if(recording){
      const info=await session.send('Runtime.callFunctionOn',{objectId,functionDeclaration:'function(){return this.travel}'});
      await new Promise(resolve=>setTimeout(resolve,info.result.value));
    }
  } catch(err){await close();throw err;}
}
// The worker serializes frames, input and handoff. Only the hint in this
// document's isolated world is suppressed, never site content or the cursor.
const localHints=new WeakMap();
export function hasLocalHint(page){return localHints.has(page);}
export async function viewerFrame(page,options){
  const visible=localHints.get(page);
  if(!visible)return page.screenshot(options);
  try {
    await visible(false);
    return await page.screenshot(options);
  } finally {
    await visible(true);
  }
}

// The site hint can only open the offline panel, never return control.
// Instructions and all control actions remain outside the site.
export async function hintHelp(page,onReview){
  const session=await page.context().newCDPSession(page);
  function render(){
    const host=document.createElement('div');
    host.style.cssText='all:initial!important;position:fixed!important;inset:auto 12px 22px!important;pointer-events:none!important;z-index:2147483647!important';
    const note=document.createElement('div');
    note.style.cssText='margin:auto;width:fit-content;padding:12px 18px;background:#161228;color:#f7f6f7;border-radius:16px;box-shadow:0 4px 18px #0003;font:600 14px/1.5 system-ui;text-align:center';
    note.textContent='Tu turno · Browser Bridge ';
    const review=document.createElement('button');
    const label=document.createElement('span');
    label.textContent='Listo · revisar';
    label.style.cssText='position:relative;top:2px';
    review.append(label);
    review.style.cssText='pointer-events:auto;margin-left:8px;padding:7px 12px;border:0;border-radius:10px;background:#b7b0ff;color:#161228;font:inherit;cursor:pointer';
    note.append(review);
    host.attachShadow({mode:'closed'}).append(note);
    const clicked=Promise.withResolvers(),closed=Promise.withResolvers();
    review.onclick=e=>{if(e.isTrusted)clicked.resolve(true);};
    const remove=()=>{
      clearTimeout(timer);
      removeEventListener('pagehide',remove);
      host.remove();
      clicked.resolve(false);
      closed.resolve();
    };
    const timer=setTimeout(remove,30000);
    addEventListener('pagehide',remove);
    document.documentElement.append(host);
    return {clicked:clicked.promise,closed:closed.promise,remove,visible:on=>{note.style.opacity=on?'':'0';}};
  }
  try{
    const {frameTree}=await session.send('Page.getFrameTree');
    const {executionContextId}=await session.send('Page.createIsolatedWorld',{
      frameId:frameTree.frame.id,worldName:'bridge-hint'});
    const {result}=await session.send('Runtime.callFunctionOn',{executionContextId,functionDeclaration:render.toString()});
    if(!result.objectId)throw Error('Help hint unavailable.');
    const visible=async on=>{
      const reply=await session.send('Runtime.callFunctionOn',{objectId:result.objectId,
        functionDeclaration:'function(on){this.visible(on)}',arguments:[{value:on}]});
      if(reply.exceptionDetails)throw Error('Cannot isolate help hint.');
    };
    localHints.set(page,visible);
    const close=async()=>{
      if(localHints.get(page)!==visible)return;
      localHints.delete(page);
      await session.detach().catch(()=>{});
    };
    session.send('Runtime.callFunctionOn',{objectId:result.objectId,awaitPromise:true,
      functionDeclaration:'function(){return this.closed}'}).then(close,close);
    if(onReview)session.send('Runtime.callFunctionOn',{objectId:result.objectId,awaitPromise:true,
      functionDeclaration:'function(){return this.clicked}'}).then(({result})=>{
        if(result.value===true)onReview();
      }).catch(()=>{});
    return async()=>{
      await session.send('Runtime.callFunctionOn',{objectId:result.objectId,functionDeclaration:'function(){this.remove()}'}).catch(()=>{});
      await close();
    };
  }catch(err){await session.detach().catch(()=>{});throw err;}
}

export async function showHelp(browser,request,label,tools,onReady) {
  const panel=await browser.newContext({offline:true,serviceWorkers:'block',viewport:{width:540,height:550}});
  try {
    const page=await panel.newPage();
    await page.setContent(`<!doctype html><html lang="es"><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
      <title>Browser Bridge · Tu turno</title>
      <style>body{margin:0;color:#183247;background:#f1f6f8;font:16px/1.55 system-ui}
      header{background:#102739;color:white;padding:16px 24px;font-weight:650}
      main{margin:22px;padding:24px;border-radius:16px;background:white;overflow-wrap:anywhere}
      h1{font-size:24px;margin:8px 0}small{font-weight:bold;color:#00735f}
      button#ready{display:block;width:100%;border:0;border-radius:10px;background:#007565;color:white;padding:14px;font:600 15px system-ui;margin-top:18px;cursor:pointer}footer{padding:14px;background:#def6ee;border-radius:10px}li{padding:4px}</style>
      <header>Browser Bridge</header><main><small>BLOQUEO HUMANO ACTIVO</small>
      <h1>El agente solicita tu ayuda</h1><p></p><ol></ol>
      <footer>El agente no puede ver ni controlar esta instancia. Completa los pasos en Chrome.
      Antes de devolver el control, cierra las páginas sensibles. El agente podrá ver y manejar las pestañas de esta instancia.</footer>
      <button id="ready" disabled>Listo, devolver control al agente</button></main>`);
    await page.exposeBinding('showStep',async({frame},index)=>{
      if(frame!==page.mainFrame() || frame.url()!=='about:blank' || !Number.isSafeInteger(index))return;
      const selector=request.steps[index]?.selector;
      if(!selector)return;
      const target=tools.desktopTab(request.tab);
      const element=target.locator('css='+selector);
      if(await element.count()!==1)return;
      await target.bringToFront();
      await element.scrollIntoViewIfNeeded({timeout:1000});
      const box=await element.boundingBox({timeout:1000});
      if(box)await point(target,box,false,agent,true);
    });
    await page.evaluate(({reason,steps,label})=>{
      document.querySelector('header').append(' · '+label);
      document.querySelector('p').textContent=reason;
      for(const [index,step] of steps.entries()){
        const li=document.createElement('li');
        li.textContent=step.text;
        if(step.selector){
          const button=document.createElement('button');
          button.textContent='Mostrar';
          button.style.cssText='margin-left:10px;border:0;border-radius:6px;padding:6px 10px;color:white;background:#00735f';
          button.onclick=e=>{if(e.isTrusted)window.showStep(index).catch(()=>{});};
          li.append(button);
        }
        document.querySelector('ol').append(li);
      }
    },{...request,label});
    // Only a trusted click in this exact offline document can complete the request.
    // No global binding survives navigation or is exposed to the visited site.
    if(onReady)page.evaluate(()=>new Promise(resolve=>{
      const button=document.querySelector('#ready');
      button.disabled=false;
      button.onclick=e=>{
        if(!e.isTrusted || location.href!=='about:blank')return;
        e.currentTarget.disabled=true;
        resolve(true);
      };
    })).then(ok=>{if(ok && !page.isClosed() && page.url()==='about:blank')onReady();}).catch(()=>{});
    await page.bringToFront();
    return {page,close:()=>panel.close()};
  } catch(err){await panel.close();throw err;}
}
