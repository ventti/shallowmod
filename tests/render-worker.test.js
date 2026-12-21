import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { waveformLevels } from '../js/waveform-levels.js';

const wasm = await readFile(new URL('../assets/ust.wasm', import.meta.url));
const program = await readFile(new URL('../assets/ptplay', import.meta.url));
const rate = 44100;
function fixture(stop = false) {
  const b = new Uint8Array(1084 + 1024 + 62);
  b.set([77,46,75,46],1080); b[950]=1; b[43]=31; b[45]=64; b[49]=31;
  for (let i=0;i<62;i++) b[2108+i] = i<31 ? 100 : 156;
  b.set([1,0xac,0x10,0],1084); // Only the intro triggers this sample.
  const row2=1084+2*16;
  if (stop) b.set([0,0,15,0],row2);
  else { b.set([0,0,11,0],row2); b.set([0,0,13,1],row2+4); } // B00+D01: loop to row 1
  return b;
}
async function reference(bytes, frames) {
  const ex=(await WebAssembly.instantiate(wasm,{})).instance.exports;
  ex._initialize?.(); ex.ust_init(rate); const ptr=ex.ust_scratch();
  new Uint8Array(ex.memory.buffer,ptr,program.length).set(program); assert.equal(ex.ust_load_program(ptr,program.length),0);
  new Uint8Array(ex.memory.buffer,ptr,bytes.length).set(bytes); assert.equal(ex.ust_load_module(ptr,bytes.length),0);
  ex.ust_set_filter(1); ex.ust_set_declick(0); ex.ust_play();
  const left=new Float32Array(frames),right=new Float32Array(frames);
  for (let i=0;i<frames;i+=4096) { const n=Math.min(4096,frames-i); ex.ust_render(n); left.set(new Float32Array(ex.memory.buffer,ex.ust_out_l(),n),i); right.set(new Float32Array(ex.memory.buffer,ex.ust_out_r(),n),i); }
  return {left,right};
}

test('worker renders natural repeats as one uninterrupted emulator stream', async()=>{
  const bytes=fixture(), messages=[];
  globalThis.self={postMessage:message=>messages.push(message)};
  globalThis.fetch=async path=>({ok:true,arrayBuffer:async()=>path.endsWith('ust.wasm') ? wasm : program});
  await import('../js/render-worker.js');
  const send=async data=>{await self.onmessage({data}); const message=messages.shift(); assert.notEqual(message.type,'error',message.message); return message;};
  const ready=await send({type:'init',rate,model:'A500',module:bytes});
  assert.equal(ready.timeline.reason,'repeat'); assert.ok(ready.timeline.loopStart>0);
  const expected=await reference(bytes,rate*3);
  const output=new Float32Array(rate*3);
  for(let start=0;start<rate*3;start+=rate) {
    const chunk=await send({type:'render',id:start,start,frames:rate,continuous:true});
    assert.equal(chunk.left.length,rate); output.set(chunk.left,start);
    assert.deepEqual(chunk.left,expected.left.subarray(start,start+rate));
    assert.deepEqual(chunk.right,expected.right.subarray(start,start+rate));
  }
  assert(output.subarray(ready.timeline.frames,rate*3).some(x=>Math.abs(x)>0.001),'audio continues after the estimated end');
  const loopFrames=Math.round((ready.timeline.duration-ready.timeline.loopStart)*rate);
  const from=Math.ceil(ready.timeline.loopStart*rate)+500;
  assert(output.subarray(from,from+2000).some((x,i)=>Math.abs(x-output[from+loopFrames+i])>0.001),'repeated PCM must not be a copied or restarted loop');
  // Backward requests reset and reconstruct the same deterministic stream.
  const rewind=await send({type:'render',id:4,start:rate,frames:rate,continuous:true});
  assert.deepEqual(rewind.left,expected.left.subarray(rate,rate*2));
  const bounded=await send({type:'render',id:5,start:0,frames:rate,continuous:false});
  assert.equal(bounded.left.length,ready.timeline.frames);
  const stopped=await send({type:'init',rate,model:'A500',module:fixture(true)});
  assert.equal(stopped.timeline.reason,'F00');
  const f00=await send({type:'render',id:6,start:0,frames:rate,continuous:true});
  assert.equal(f00.left.length,stopped.timeline.frames,'F00 must remain bounded even with repeat requested');
  // The independent overview uses the same PCM and stops at the detected end.
  const reloaded=await send({type:'init',rate,model:'A500',module:bytes});
  const overview=await send({type:'overview',start:0,frames:rate*2});
  assert.equal(overview.frames,reloaded.timeline.frames);
  assert.equal(overview.first,0);
  assert.deepEqual(overview.levels,waveformLevels(0,expected,rate,reloaded.timeline.frames).levels);
  assert.equal(overview.left,undefined,'overview messages must not transfer PCM');
  assert.equal(overview.right,undefined);
  const empty=await send({type:'overview',start:reloaded.timeline.frames,frames:rate});
  assert.equal(empty.frames,0);assert.equal(empty.levels.length,0);
  // Multiple overview chunks line up with the same uninterrupted PCM stream.
  const long=fixture();long.fill(0,1084+32,1084+40);
  const longReady=await send({type:'init',rate,model:'A500',module:long});
  assert(longReady.timeline.duration>4);
  const fourSeconds=await reference(long,rate*4);
  const allLevels=waveformLevels(0,fourSeconds,rate,longReady.timeline.frames).levels;
  const a=await send({type:'overview',start:0,frames:rate*2});
  const b=await send({type:'overview',start:rate*2,frames:rate*2});
  assert.equal(a.first,0);assert.equal(b.first,20);
  assert.deepEqual([...a.levels,...b.levels],[...allLevels]);
});
