import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fetchModule, MOD_HEADER_SIZE} from '../js/archive.js';
import {fetchMODInfo} from '../js/module-info.js';
import {metadata, withArchiveChecksum} from '../js/mod.js';
import {md5ArrayBuffer} from '../js/spark-md5.js';

const path='Protracker/A #&/a%?.mod';
function fixture(){const bytes=new Uint8Array(1084+1024);bytes.set([77,46,75,46],1080);bytes[950]=1;return bytes;}
const digest=bytes=>createHash('md5').update(bytes).digest('hex');
const item=bytes=>metadata(path,bytes.length,null,{id:42,size:bytes.length,title:'',genre:'',md5:digest(bytes)});
const aborted=()=>new DOMException('Aborted','AbortError');
const response=(bytes,options={})=>new Response(bytes,{status:options.status||200,headers:options.headers});

test('the checksum library agrees with the catalogue fingerprints',()=>{
  const bytes=fixture();assert.equal(md5ArrayBuffer(bytes.buffer),digest(bytes));
  assert.equal(md5ArrayBuffer(new TextEncoder().encode('abc').buffer),'900150983cd24fb0d6963f7d28e17f72');
});

test('primary success makes one uncached, credential-free request',async()=>{
  const bytes=fixture(),calls=[];
  const result=await fetchModule(item(bytes),{fetcher:async(url,options)=>{calls.push({url,options});return response(bytes);}});
  assert.deepEqual(new Uint8Array(result.bytes),bytes);assert.equal(calls.length,1);
  assert.equal(calls[0].options.cache,'no-store');assert.equal(calls[0].options.credentials,'omit');
  assert.match(calls[0].url,/A%20%23%26\/a%25%3F\.mod$/);
});

test('HTTP failure and network failure fall back to a verified Mod Archive copy',async()=>{
  const bytes=fixture();
  for(const failure of ['http','network']){
    const calls=[],sources=[];
    const fetcher=async(url,options)=>{calls.push({url,options});if(calls.length===1){if(failure==='network')throw new TypeError('offline');return response(null,{status:503});}return response(bytes);};
    const result=await fetchModule(item(bytes),{fetcher,onFallback:name=>sources.push(name)});
    assert.deepEqual(new Uint8Array(result.bytes),bytes);assert.equal(result.size,bytes.length);
    assert.equal(calls[1].url,'https://api.modarchive.org/downloads.php?moduleid=42');
    assert.equal(calls[1].options.cache,'no-store');assert.equal(calls[1].options.credentials,'omit');
    assert.deepEqual(sources,['The Mod Archive']);
  }
});

test('a truncated primary response retries the alternate source',async()=>{
  const bytes=fixture();let calls=0;
  const result=await fetchModule(item(bytes),{fetcher:async()=>++calls===1?response(new Uint8Array(3)):response(bytes)});
  assert.equal(calls,2);assert.deepEqual(new Uint8Array(result.bytes),bytes);
  calls=0;const info=await fetchMODInfo(path,{size:bytes.length,modarchive:item(bytes).modarchive,
    fetcher:async()=>++calls===1?response(new Uint8Array(3)):response(bytes)});
  assert.equal(calls,2);assert.equal(info.header.signature,'M.K.');
});

test('a wrong-size or wrong-checksum mirror copy is rejected',async()=>{
  const bytes=fixture(),changed=fixture();changed[0]=42;
  for(const alternate of [changed,bytes.subarray(0,bytes.length-1)]){
    let calls=0;await assert.rejects(fetchModule(item(bytes),{fetcher:async()=>++calls===1?response(null,{status:503}):response(alternate)}),/does not match/);
    assert.equal(calls,2);
  }
});

test('unmatched or invalid catalogue metadata tries only the alternate Modland hostname',async()=>{
  const bytes=fixture();
  for(const ma of [null,{id:42,md5:'bad'},{id:-1,md5:digest(bytes)},{id:42,md5:digest(bytes).toUpperCase()}]){
    const calls=[];const result=await fetchModule({path,size:bytes.length,modarchive:ma},{fetcher:async(url)=>{calls.push(url);return calls.length===1?response(null,{status:404}):response(bytes);}});
    assert.deepEqual(new Uint8Array(result.bytes),bytes);assert.match(calls[1],/^https:\/\/ftp\.modland\.com\/pub\/modules\//);
    assert.match(calls[1],/A%20%23%26\/a%25%3F\.mod$/);
  }
  assert.equal(metadata(path,bytes.length,null,{id:42,size:bytes.length,md5:digest(bytes).toUpperCase()}).modarchive.md5,digest(bytes));
  assert.equal(metadata(path,bytes.length,null,{id:42,size:bytes.length+1,md5:digest(bytes)}).modarchive,undefined);
});

test('checksum-indexed modules can use the historical Internet Archive copy',async()=>{
  const bytes=fixture(),checksum=digest(bytes),calls=[];
  const candidate=withArchiveChecksum(metadata(path,bytes.length),checksum);
  const result=await fetchModule(candidate,{fetcher:async(url,options)=>{calls.push({url,options});return calls.length===1?response(null,{status:503}):response(bytes);}});
  assert.deepEqual(new Uint8Array(result.bytes),bytes);
  assert.match(calls[1].url,/^https:\/\/archive\.org\/download\//);
  assert.match(calls[1].url,/ftp\.modland\.com%2Fpub%2Fmodules%2FProtracker%2FA%20%23%26%2Fa%25%3F\.mod$/);
  assert.equal(calls[1].options.credentials,'omit');
  const changed=fixture();changed[0]=42;let count=0;
  await assert.rejects(fetchModule(candidate,{fetcher:async()=>++count===1?response(null,{status:503}):response(changed)}),/Internet Archive copy does not match/);
  assert.equal(count,2);
});

test('a conflicting Mod Archive record cannot override the current checksum',async()=>{
  const bytes=fixture(),checksum=digest(bytes),calls=[];
  const candidate=withArchiveChecksum(metadata(path,bytes.length,null,{id:42,size:bytes.length,md5:'a'.repeat(32)}),checksum);
  const info=await fetchMODInfo(path,{size:bytes.length,modarchive:candidate.modarchive,archiveChecksum:candidate.archiveChecksum,
    fetcher:async(url,options)=>{calls.push({url,options});return calls.length===1?response(null,{status:503}):response(bytes);}});
  assert.equal(info.header.signature,'M.K.');assert.equal(info.size,bytes.length);
  assert.match(calls[1].url,/^https:\/\/archive\.org\/download\//);assert.equal(calls[1].options.headers,undefined);
});

test('a stalled primary request times out before trying the fallback',async()=>{
  const bytes=fixture(),calls=[];let timedOut=false;
  const fetcher=(url,{signal})=>{calls.push(url);if(calls.length===1)return new Promise((_,reject)=>signal.addEventListener('abort',()=>{timedOut=true;reject(aborted());},{once:true}));return Promise.resolve(response(bytes));};
  const result=await fetchModule(item(bytes),{fetcher,timeoutMs:25});assert(timedOut);
  assert.equal(calls.length,2);assert.deepEqual(new Uint8Array(result.bytes),bytes);
});

test('a stalled body is aborted and fallback is attempted',async()=>{
  const bytes=fixture();let calls=0,interrupted=false;
  const fetcher=async(_url,{signal})=>{
    if(++calls===1){const stream=new ReadableStream({start(controller){controller.enqueue(bytes.subarray(0,20));signal.addEventListener('abort',()=>{interrupted=true;controller.error(aborted());},{once:true});}});return new Response(stream);}
    return response(bytes);
  };
  const result=await fetchModule(item(bytes),{fetcher,timeoutMs:25});assert(interrupted);assert.equal(calls,2);assert.deepEqual(new Uint8Array(result.bytes),bytes);
});

test('progressing downloads reset the inactivity timeout',async()=>{
  const bytes=fixture();let calls=0,index=0;
  const stream=new ReadableStream({async pull(controller){await new Promise(r=>setTimeout(r,20));if(index===5)return controller.close();const from=Math.floor(index*bytes.length/5),to=Math.floor(++index*bytes.length/5);controller.enqueue(bytes.subarray(from,to));}});
  const result=await fetchModule(item(bytes),{timeoutMs:100,fetcher:async()=>{calls++;return new Response(stream);}});
  assert.equal(calls,1);assert.deepEqual(new Uint8Array(result.bytes),bytes);
});

test('cancellation never starts a fallback',async()=>{
  const bytes=fixture(),controller=new AbortController();let calls=0;
  const fetcher=(_url,{signal})=>{calls++;return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(aborted()),{once:true}));};
  const pending=fetchModule(item(bytes),{fetcher,signal:controller.signal,timeoutMs:1000});controller.abort();
  await assert.rejects(pending,{name:'AbortError'});assert.equal(calls,1);
  await assert.rejects(fetchModule(item(bytes),{fetcher,signal:controller.signal}),{name:'AbortError'});assert.equal(calls,1);
});

test('Song info keeps range requests on Modland and verifies complete mirror files',async()=>{
  const bytes=fixture(),calls=[];let cancelled=false;
  const stream=new ReadableStream({start(controller){controller.enqueue(bytes);},cancel(){cancelled=true;}});
  const normal=await fetchMODInfo(path,{fetcher:async(_url,options)=>{calls.push(options);return new Response(stream,{status:200,headers:{'Content-Length':String(bytes.length)}});}});
  assert(cancelled);assert.equal(calls[0].headers.Range,`bytes=0-${MOD_HEADER_SIZE-1}`);assert.equal(normal.size,bytes.length);
  calls.length=0;const info=await fetchMODInfo(path,{size:bytes.length,modarchive:item(bytes).modarchive,fetcher:async(url,options)=>{calls.push({url,options});return calls.length===1?response(null,{status:503}):response(bytes);}});
  assert.equal(info.header.signature,'M.K.');assert.equal(info.size,bytes.length);assert.equal(calls[0].options.headers.Range,'bytes=0-1083');assert.equal(calls[1].options.headers,undefined);
});

test('both failures report the primary and alternate errors',async()=>{
  const bytes=fixture();let calls=0;
  await assert.rejects(fetchModule(item(bytes),{fetcher:async()=>response(null,{status:++calls===1?503:404})}),/Modland download failed \(HTTP 503\).*The Mod Archive.*404/);
  assert.equal(calls,2);
});

test('the alternate also has an inactivity timeout',async()=>{
  const bytes=fixture();let calls=0,mirrorAborted=false;
  const fetcher=(_url,{signal})=>{
    if(++calls===1)return Promise.resolve(response(null,{status:503}));
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>{mirrorAborted=true;reject(aborted());},{once:true}));
  };
  await assert.rejects(fetchModule(item(bytes),{fetcher,timeoutMs:25}),/The Mod Archive.*timed out/);
  assert(mirrorAborted);assert.equal(calls,2);
});

test('caller cancellation during the alternate is not reported as an error',async()=>{
  const bytes=fixture(),controller=new AbortController();let calls=0,started;
  const waiting=new Promise(resolve=>started=resolve);
  const fetcher=(_url,{signal})=>{
    if(++calls===1)return Promise.resolve(response(null,{status:503}));
    started();return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(aborted()),{once:true}));
  };
  const pending=fetchModule(item(bytes),{fetcher,signal:controller.signal,timeoutMs:1000});
  await waiting;controller.abort();await assert.rejects(pending,{name:'AbortError'});assert.equal(calls,2);
});

test('a browser without response streams can still download full modules',async()=>{
  const bytes=fixture(),fake={ok:true,status:200,headers:new Headers(),body:null,arrayBuffer:async()=>bytes.buffer};
  const result=await fetchModule(item(bytes),{fetcher:async()=>fake});assert.deepEqual(new Uint8Array(result.bytes),bytes);
});

test('oversized playback is rejected without downloading a second copy',async()=>{
  let calls=0;const big=new Uint8Array(1024*1024+1);
  await assert.rejects(fetchModule({path},{fetcher:async()=>{calls++;return response(big);}}),/exceeds the replay engine limit/);
  assert.equal(calls,1);
});

test('a fetch-side abort without caller cancellation still tries the alternate',async()=>{
  const bytes=fixture();let calls=0;
  const result=await fetchModule(item(bytes),{fetcher:async()=>{if(++calls===1)throw aborted();return response(bytes);}});
  assert.equal(calls,2);assert.deepEqual(new Uint8Array(result.bytes),bytes);
});
