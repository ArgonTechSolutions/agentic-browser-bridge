import {randomUUID} from 'node:crypto';
import {open,stat} from 'node:fs/promises';
import {chunkSize,size,safeName,decode} from '../files.js';
import {validateArgs} from '../engine/browser.js';

export class Transfers {
  downloads=new Map();
  clear(hidden=false){
    this.hidden=hidden;
    this.upload=undefined;
    this.downloads.clear();
  }
  watch(page){
    page.on('download',async download=>{
      if(this.hidden)return;
      const id=randomUUID();
      const record={id,name:'download.bin',ready:false};
      try {record.name=safeName(download.suggestedFilename());}catch{}
      this.downloads.set(id,record);
      try{
        record.path=await download.path();
        record.size=size((await stat(record.path)).size);
        record.ready=true;
      }catch{record.error='Download failed or exceeds 32 MiB.';}
    });
  }
  async run(args,tools){
    if(this.hidden)throw Error('Private session.');
    const {op,id,offset}=args;
    const info=({id,name,size,ready,error})=>({id,name,size,ready,error});
    if(op==='list')return [...this.downloads.values()].map(info);
    if(op==='info'||op==='read'){
      const item=this.downloads.get(id);
      if(!item?.ready)throw Error('Download unavailable.');
      if(op==='info')return info(item);
      if(size(offset)>=item.size)throw Error('Invalid offset.');
      const file=await open(item.path,'r');
      try{
        const buf=Buffer.alloc(Math.min(item.size-offset,chunkSize));
        const {bytesRead}=await file.read(buf,0,buf.length,offset);
        return {data:buf.subarray(0,bytesRead).toString('base64')};
      }finally{await file.close();}
    }
    if(op==='begin'){
      this.upload={id:randomUUID(),name:safeName(args.file),total:size(args.total),offset:0,parts:[]};
      return {id:this.upload.id};
    }
    const entry=this.upload;
    if(!entry || entry.id!==id)throw Error('Unknown transfer.');
    if(op==='write'){
      if(entry.offset!==offset || offset>=entry.total)throw Error('Invalid offset.');
      const part=decode(args.data,Math.min(entry.total-offset,chunkSize));
      entry.parts.push(part);
      entry.offset+=part.length;
      return {ok:true};
    }
    if(op!=='attach'||entry.offset!==entry.total)throw Error('Incomplete upload.');
    this.upload=undefined;
    const {tab,selector}=args;
    validateArgs('browser_click',{tab,selector});
    await tools.attachFile(tab,selector,{name:entry.name,mimeType:'application/octet-stream',buffer:Buffer.concat(entry.parts)});
    return {tab,file:entry.name,size:entry.total};
  }
}
