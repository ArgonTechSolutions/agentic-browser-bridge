// Run from the unpacked or installed desktop directory with its own Node binary.
// DEBUG is restricted to the disposable worker. Never print raw browser arguments.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
const dir=await mkdtemp(join(tmpdir(),'abb-smoke-'));
const hits=[];
const fixture=createServer((req,res)=>{
  if(req.url!=='/favicon.ico')hits.push(req.url);
  res.setHeader('Cache-Control','no-store');
  res.end('<title>Local fixture</title><button>Test</button>');
});
fixture.listen(0,'127.0.0.1');
await once(fixture,'listening');
const origin='http://127.0.0.1:'+fixture.address().port;

async function cycle(check){
  const worker=spawn(process.execPath,['apps/desktop/worker.mjs',dir],{env:{...process.env,DEBUG:'pw:browser'}});
  let args='';
  worker.stderr.on('data',data=>{args+=data;});
  const timer=setTimeout(()=>worker.kill(),45000);
  const exit=once(worker,'exit');
  const lines=createInterface({input:worker.stdout})[Symbol.asyncIterator]();
  async function call(name,args={}){
    worker.stdin.write(JSON.stringify({name,args})+'\n');
    const line=await lines.next();
    assert.ok(!line.done,'Worker stopped');
    const r=JSON.parse(line.value);
    assert.ok(!r.isError,r.content[0].text);
    return JSON.parse(r.content[0].text);
  }
  try{
    assert.equal((await call('browser_wake')).phase,'running');
    assert.ok(args.includes('--remote-debugging-pipe'));
    assert.ok(args.includes(process.platform==='win32'?'Chrome\\Application\\chrome.exe':'/opt/google/chrome/chrome'),'Expected Chrome Stable');
    for(const flag of ['--disable-sync','--disable-background-networking','--password-store=basic','--restore-last-session'])
      assert.ok(!args.includes(flag),flag);
    await check(call);
    await call('browser_release');
  }finally{
    worker.stdin.end();
    const [code]=await exit;
    clearTimeout(timer);
    assert.equal(code,0);
  }
}
try{
  let first,second;
  await cycle(async call=>{
    const page=await call('browser_open',{url:origin+'/first'});
    assert.equal(page.status,200);
    first=page.tab;
    second=(await call('browser_open',{url:origin+'/second?x=1'})).tab;
    assert.equal((await call('browser_tabs')).length,2);
  });
  console.log('PASS Chrome Stable, no Sync blockers in tested arguments, HTTP 200');
  for(const [tab,path] of [[second,'/second?x=1'],[first,'/first']]){
    hits.length=0;
    await cycle(async call=>{
      await sleep(1200);
      const tabs=await call('browser_tabs');
      assert.equal(tabs.length,2);
      assert.ok(tabs.every(t=>t.suspended && !t.url.includes('?')));
      assert.deepEqual(hits,[]);
      assert.equal((await call('browser_resume',{tab})).tab,tab);
      await sleep(500);
      assert.deepEqual(hits,[path]);
      const after=await call('browser_tabs');
      assert.equal(after.length,2);
      assert.equal(after.filter(t=>t.suspended).length,1);
    });
  }
  console.log('PASS 2 sleep cycles, 0 page requests during wake/list, 1 request per resume');
}finally{
  fixture.close();
  await rm(dir,{recursive:true,force:true,maxRetries:4});
}
