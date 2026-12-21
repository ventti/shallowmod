import { songTimeline } from './mod.js';
import { waveformLevels } from './waveform-levels.js';
let ex, moduleBytes, program, rate, cursor = 0, timeline, model = 'A500';
function upload(bytes) {
  if (bytes.length > ex.ust_scratch_size()) throw new Error('File exceeds replay engine memory.');
  const ptr = ex.ust_scratch();
  new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
  return ptr;
}
function reset() {
  ex.ust_init(rate);
  let code = ex.ust_load_program(upload(program), program.length);
  if (code) throw new Error(`Could not load ProTracker replay (${code}).`);
  code = ex.ust_load_module(upload(moduleBytes), moduleBytes.length);
  if (code) throw new Error(`Unsupported module (${code}).`);
  ex.ust_set_filter(model === 'A1200' ? 2 : 1); // Both models retain the tune-controlled LED filter.
  ex.ust_set_declick(0);
  ex.ust_play();
  cursor = 0;
}
function render(frames, left, right, offset = 0) {
  while (frames > 0) {
    const n = Math.min(frames, 4096);
    ex.ust_render(n);
    if (left) {
      left.set(new Float32Array(ex.memory.buffer, ex.ust_out_l(), n), offset);
      right.set(new Float32Array(ex.memory.buffer, ex.ust_out_r(), n), offset);
      offset += n;
    }
    cursor += n;
    frames -= n;
  }
}
self.onmessage = async ({data: msg}) => {
  try {
    if (msg.type === 'init') {
      rate = msg.rate; model = msg.model === 'A1200' ? 'A1200' : 'A500'; moduleBytes = new Uint8Array(msg.module);
      timeline = songTimeline(moduleBytes, rate);
      if (timeline.reason === 'limit') throw new Error('Unsupported module: song exceeds the replay time or control-flow limit.');
      const [wasm, play] = await Promise.all([
        fetch('../assets/ust.wasm').then(r => { if (!r.ok) throw new Error('Replay engine unavailable'); return r.arrayBuffer(); }),
        fetch('../assets/ptplay').then(r => { if (!r.ok) throw new Error('Replay routine unavailable'); return r.arrayBuffer(); })
      ]);
      program = new Uint8Array(play);
      ex = (await WebAssembly.instantiate(wasm, {})).instance.exports;
      ex._initialize?.();
      reset();
      self.postMessage({type:'ready', timeline});
    } else if (msg.type === 'model') {
      model = msg.model === 'A1200' ? 'A1200' : 'A500';
      reset();
    } else if (msg.type === 'render') {
      // Natural repeats continue in the same emulator, preserving all replay and Paula state.
      const end = msg.continuous && timeline.reason === 'repeat' ? Infinity : timeline.frames;
      const start = Math.max(0, Math.min(end, msg.start));
      if (start < cursor) reset();
      if (start > cursor) render(start - cursor);
      const count = Math.max(0, Math.min(msg.frames, end - cursor));
      const left = new Float32Array(count), right = new Float32Array(count);
      render(count, left, right);
      self.postMessage({type:'audio', id:msg.id, start, left, right}, [left.buffer, right.buffer]);
    } else if (msg.type === 'overview') {
      // A separate worker renders the overview without keeping or transferring PCM.
      const start = Math.max(0, Math.min(timeline.frames, msg.start));
      if (start < cursor) reset();
      if (start > cursor) render(start - cursor);
      const count = Math.max(0, Math.min(msg.frames, timeline.frames - cursor));
      const left = new Float32Array(count), right = new Float32Array(count);
      render(count, left, right);
      const {first,levels} = waveformLevels(start, {left,right}, rate, timeline.frames);
      self.postMessage({type:'overview', start, frames:count, first, levels}, [levels.buffer]);
    }
  } catch (err) { self.postMessage({type:'error', message:err.message || String(err), id:msg.id}); }
};
