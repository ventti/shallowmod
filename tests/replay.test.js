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

async function renderFilter(model, ledEffect) {
  const b=sampleModule();effect(b,0,14,ledEffect); // E00 = LED on, E01 = LED off
  const ex=(await WebAssembly.instantiate(wasm,{})).instance.exports;
  ex._initialize?.();ex.ust_init(48000);const ptr=ex.ust_scratch();
  new Uint8Array(ex.memory.buffer,ptr,program.length).set(program);assert.equal(ex.ust_load_program(ptr,program.length),0);
  new Uint8Array(ex.memory.buffer,ptr,b.length).set(b);assert.equal(ex.ust_load_module(ptr,b.length),0);
  ex.ust_set_filter(model);ex.ust_play();
  const result=new Float32Array(8192);
  for(let i=0;i<result.length;i+=4096){ex.ust_render(4096);result.set(new Float32Array(ex.memory.buffer,ex.ust_out_l(),4096),i);}
  return result.subarray(2048); // after the first tracker tick applied E0x
}
const difference=(a,b)=>a.reduce((sum,x,i)=>sum+Math.abs(x-b[i]),0)/a.length;
test('A1200 omits A500 fixed filter but retains tune-controlled LED filtering',async()=>{
  const none=await renderFilter(0,1),a500=await renderFilter(1,1),a1200=await renderFilter(2,1),a1200Led=await renderFilter(2,0);
  assert(difference(none,a500)>0.0001,'A500 fixed filter must change output');
  assert(difference(none,a1200)<1e-7,'A1200 LED-off output must not use the A500 fixed filter');
  assert(difference(a1200,a1200Led)>0.0001,'A1200 must honor E00 LED filtering');
});
