import {readFileSync} from 'node:fs';
import {digest,sharedAuth} from './auth.js';

const cookie='__Host-abb-viewer';
const paths=new Map([
  ['/viewer/',['text/html; charset=utf-8','./viewer/index.html']],
  ['/viewer/app.js',['text/javascript; charset=utf-8','./viewer/app.js']],
  ['/viewer/app.css',['text/css; charset=utf-8','./viewer/app.css']],
  ['/viewer/argon.png',['image/png','../desktop/argon.png']]
]);
const fail=()=>{throw Error('Invalid viewer input');};
const integer=(x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max?x:fail();

// Copy only fields belonging to the selected action. Neither the MCP tool
// name nor the controller identity can be supplied by a browser.
export function viewerArgs(a){
  const {op}=a;
  const out={op};
  if(['wake','take','share'].includes(op))return out;
  if(op!=='open' && !(op==='frame' && a.tab===undefined))out.tab=integer(a.tab,1,Number.MAX_SAFE_INTEGER);
  switch(op){
    case 'frame':case 'back':case 'forward':case 'reload':case 'close':break;
    case 'tap':case 'scroll':
      out.x=integer(a.x,0,16384);out.y=integer(a.y,0,16384);
      if(op==='scroll')out.dy=integer(a.dy,-4000,4000);
      break;
    case 'open':case 'navigate':{
      if(typeof a.url!=='string'||a.url.length>4096)fail();
      const u=new URL(a.url);
      if(!['http:','https:'].includes(u.protocol)||u.username||u.password)fail();
      out.url=u.href;
      break;
    }
    case 'resize':
      out.width=integer(a.width,320,2560);out.height=integer(a.height,240,2160);
      break;
    case 'text':
      if(typeof a.text!=='string'||a.text.length>4096)fail();
      out.text=a.text;
      break;
    case 'key':
      if(!['Enter','Tab','Backspace','Escape','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(a.key))fail();
      out.key=a.key;
      break;
    default:fail();
  }
  return out;
}

export function makeViewer(config,url,dispatch){
  if(!url || config?.strategy!=='oidc' || config.authorization?.mode!=='enforce')
    throw Error('Viewer requires shared OIDC, enforced IAM and publicUrl');
  const origin='https://'+new URL(url).host;
  const auth=sharedAuth({...config,renewSessions:false},{viewer:true});
  return viewerHandler(origin,auth,dispatch);
}

export function viewerHandler(origin,auth,dispatch){
  const assets=new Map([...paths].map(([path,[type,file]])=>[path,{type,data:readFileSync(new URL(file,import.meta.url))}]));
  const inFlight=new Set();
  // Keep dimensions only, for the life of this phone's control of one browser.
  // A reload can resume the same session without persisting anything on the phone.
  const viewports=new Map();
  function forget(key){
    clearTimeout(viewports.get(key)?.timer);
    viewports.delete(key);
  }
  return async(req,res)=>{
    const json=(status,data)=>res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(data));
    const set=(value,age)=>res.setHeader('Set-Cookie',cookie+'='+value+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+age);
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    if('https://'+req.headers.host!==origin)return res.writeHead(404).end();
    const asset=assets.get(req.url);
    if(req.method==='GET' && asset)return res.writeHead(200,{'Content-Type':asset.type}).end(asset.data);
    if(req.method!=='POST'||req.url!=='/viewer/api'||req.headers.origin!==origin||
      req.headers['content-type']!=='application/json')return res.writeHead(403).end();
    const token=req.headers.cookie?.split(/;\s*/).find(c=>c.startsWith(cookie+'='))?.slice(cookie.length+1);
    const header='Bearer '+token;
    try{
      const chunks=[];let n=0;
      for await(const b of req){if((n+=b.length)>24576)fail();chunks.push(b);}
      const body=JSON.parse(Buffer.concat(chunks));
      if(body.op==='login'){
        const {reply:{ticket,url,code,interval}}=await auth('/login');
        set(ticket,900);
        return json(200,{url,code,interval});
      }
      if(!token)return json(401,{});
      if(body.op==='poll'){
        const {reply}=await auth('/poll',null,{ticket:token});
        if(reply.interval)return json(200,{interval:reply.interval});
        set(reply.credential,1800);
        return json(200,{ready:true});
      }
      if(body.op==='logout'){
        set('',0);
        await auth('/logout',header);
        const viewer=digest(token);
        for(const [key,entry] of viewports)if(entry.viewer===viewer)forget(key);
        return json(200,{});
      }
      const {owner,check,until}=await auth('/viewer',header);
      const viewer=digest(token);
      if(inFlight.has(viewer))return json(409,{});
      inFlight.add(viewer);
      try{
        if(body.op==='devices'){
          await check('list');
          return json(200,await dispatch({owner,op:'devices'}));
        }
        const args=viewerArgs(body);
        if(typeof body.device!=='string'||body.device.length!==36)fail();
        const slot=integer(body.slot,0,3);
        const send=command=>dispatch({owner,check,device:body.device,slot,binding:body.binding,args:{...command,viewer,until}});
        const key=JSON.stringify([viewer,body.device,slot,slot?body.binding:null]);
        const sizes=viewports.get(key)?.tabs;
        // A resize also focuses the page. Restore the selected tab last, while
        // the desktop still blocks the agent. Every send rechecks IAM and lock.
        if(args.op==='share'&&sizes?.size){
          const order=[...sizes.keys()].sort((a,b)=>Number(a===body.tab)-Number(b===body.tab));
          for(const tab of order){
            const {width,height}=sizes.get(tab);
            const result=await send({op:'resize',tab,width,height});
            if(result.unavailable)return json(200,{restoreFailed:true});
          }
        }
        // The viewer measures the original CSS pixels from the live frame.
        // Restore is constrained by exactly the same limits as an ordinary resize.
        const original=args.op==='resize'&&body.original
          ? viewerArgs({op:'resize',tab:args.tab,width:body.original.width,height:body.original.height})
          : undefined;
        const data=await send(args);
        if(!data.unavailable){
          if(args.op==='resize'&&original){
            if(!sizes){
              const timer=setTimeout(()=>forget(key),Math.max(0,until-Date.now()));
              timer.unref();
              viewports.set(key,{viewer,tabs:new Map(),timer});
            }
            const tabs=viewports.get(key).tabs;
            const {width,height}=tabs.get(args.tab)??original;
            tabs.set(args.tab,{width,height,manual:body.auto!==true});
          }
          if(args.op==='close')sizes?.delete(args.tab);
          if(args.op==='frame'&&data.mine&&sizes){
            const live=new Set(data.tabs.map(t=>t.tab));
            for(const tab of sizes.keys())if(!live.has(tab))sizes.delete(tab);
            if(sizes.get(data.tab)?.manual)data.manualSize=true;
          }
          if(data.shared||(args.op==='frame'&&!data.mine))forget(key);
        }
        return json(200,data);
      }catch{return json(409,{});}
      finally{inFlight.delete(viewer);}
    }catch{return json(401,{});}
  };
}
