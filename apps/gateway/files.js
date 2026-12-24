import {receiveTake} from './record.js';
import {constants} from 'node:fs';
import {open,rm,readdir,lstat,mkdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {stateDir} from '../state.js';
import {request,shared} from './local.js';
import {chunkSize,limit,size,safeName,decode} from '../files.js';

export const fileTools=[
  ['browser_record_start','Request local tray approval to record one live tab for Capture. No audio. Keep the same document and viewport. Limit 2 minutes and 32 MiB.',{tab:'integer'}],
  ['browser_record_stop','Finish recording before release. Return a private manifest for Cirro encode-capture. Do not publish without approval.',{}],
  ['browser_record_cancel','Discard this take.',{}],
  ['browser_downloads','List downloads from the active desktop session. Requests local session consent.',{}],
  ['browser_download','Receive a desktop download by ID into the gateway downloads folder.',{id:'string'}],
  ['browser_uploads','List files explicitly staged in the gateway uploads folder.',{}],
  ['browser_upload','Attach one staged file to a desktop tab file input without submitting the form.',{file:'string',tab:'integer',selector:'string'}],
].map(([name,description,fields])=>({name,description,inputSchema:{type:'object',additionalProperties:false,
  properties:Object.fromEntries(Object.entries(fields).map(([key,type])=>[key,{type}])),required:Object.keys(fields)}}));

export async function folder(name) {
  const {owner} = shared ? await request('identity',{name}) : {};
  if (shared && !/^[0-9a-f]{64}$/.test(owner)) throw Error('Missing account identity.');
  const dir=join(stateDir(),shared ? owner+'-'+name : name);
  await mkdir(dir,{mode:0o700,recursive:true});
  const info=await lstat(dir);
  if (!info.isDirectory() || info.uid!==process.getuid() || info.mode&0o077) throw Error('Unsafe transfer folder.');
  return dir;
}

export async function transfer(device,name,args,signal,instance) {
  async function send(op,params={}) {
    const r=await request('call',{device,instance,name:'browser_files',args:{op,...params}},signal);
    if(r.isError)throw Error(r.content[0].text);
    return JSON.parse(r.content[0].text);
  }
  if(name==='browser_record_start')return send('record_start',{tab:args.tab});
  if(name==='browser_record_stop')return receiveTake(await folder('downloads'),send);
  if(name==='browser_record_cancel')return send('record_clear');
  if(name==='browser_downloads')return send('list');
  if(name==='browser_download'){
    const {id}=args;
    const meta=await send('info',{id});
    const total=size(meta.size);
    const dir=await folder('downloads');
    const path=join(dir,randomUUID()+'-'+safeName(meta.name));
    const temp=path+'.part';
    const file=await open(temp,'wx',0o600);
    try {
      try {
        for(let offset=0;offset<total;offset+=chunkSize){
          const {data}=await send('read',{id,offset});
          await file.writeFile(decode(data,Math.min(chunkSize,total-offset)));
        }
      } finally {await file.close();}
      await rename(temp,path);
      return {path,size:total};
    } catch(err){await rm(temp,{force:true});throw err;}
  }
  const dir=await folder('uploads');
  if(name==='browser_uploads'){
    const files=[];
    for(const entry of await readdir(dir,{withFileTypes:true})){
      if(!entry.isFile())continue;
      try{
        const file=safeName(entry.name);
        const info=await lstat(join(dir,file));
        if(info.nlink===1 && info.size<=limit)files.push({file,size:info.size});
      }catch{ /* Unavailable or unsupported name. */ }
    }
    return {dir,files};
  }
  if(name!=='browser_upload')throw Error('Unknown transfer.');
  const file=safeName(args.file);
  const input=await open(join(dir,file),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const info=await input.stat();
    if(!info.isFile() || info.nlink!==1)throw Error('Expected a regular staged file.');
    const total=size(info.size);
    const {id}=await send('begin',{file,total});
    for(let offset=0;offset<total;offset+=chunkSize){
      const buf=Buffer.alloc(Math.min(chunkSize,total-offset));
      const {bytesRead}=await input.read(buf,0,buf.length,offset);
      if(bytesRead!==buf.length)throw Error('Staged file changed.');
      await send('write',{id,offset,data:buf.toString('base64')});
    }
    return await send('attach',{id,tab:args.tab,selector:args.selector});
  }finally{await input.close();}
}
