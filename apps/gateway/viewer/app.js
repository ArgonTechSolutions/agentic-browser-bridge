const $=id=>document.getElementById(id);
let device,bindings,slot=0,tab,mine=false,epoch=0,timer,loginTimer,busy=false,drag;
const frame=$('frame'),screenBox=$('screen');
const viewer=$('viewer'),address=$('address');
let sites=[],newTab=false,messageTimer,lastFit;
function clearFrame(){
  frame.hidden=true;frame.removeAttribute('src');$('placeholder').hidden=false;
  $('empty').textContent='Sin imagen';$('fit').hidden=true;drag=undefined;
}
function keyboard(open){
  $('keyboard').hidden=!open;
  $('keys').setAttribute('aria-expanded',String(open));
  if(open)$('text').focus();
  else $('text').value='';
  fitHint();
}
function endEdit(){
  address.blur();address.value='';address.setCustomValidity('');
  viewer.classList.remove('editing');newTab=false;
  address.placeholder=sites.find(t=>t.tab===tab)?.site||'Buscar o escribir dirección';
}
function clearInput(){
  keyboard(false);endEdit();
  $('switcher').close();$('menu').close();
}
function clearSites(){
  sites=[];$('sites').replaceChildren();$('count').textContent='0';
  if(!viewer.classList.contains('editing'))address.placeholder='Buscar o escribir dirección';
}
function page(id){
  epoch++;clearTimeout(timer);clearTimeout(loginTimer);clearFrame();clearInput();clearSites();
  for(const panel of ['login','devices','viewer'])$(panel).hidden=panel!==id;
  document.querySelector('header').hidden=id==='viewer';
  $('logout').hidden=id==='login';
  $('message').textContent='';
  $('start').hidden=false;$('challenge').hidden=true;
  $('code').textContent='';$('sso').removeAttribute('href');
  $('list').replaceChildren();$('request').textContent='';
}
async function api(body){
  const res=await fetch('/viewer/api',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body),cache:'no-store',signal:AbortSignal.timeout(45000)});
  if(res.status===401){page('login');throw Error('Inicia sesión para continuar.');}
  if(!res.ok)throw Error('Equipo ocupado o sin acceso. Comprueba el estado antes de reintentar.');
  return res.json();
}
function error(e){
  clearTimeout(messageTimer);
  $('message').textContent=e.message;
  messageTimer=setTimeout(()=>$('message').textContent='',5000);
}
async function devices(){
  page('devices');
  const id=epoch;
  try {
    const rows=await api({op:'devices'});
    if(id!==epoch)return;
    if(!rows.length)$('list').textContent='Todavía no hay equipos vinculados.';
    for(const d of rows){
      const b=document.createElement('button'),s=document.createElement('span');
      b.disabled=!d.viewer;
      s.textContent=!d.online?'Desconectado':d.viewer?'Ver →':'Actualizar cliente';
      b.append(d.name,s);$('list').append(b);
      b.onclick=()=>{
        page('viewer');device=d.device;bindings=d.bindings;slot=0;
        $('device').textContent=d.name;
        $('slot').replaceChildren(...d.slots.map(n=>new Option(n?'Hilo '+n:'Principal',n)));
        reset();
      };
    }
  }catch(e){if(!$('login').hidden)return;error(e);}
}
$('start').onclick=async()=>{
  $('start').disabled=true;
  try{
    const flow=await api({op:'login'});
    $('start').hidden=true;$('challenge').hidden=false;
    $('code').textContent=flow.code;$('sso').href=flow.url;
    const poll=async()=>{
      try{
        const reply=await api({op:'poll'});
        if(reply.ready)return devices();
        loginTimer=setTimeout(poll,reply.interval*1000);
      }catch(e){page('login');error(e);}
    };
    loginTimer=setTimeout(poll,flow.interval*1000);
  }catch(e){error(e);}
  finally{$('start').disabled=false;}
};
$('logout').onclick=async()=>{
  page('login');
  try{await api({op:'logout'});}catch{error(Error('No se pudo confirmar el cierre de sesión.'));}
};
$('exit').onclick=$('refresh').onclick=devices;
function reset(){
  epoch++;clearTimeout(timer);tab=undefined;mine=false;lastFit=undefined;clearFrame();clearInput();clearSites();
  $('control').hidden=$('wake').hidden=$('dock').hidden=$('help').hidden=true;
  $('help').open=false;$('state').textContent='Conectando…';
  $('slot').hidden=$('slot').length<=1;
  $('thread').textContent=$('slot').hidden?'':'· '+$('slot').selectedOptions[0].text;
  viewer.classList.remove('active');zoom(false);schedule(0);
}
function schedule(delay=750){
  clearTimeout(timer);
  if(!document.hidden&&!viewer.hidden)timer=setTimeout(()=>run('frame'),delay);
}
function fitHint(){
  $('fit').hidden=!mine||frame.hidden||!frame.naturalWidth||screenBox.classList.contains('zoom')||
    screenBox.clientHeight-frame.clientHeight<140||!$('keyboard').hidden||viewer.classList.contains('editing');
}
function phoneSize(){
  return {width:Math.max(320,Math.min(2560,screenBox.clientWidth)),
    height:Math.max(240,Math.min(2160,screenBox.clientHeight))};
}
function originalSize(){
  const {naturalWidth:width,naturalHeight:height}=frame;
  if(width>=320&&width<=2560&&height>=240&&height<=2160)return {width,height};
}
// Fit on takeover, tab changes and rotation. Height-only changes (the software
// keyboard, browser chrome or a help panel) must not reflow the remote page.
async function adapt(data,id){
  if(!mine||!data.image||data.manualSize||!matchMedia('(pointer:coarse)').matches||
    !$('keyboard').hidden||viewer.classList.contains('editing')||$('menu').open||$('switcher').open||
    (window.visualViewport&&window.visualViewport.scale!==1))return;
  const {width,height}=phoneSize();
  const key=tab+':'+width;
  if(lastFit===key)return;
  await frame.decode();
  if(id!==epoch||document.hidden||busy!=='frame')return;
  const original=originalSize();
  lastFit=key;
  if(!original||(original.width===width&&original.height===height))return;
  clearFrame();$('empty').textContent='Ajustando al móvil…';
  try{
    const reply=await api({op:'resize',device,slot,binding:bindings[slot],tab,width,height,original,auto:true});
    if(reply.unavailable)throw Error();
    if(id===epoch)zoom(false);
  }catch{
    if(id===epoch)error(Error('No se pudo ajustar la pestaña. Puedes reintentar desde Opciones.'));
  }
  return true;
}
// Some mobile browsers shrink only the visual viewport for the software keyboard.
window.visualViewport?.addEventListener('resize',()=>{
  const {height,scale}=window.visualViewport;
  viewer.style.maxHeight=scale===1&&height<innerHeight-1?Math.round(height)+'px':'';
});
new ResizeObserver(fitHint).observe(screenBox);
frame.onload=fitHint;
function zoom(on){
  screenBox.classList.toggle('zoom',on);
  $('zoom').querySelector('span').textContent=on?'Ver página completa':'Ampliar vista';
  fitHint();
}
function showSites(rows){
  if(JSON.stringify(rows)===JSON.stringify(sites)&&$('sites').querySelector('[aria-current=true]')?.value===String(tab))return;
  sites=rows;
  $('count').textContent=sites.length;
  $('sites').replaceChildren(...sites.map(t=>{
    const b=document.createElement('button');
    b.textContent=t.site;b.value=t.tab;b.setAttribute('aria-current',String(t.tab===tab));
    b.onclick=()=>{
      $('switcher').close();
      if(t.tab===tab)return;
      epoch++;tab=t.tab;clearFrame();clearInput();zoom(false);schedule(0);
    };
    return b;
  }));
  if(!viewer.classList.contains('editing'))address.placeholder=sites.find(t=>t.tab===tab)?.site||'Buscar o escribir dirección';
}
function render(data){
  const wasMine=mine;
  mine=!!data.mine;
  if(wasMine!==mine){lastFit=undefined;clearInput();}
  viewer.classList.toggle('active',mine);
  $('control').hidden=!!data.unavailable||(data.locked&&!data.canTake);
  $('control').textContent=mine?'Listo':'Tomar control';
  $('control').setAttribute('aria-label',mine?'Listo, devolver al agente':'Tomar control');
  $('wake').hidden=!data.sleeping;
  $('help').hidden=!data.help;
  if(!data.help)$('help').open=false;
  $('request').textContent=[data.help,...(data.steps||[])].join('\n');
  $('state').textContent=mine?'Tú controlas · Agente en pausa':data.locked?'Control humano':
    data.sleeping?'En reposo':data.unavailable?'No disponible':'Solo lectura';
  $('dock').hidden=!mine&&!data.image;
  address.disabled=!mine;
  $('keys').hidden=$('history').hidden=$('dimensions').hidden=!mine||!data.image;
  $('tabActions').hidden=!mine;
  $('tabs').hidden=$('more').hidden=!data.image;
  if(!data.image){
    if(tab!==undefined)clearInput();
    clearFrame();$('empty').textContent=data.sleeping?'Navegador en reposo':data.locked?'Vista protegida':
      data.unavailable?'Revisa el bloqueo o la conexión del equipo.':'Sin pestañas web abiertas';
    tab=undefined;clearSites();return;
  }
  tab=data.tab;showSites(data.tabs);
  frame.src='data:image/jpeg;base64,'+data.image;
  frame.hidden=false;$('placeholder').hidden=true;
}
async function run(op,fields={}){
  const id=epoch,target=tab;
  let next=op==='frame'?750:60;
  if(busy){
    if(op==='frame'){schedule(150);return;}
    if(!mine&&!['take','wake'].includes(op))return;
    // Wait only for the current observation. Never queue duplicate actions.
    if(busy!=='frame')return;
    busy='waiting';
    while(busy && id===epoch)await new Promise(resolve=>setTimeout(resolve,30));
    if(id!==epoch||tab!==target||document.hidden||(!mine&&!['wake','take'].includes(op)))return;
    if(frame.hidden&&['tap','scroll'].includes(op))return;
  }
  clearTimeout(timer);busy=op;
  if(op==='share'){
    $('control').disabled=true;
    $('state').textContent='Devolviendo el control…';
  }
  try{
    const data=await api({op,device,slot,binding:bindings[slot],tab,...fields});
    if(id!==epoch || document.hidden)return;
    if(op==='frame'){
      render(data);
      if(await adapt(data,id))next=0;
    }
    else if(data.restoreFailed)throw Error('No se pudo restaurar el tamaño. Conservas el control. Vuelve a pulsar Listo.');
    else if(data.unavailable)throw Error('Acción no disponible. Comprueba la pestaña.');
    else{
      if(op==='open'||op==='navigate'){
        // Don't dispatch a tap on the old image to the newly selected page.
        clearFrame();$('empty').textContent='Cargando…';tab=data.tab;
      }
      if(op==='close'||op==='share'){
        tab=undefined;clearFrame();clearInput();clearSites();zoom(false);
        if(op==='share'){mine=false;$('control').hidden=$('dock').hidden=true;}
      }
      $('message').textContent='';return true;
    }
  }catch(e){
    if(id===epoch){
      if(op==='frame'){
        mine=false;clearFrame();clearInput();clearSites();
        $('wake').hidden=$('dock').hidden=$('control').hidden=$('help').hidden=true;
        $('state').textContent='Sin conexión';$('empty').textContent=e.message;
      }else error(e);
    }
  }finally{
    if(op==='share')$('control').disabled=false;
    busy=false;if(id===epoch)schedule(next);
  }
}
$('slot').onchange=()=>{slot=Number($('slot').value);reset();};
$('wake').onclick=()=>run('wake');
$('control').onclick=()=>run(mine?'share':'take');
for(const dialog of document.querySelectorAll('dialog')){
  dialog.querySelector('.dismiss').onclick=()=>dialog.close();
  dialog.onclick=e=>{
    const r=dialog.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();
  };
}
$('tabs').onclick=()=>{keyboard(false);$('switcher').showModal();};
$('more').onclick=()=>{
  keyboard(false);$('dimensions').open=false;
  $('width').value=frame.naturalWidth;$('height').value=frame.naturalHeight;
  $('menu').showModal();
};
$('zoom').onclick=()=>{$('menu').close();zoom(!screenBox.classList.contains('zoom'));};
$('keys').onclick=()=>keyboard(true);
$('hideKeys').onclick=()=>keyboard(false);
for(const b of document.querySelectorAll('[data-key]'))b.onclick=()=>run('key',{key:b.dataset.key});
for(const b of document.querySelectorAll('[data-op]'))b.onclick=()=>{$('menu').close();run(b.dataset.op);};
$('close').onclick=()=>{
  if(tab&&confirm('¿Cerrar esta pestaña?')){$('switcher').close();run('close');}
};

// Only the submitted destination reaches the remote browser. Never turn an
// unsupported scheme, a malformed URL or embedded credentials into a search.
export function destination(value){
  const input=value.trim();
  if(!input||/[\x00-\x1f\\]/.test(input))return;
  const absolute=/^https?:\/\//i.test(input);
  const authority=input.replace(/^(?:https?:)?\/\//i,'').split(/[/?#]/,1)[0];
  const hostPort=/^(?:localhost|[\w.-]+\.[\w-]+):\d+$/i.test(authority);
  if(!absolute&&!hostPort&&/^[a-z][a-z\d+.-]*:/i.test(input))return;
  if(authority.includes('@'))return;
  const isHost=/^(?:localhost$|\[|[^\s.]+\.[^\s])/i.test(authority)&&!/\s/.test(authority);
  const localPath=/^[\w-]+\//.test(input);
  try{
    if(!absolute&&!hostPort&&!isHost&&!localPath&&!input.startsWith('//')){
      const url=new URL('https://www.google.com/search');
      url.searchParams.set('q',input);
      if(url.href.length<=4096)return {url:url.href,search:true};
      return;
    }
    if(!authority||/\s/.test(authority))return;
    const bare=input.replace(/^\/\//,'');
    let url=new URL(absolute?input:'https://'+bare);
    if(!absolute&&/^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(url.hostname))url=new URL('http://'+bare);
    if(url.username||url.password||url.href.length>4096)return;
    return {url:url.href,search:false};
  }catch{return;}
}
function updateAction(){
  address.setCustomValidity('');
  $('go').textContent=destination(address.value)?.search?'Buscar':newTab?'Abrir':'Ir';
}
address.onfocus=()=>{
  if(viewer.classList.contains('editing'))return;
  keyboard(false);viewer.classList.add('editing');fitHint();
  address.placeholder=newTab?'Nueva pestaña':'Buscar o escribir dirección';updateAction();
};
address.oninput=updateAction;
address.onkeydown=e=>{if(e.key==='Escape'){endEdit();fitHint();}};
$('cancel').onclick=()=>{endEdit();fitHint();};
$('new').onclick=()=>{
  $('switcher').close();newTab=true;address.value='';address.focus();
};
$('nav').onsubmit=async e=>{
  e.preventDefault();
  const target=destination(address.value);
  if(!target){
    address.setCustomValidity('Escribe una búsqueda o una dirección HTTP o HTTPS sin credenciales.');
    address.reportValidity();return;
  }
  const oldValue=address.value;
  if(await run(!tab||newTab?'open':'navigate',{url:target.url})){
    if(address.value===oldValue)endEdit();
    zoom(false);
  }
};
$('keyboard').onsubmit=async e=>{
  e.preventDefault();
  const text=$('text').value;
  if(text&&await run('text',{text})&&$('text').value===text)keyboard(false);
};
const size=(w,h)=>{$('width').value=w;$('height').value=h;$('resize').requestSubmit();};
$('fit').onclick=$('phone').onclick=()=>resize(phoneSize(),true);
$('desktop').onclick=()=>size(1280,720);
$('rotate').onclick=()=>size($('height').value,$('width').value);
$('resize').onsubmit=e=>{
  e.preventDefault();resize({width:+$('width').value,height:+$('height').value},false);
};
async function resize(dimensions,auto){
  if(frame.hidden)return;
  if(await run('resize',{...dimensions,original:originalSize(),auto})){
    lastFit=auto?tab+':'+dimensions.width:undefined;
    $('menu').close();zoom(false);
  }
}
frame.onwheel=e=>{
  if(!mine||screenBox.classList.contains('zoom'))return;
  e.preventDefault();
  const r=frame.getBoundingClientRect();
  run('scroll',{x:Math.floor(e.offsetX*frame.naturalWidth/r.width),y:Math.floor(e.offsetY*frame.naturalHeight/r.height),dy:Math.max(-4000,Math.min(4000,Math.round(e.deltaY)))});
};
frame.onpointerdown=e=>{
  if(viewer.classList.contains('editing')||!$('keyboard').hidden){
    endEdit();keyboard(false);fitHint();drag=undefined;return;
  }
  if(!mine||!e.isPrimary){drag=undefined;return;}
  const r=frame.getBoundingClientRect();
  drag={x:Math.floor((e.clientX-r.left)*frame.naturalWidth/r.width),y:Math.floor((e.clientY-r.top)*frame.naturalHeight/r.height),start:e.clientY,scale:frame.naturalHeight/r.height};
};
frame.onpointercancel=()=>{drag=undefined;};
frame.onpointerup=e=>{
  if(!mine||!drag)return;
  const {x,y,start,scale}=drag;drag=undefined;
  if(Math.abs(start-e.clientY)<7)run('tap',{x,y});
  else run('scroll',{x,y,dy:Math.max(-4000,Math.min(4000,Math.round((start-e.clientY)*scale)))});
};
document.addEventListener('visibilitychange',()=>{
  if($('viewer').hidden)return;
  if(document.hidden){epoch++;clearFrame();clearInput();clearSites();clearTimeout(timer);}
  else schedule(0);
});
devices();
