// Offline reference renderer for comparisons, not used by the web app.
import {readFile, writeFile} from 'node:fs/promises';
import {validateMOD} from '../js/mod.js';
const [path, output, time='15'] = process.argv.slice(2);
if (!path || !output || !Number.isFinite(Number(time)) || Number(time)<=0 || Number(time)>600) {
  console.error('Usage: node tools/render_wasm.mjs input.mod output.wav [seconds, max 600]'); process.exit(2);
}
const song=new Uint8Array(await readFile(path)), program=await readFile(new URL('../assets/ptplay',import.meta.url)), wasm=await readFile(new URL('../assets/ust.wasm',import.meta.url));
validateMOD(song);
const ex=(await WebAssembly.instantiate(wasm,{})).instance.exports;ex._initialize?.();ex.ust_init(48000);
const ptr=ex.ust_scratch();function upload(bytes){new Uint8Array(ex.memory.buffer,ptr,bytes.length).set(bytes);return ptr;}
if(ex.ust_load_program(upload(program),program.length)||ex.ust_load_module(upload(song),song.length))throw new Error('Replay failed to load');
// Use unfiltered audio to compare like-for-like with UADE --filter=NONE.
ex.ust_set_filter(0);ex.ust_set_led(0);ex.ust_set_declick(0);ex.ust_play();
const frames=Math.floor(Number(time)*48000), wav=Buffer.alloc(44+frames*4);
wav.write('RIFF',0);wav.writeUInt32LE(36+frames*4,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(2,22);wav.writeUInt32LE(48000,24);wav.writeUInt32LE(192000,28);wav.writeUInt16LE(4,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(frames*4,40);
for(let done=0;done<frames;) { const count=Math.min(4096,frames-done);ex.ust_render(count);const left=new Float32Array(ex.memory.buffer,ex.ust_out_l(),count),right=new Float32Array(ex.memory.buffer,ex.ust_out_r(),count);for(let i=0;i<count;i++){wav.writeInt16LE(Math.max(-32768,Math.min(32767,Math.trunc(left[i]*32767))),44+(done+i)*4);wav.writeInt16LE(Math.max(-32768,Math.min(32767,Math.trunc(right[i]*32767))),46+(done+i)*4);}done+=count;}
await writeFile(output,wav);
