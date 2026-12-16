import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { songTimeline } from '../js/mod.js';
const wasm = await readFile(new URL('../assets/ust.wasm', import.meta.url));
const program = await readFile(new URL('../assets/ptplay', import.meta.url));
function sampleModule() {
  const b = new Uint8Array(1084 + 1024 + 64);
  b.set([77,46,75,46],1080); b[950]=1; b[43]=32; b[45]=64; b[49]=32;
  for (let i=0;i<64;i++) b[2108+i] = i<32 ? 100 : 156;
  b.set([1,0xac,0x10,0],1084); // sample 1, period 428
  return b;
}
function effect(b,row,fx,arg) { const p=1084+row*16+4; b[p+2]=fx;b[p+3]=arg; }
async function actualEnd(bytes) {
  const ex=(await WebAssembly.instantiate(wasm,{})).instance.exports;
  ex._initialize?.(); ex.ust_init(48000);
  const ptr=ex.ust_scratch();
  new Uint8Array(ex.memory.buffer,ptr,program.length).set(program);assert.equal(ex.ust_load_program(ptr,program.length),0);
  new Uint8Array(ex.memory.buffer,ptr,bytes.length).set(bytes);assert.equal(ex.ust_load_module(ptr,bytes.length),0);ex.ust_play();
  let active=false,nonzero=false, offAt=null;
  for (let frames=0;frames<48000*10;frames+=48) {
    ex.ust_render(48);
    const l=new Float32Array(ex.memory.buffer,ex.ust_out_l(),48);
    if (l.some(v=>v!==0)) nonzero=true;
    if (ex.ust_chan_dma(0)) { active=true; offAt=null; }
    else if (active) { if (offAt===null) offAt=(frames+48)/48000; if ((frames+48)/48000-offAt > .03) return {time:offAt,nonzero}; }
  }
  throw new Error('WASM did not stop');
}
test('WASM produces PCM and stops at F00 after tempo changes', async()=>{
  const b=sampleModule();effect(b,1,15,3);effect(b,2,15,150);effect(b,3,15,0);
  const actual=await actualEnd(b), timeline=songTimeline(b);
  assert.equal(timeline.reason,'F00');assert(actual.nonzero);assert(Math.abs(actual.time-timeline.duration)<0.02,`${actual.time} vs ${timeline.duration}`);
});
test('WASM completes finite E6 loops before F00', async()=>{
  const b=sampleModule();effect(b,0,14,0x60);effect(b,1,14,0x62);effect(b,2,15,0);
  const actual=await actualEnd(b), timeline=songTimeline(b);
  assert.equal(timeline.rows,6);assert.equal(timeline.reason,'F00');assert(Math.abs(actual.time-timeline.duration)<0.02,`${actual.time} vs ${timeline.duration}`);
});
