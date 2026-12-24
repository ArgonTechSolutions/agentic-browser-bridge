import {mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {size,decode,chunkSize} from '../files.js';

// Rebuild only generated, sequential PNG names. A remote client never picks
// a filesystem path or supplies a renderer command.
export async function receiveTake(dir,send){
  const {total}=await send('record_stop');
  const bytes=Buffer.alloc(size(total));
  try {
    for(let offset=0;offset<total;offset+=chunkSize){
      const part=await send('record_read',{offset});
      decode(part.data,Math.min(chunkSize,total-offset)).copy(bytes,offset);
    }
  } finally {await send('record_clear').catch(()=>{});}
  const end=bytes.indexOf(10);
  if(end<1 || end>3*1024*1024)throw Error('Invalid recording manifest.');
  const {geometry:g,events,frames,stopEpochSeconds}=JSON.parse(bytes.subarray(0,end));
  if(!Array.isArray(frames)||!frames.length||frames.length>3600||
      !Array.isArray(events)||events.length>10000||!Number.isFinite(stopEpochSeconds)||
      ![g.widthCss,g.heightCss,g.dpr,g.timeOrigin].every(n=>Number.isFinite(n)&&n>0))
    throw Error('Invalid recording metadata.');
  const id=randomUUID(),root=join(dir,id);
  await mkdir(root,{mode:0o700});
  try {
    let offset=end+1;
    const images=[];
    for(const {epochSeconds,length,metadata} of frames){
      const image=bytes.subarray(offset,offset+size(length));
      if(image.length!==length || !Number.isFinite(epochSeconds) ||
        image.toString('hex',0,8)!=='89504e470d0a1a0a')throw Error('Invalid frame.');
      const file='frame-'+String(images.length).padStart(6,'0')+'.png';
      await writeFile(join(root,file),image,{flag:'wx',mode:0o600});
      images.push({file,epochSeconds,metadata:Object.fromEntries(Object.entries(metadata).filter(([,value])=>Number.isFinite(value)))});
      offset+=length;
    }
    if(offset!==total)throw Error('Unexpected frame data.');
    const geometry={widthCss:g.widthCss,heightCss:g.heightCss,dpr:g.dpr,timeOrigin:g.timeOrigin};
    const manifest={session_id:id,task:'Browser Bridge',outcome:'Recorded',source:'Chrome tab',
      viewport:{width:g.widthCss,height:g.heightCss,dpr:g.dpr},geometry,
      firstFrameEpochSeconds:images[0].epochSeconds,stopEpochSeconds,frames:images,
      events:events.map(({type,x,y,epochSeconds,button,buttons})=>{
        if(!['pointermove','pointerup','pointerdown','click'].includes(type)||
          ![x,y,epochSeconds,button,buttons].every(Number.isFinite))throw Error('Invalid pointer event.');
        return {type,x,y,epochSeconds,button,buttons};
      })};
    const path=join(root,'manifest.json');
    await writeFile(path,JSON.stringify(manifest),{mode:0o600,flag:'wx'});
    return {manifest:path,frames:images.length,events:events.length};
  } catch(err){await rm(root,{recursive:true,force:true});throw err;}
}
