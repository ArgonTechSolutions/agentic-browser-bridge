// Only visual hints enter the site. Instructions live in a separate, offline
// context. The page has no API for returning control to the agent.
export async function point(page,box) {
  const session=await page.context().newCDPSession(page);
  try {
    const {frameTree}=await session.send('Page.getFrameTree');
    const {executionContextId}=await session.send('Page.createIsolatedWorld',{
      frameId:frameTree.frame.id,worldName:'bridge-pointer'});
    await session.send('Runtime.callFunctionOn',{executionContextId,arguments:[{value:box}],
      functionDeclaration:function(rect){
        globalThis.previousPointer?.remove();
        const host=document.createElement('div');
        host.style.cssText='position:fixed!important;pointer-events:none!important;z-index:2147483647!important;inset:0!important';
        const root=host.attachShadow({mode:'closed'});
        const ring=document.createElement('div');
        ring.style.cssText='position:absolute;outline:3px solid #0ba991;border-radius:6px;background:#27ceaf18';
        Object.assign(ring.style,{left:rect.x+'px',top:rect.y+'px',width:rect.width+'px',height:rect.height+'px'});
        const arrow=document.createElement('div');
        arrow.style.cssText='position:absolute;left:50%;top:50%;width:21px;height:26px;background:#007665;clip-path:polygon(0 0,100% 60%,58% 65%,81% 96%,60% 100%,38% 69%,0 94%)';
        ring.append(arrow);
        root.append(ring);
        document.documentElement.append(host);
        globalThis.previousPointer=host;
        setTimeout(()=>host.remove(),1100);
      }.toString()});
  } finally {await session.detach().catch(()=>{});}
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
      if(box)await point(target,box);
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
