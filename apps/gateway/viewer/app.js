const $=id=>document.getElementById(id);
let device,bindings,slot=0,tab,mine=false,epoch=0,timer,loginTimer,busy=false,drag;
const frame=$('frame'),screenBox=$('screen');
function clearFrame(){
  frame.hidden=true;frame.removeAttribute('src');$('empty').hidden=false;
  $('empty').textContent='Sin imagen';drag=undefined;
}
function clearInput(){
  $('text').value='';$('address').value='';
}
function page(id){
  epoch++;clearTimeout(timer);clearTimeout(loginTimer);clearFrame();clearInput();
  for(const panel of ['login','devices','viewer'])$(panel).hidden=panel!==id;
  $('logout').hidden=id==='login';
  $('message').textContent='';
  $('start').hidden=false;$('challenge').hidden=true;
  $('code').textContent='';$('sso').removeAttribute('href');
  $('list').replaceChildren();$('tabs').replaceChildren();$('help').textContent='';
}
async function api(body){
  const res=await fetch('/viewer/api',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body),cache:'no-store',signal:AbortSignal.timeout(45000)});
  if(res.status===401){page('login');throw Error('Inicia sesión para continuar.');}
  if(!res.ok)throw Error('Equipo ocupado o sin acceso. Comprueba el estado antes de reintentar.');
  return res.json();
}
function error(e){$('message').textContent=e.message;}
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
  epoch++;clearTimeout(timer);tab=undefined;mine=false;clearFrame();clearInput();
  $('control').hidden=$('wake').hidden=$('controls').hidden=$('help').hidden=true;
  $('tabs').replaceChildren();$('state').textContent='Conectando…';
  screenBox.className='';$('zoom').textContent='Ampliar';schedule(0);
}
function schedule(delay=750){
  clearTimeout(timer);
  if(!document.hidden&&!$('viewer').hidden)timer=setTimeout(()=>run('frame'),delay);
}
function render(data){
  mine=!!data.mine;
  $('controls').hidden=!mine;
  $('control').hidden=!!data.unavailable||(data.locked&&!data.canTake);
  $('control').textContent=mine?'Listo · devolver al agente':'Tomar control';
  $('wake').hidden=!data.sleeping;
  $('help').hidden=!data.help;
  $('help').textContent=['Solicitud del agente',data.help,...(data.steps||[])].join('\n');
  $('state').textContent=mine?'Tu turno · Agente bloqueado':data.locked?'Control humano':data.unavailable?'No disponible':'Solo lectura';
  screenBox.classList.toggle('input',mine);
  if(!mine)clearInput();
  if(!data.unavailable)$('message').textContent='';
  if(!data.image){
    clearFrame();$('empty').textContent=data.sleeping?'Navegador en reposo':data.locked?'Vista protegida':
      data.unavailable?'Revisa el bloqueo o la conexión del equipo.':'Sin pestañas web abiertas';
    tab=undefined;$('tabs').replaceChildren();return;
  }
  tab=data.tab;
  const options=data.tabs.map(t=>new Option(t.site,t.tab,false,t.tab===tab));
  if(JSON.stringify(data.tabs)!==$('tabs').dataset.rows || Number($('tabs').value)!==tab){
    $('tabs').replaceChildren(...options);$('tabs').dataset.rows=JSON.stringify(data.tabs);
  }
  frame.src='data:image/jpeg;base64,'+data.image;
  frame.hidden=false;$('empty').hidden=true;
}
async function run(op,fields={}){
  const id=epoch,target=tab;
  if(busy){
    if(op==='frame'){schedule(150);return;}
    if(op!=='share' && op!=='take' && !mine)return;
    // Wait only for the current observation. Never queue duplicate actions.
    if(busy!=='frame')return;
    busy='waiting';
    while(busy && id===epoch)await new Promise(resolve=>setTimeout(resolve,30));
    if(id!==epoch||tab!==target||document.hidden)return;
  }
  clearTimeout(timer);busy=op;
  try{
    const data=await api({op,device,slot,binding:bindings[slot],tab,...fields});
    if(id!==epoch || document.hidden)return;
    if(op==='frame')render(data);
    else if(data.unavailable)throw Error('Acción no disponible. Comprueba la pestaña.');
    else{
      if(data.tab)tab=data.tab;
      if(op==='close'||op==='share')tab=undefined;
      $('message').textContent='';
    }
  }catch(e){
    if(id===epoch){
      clearFrame();$('state').textContent=e.message;
      if(op!=='frame')error(e);
    }
  }finally{busy=false;if(id===epoch)schedule(op==='frame'?750:60);}
}
$('slot').onchange=()=>{slot=Number($('slot').value);reset();};
$('tabs').onchange=()=>{epoch++;tab=Number($('tabs').value);clearFrame();clearInput();schedule(0);};
$('wake').onclick=()=>run('wake');
$('control').onclick=()=>run(mine?'share':'take');
$('zoom').onclick=()=>{$('zoom').textContent=screenBox.classList.toggle('zoom')?'Ajustar':'Ampliar';};
for(const b of document.querySelectorAll('[data-key]'))b.onclick=()=>run('key',{key:b.dataset.key});
for(const b of document.querySelectorAll('[data-op]'))b.onclick=()=>run(b.dataset.op);
$('close').onclick=()=>{if(tab&&confirm('¿Cerrar esta pestaña?'))run('close');};
$('new').onclick=()=>{$('address').value='';$('address').focus();$('nav').dataset.new='yes';$('nav').querySelector('button').textContent='Abrir';};
$('nav').onsubmit=e=>{
  e.preventDefault();
  const url=$('address').value;
  run(!tab||$('nav').dataset.new?'open':'navigate',{url});
  $('address').value='';delete $('nav').dataset.new;$('nav').querySelector('button').textContent='Ir';
};
$('keyboard').onsubmit=e=>{
  e.preventDefault();
  const text=$('text').value;
  if(text){$('text').value='';run('text',{text});}
};
const size=(w,h)=>{$('width').value=w;$('height').value=h;$('resize').requestSubmit();};
$('phone').onclick=()=>size(Math.max(320,innerWidth),Math.max(240,innerHeight));
$('desktop').onclick=()=>size(1280,720);
$('rotate').onclick=()=>size($('height').value,$('width').value);
$('resize').onsubmit=e=>{e.preventDefault();run('resize',{width:+$('width').value,height:+$('height').value});};
frame.onwheel=e=>{
  if(!mine||screenBox.classList.contains('zoom'))return;
  e.preventDefault();
  const r=frame.getBoundingClientRect();
  run('scroll',{x:Math.floor(e.offsetX*frame.naturalWidth/r.width),y:Math.floor(e.offsetY*frame.naturalHeight/r.height),dy:Math.max(-4000,Math.min(4000,Math.round(e.deltaY)))});
};
frame.onpointerdown=e=>{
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
  if(document.hidden){epoch++;clearFrame();clearInput();clearTimeout(timer);}
  else schedule(0);
});
devices();
