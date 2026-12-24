// The agent is the first participant. Only display metadata enters the
// renderer. Authorization and handback stay outside the visited document.
const agent = Object.freeze({id:'agent',label:'Agente',color:'#202328'});
const pointers=new WeakMap();

function drawPointer({rect,previous,label,color,recording,guide}) {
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
  const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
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
  const travel=reduced?0:moving?Math.min(540,375+distance*.32):310;
  if(travel){
    // Ease into the first crest, then let each rebound lose energy. Bound
    // the travel beyond the target independently of the length of the jump.
    const overshoot=Math.min(.12,13/Math.max(1,distance));
    const tilt=Math.max(-13,Math.min(13,-dx/15));
    const settle='cubic-bezier(.37,0,.63,1)';
    const pose=(offset,k,lift,angle,scale,easing=settle,bend=0)=>({
      offset,easing,transform:'translate('+(dx*k+bend)+'px,'+(dy*k-lift)+'px) rotate('+angle+'deg) scale('+scale+')'
    });
    if(moving){
      // Sample a bowed path in advance so the compositor can play it
      // without a JS frame loop. Bend sideways for vertical moves.
      const arc=Math.min(48,distance*.16);
      let side=dx<0?1:-1;
      // Curve inward when both targets are close to a viewport edge.
      const midX=x+dx/2,midY=y+dy/2;
      if(midY<arc || midX+side*dy*arc/distance<0 || midX+side*dy*arc/distance>innerWidth)side*=-1;
      const flight=Array.from({length:17},(_,i)=>{
        const t=i/16;
        const progress=t*t*(3-2*t);
        const bow=4*progress*(1-progress);
        const k=1-progress*(1+overshoot);
        const bend=arc*bow*side*dy/distance;
        const lift=-arc*bow*side*dx/distance;
        return pose(.56*t,k,lift,tilt*(bow-.45*progress),1+.085*bow-.06*progress,
          'linear',bend);
      });
      tip.animate([
        ...flight,
        pose(.73,overshoot*.4,Math.min(4,arc),tilt*.23,1.055),
        pose(.88,-overshoot*.12,0,-tilt*.08,.985),
        pose(1,0,0,0,1)
      ],{duration:travel});
    }else{
      tip.animate([
        {...pose(0,0,0,-7,.62,'ease-out'),opacity:0},
        {...pose(.42,0,0,3,1.15),opacity:1},
        pose(.7,0,0,-1,.96),pose(1,0,0,0,1)
      ],{duration:travel});
    }
    // The name tag trails the arrow on takeoff and catches up at rest.
    const lag=Math.max(-14,Math.min(14,dx*.08));
    badge.animate([
      pose(0,0,0,0,1),
      {offset:.3,transform:'translate('+lag+'px,5px) rotate('+(-tilt*.35)+'deg)'},
      {offset:.63,transform:'translate('+(-lag*.45)+'px,-3px) rotate('+(tilt*.18)+'deg)'},
      pose(.82,0,-1,0,1),pose(1,0,0,0,1)
    ],{duration:travel});
  }
  let timer,finished=false;
  const fade=()=>{
    if(finished)return;
    finished=true;
    clearTimeout(timer);
    document.removeEventListener('pointerdown',press,true);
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
  timer=setTimeout(fade,travel+(recording?1250:guide?2000:900));
  return {travel,dispose(state){
    if(finished)return;
    if(!state){host.remove();fade();return;}
    document.removeEventListener('pointerdown',press,true);
    clearTimeout(timer);
    badge.style.background='#526173';
    badge.textContent=state;
    tip.style.filter='grayscale(1)';
    timer=setTimeout(fade,460);
  }};
}

export async function quietPointer(page,state='En pausa',participant=agent){
  await pointers.get(page)?.get(participant.id)?.dispose(state);
}

export async function point(page,box,recording=false,participant=agent,guide=false) {
  let entries=pointers.get(page);
  if(!entries){entries=new Map();pointers.set(page,entries);}
  const prior=entries.get(participant.id);
  const previous=prior && Date.now()-prior.time<4500 ? prior.position : null;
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
      arguments:[{value:{rect:box,previous,label:participant.label,color:participant.color,recording,guide}}],
      functionDeclaration:drawPointer.toString()});
    objectId=result.objectId;
    if(!objectId)throw Error('Pointer unavailable.');
    const dispose=async state=>{
      if(closed)return;
      await session.send('Runtime.callFunctionOn',{objectId,functionDeclaration:'function(s){this.dispose(s)}',
        arguments:[{value:state??null}]}).catch(()=>{});
      await close();
    };
    entries.set(participant.id,{position:{x:box.x+box.width/2,y:box.y+box.height/2},time:Date.now(),dispose});
    timer=setTimeout(close,2900);
    if(recording){
      const info=await session.send('Runtime.callFunctionOn',{objectId,functionDeclaration:'function(){return this.travel}'});
      await new Promise(resolve=>setTimeout(resolve,info.result.value));
    }
  } catch(err){await close();throw err;}
}
export async function showHelp(browser,request,label,tools) {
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
      footer{padding:14px;background:#def6ee;border-radius:10px}li{padding:4px}</style>
      <header>Browser Bridge</header><main><small>BLOQUEO HUMANO ACTIVO</small>
      <h1>El agente solicita tu ayuda</h1><p></p><ol></ol>
      <footer>El agente no puede ver ni controlar esta instancia. Completa los pasos en Chrome.
      Cuando termines, usa «Devolver control» en la bandeja de Browser Bridge.</footer></main>`);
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
    await page.bringToFront();
    return panel;
  } catch(err){await panel.close();throw err;}
}
