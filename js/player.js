import { archiveURL } from './mod.js';
import { parseMODHeader } from './module-info.js';
import { DEFAULT_MODEL, DEFAULT_MIX, validModel, validMix, stereoGains } from './sound-settings.js';
const CACHE_SECONDS = 32;
export class Player extends EventTarget {
  constructor() {
    super();
    this.queue = []; this.index = -1; this.current = null;
    this.state = 'idle'; this.position = 0; this.duration = 0;
    this.repeat = localStorage.getItem('shallowmod.repeat') || 'off';
    this.shuffle = localStorage.getItem('shallowmod.shuffle') === 'true';
    this.cache = new Map(); this.peaks = new Map(); this.pending = new Map();
    this.seq = 0; this.generation = 0; this.sources = new Set();
    this.model = DEFAULT_MODEL; this.stereoMix = DEFAULT_MIX; this.workerReady = false;
    setInterval(() => this.tick(), 120);
  }
  emit(name, detail = {}) { this.dispatchEvent(new CustomEvent(name, {detail})); }
  setState(state, message = '') { this.state = state; this.message = message; this.emit('state', {state, message}); }
  get audio() {
    if (!this.context) {
      const ac = this.context = new AudioContext();
      const split = ac.createChannelSplitter(2), merge = ac.createChannelMerger(2);
      this.mixInput = split; this.mixOutput = merge;
      this.mixDirect = [ac.createGain(), ac.createGain()];
      this.mixCross = [ac.createGain(), ac.createGain()];
      for (let ch=0; ch<2; ch++) {
        split.connect(this.mixDirect[ch], ch); this.mixDirect[ch].connect(merge, 0, ch);
        split.connect(this.mixCross[ch], ch); this.mixCross[ch].connect(merge, 0, 1-ch);
      }
      merge.connect(ac.destination);
      this.applyMix(true);
    }
    return this.context;
  }
  applyMix(immediate=false) {
    if (!this.context) return;
    const {direct,cross}=stereoGains(this.stereoMix), now=this.context.currentTime;
    for (const [nodes,value] of [[this.mixDirect,direct],[this.mixCross,cross]]) for (const node of nodes) {
      node.gain.cancelScheduledValues(now);
      if (immediate) node.gain.setValueAtTime(value,now);
      else node.gain.setTargetAtTime(value,now,0.01);
    }
  }
  setStereoMix(mix) {
    if (!validMix(mix) || mix===this.stereoMix) return;
    this.stereoMix=mix; this.applyMix();
  }
  setModel(model) {
    if (!validModel(model) || model===this.model) return;
    this.model=model;
    if (!this.workerReady) return; // The pending init reads the latest choice when ready.
    if (this.state==='playing') this.tick();
    if (!this.workerReady) return; // Tick may have advanced to another track.
    const playing=this.state==='playing';
    this.stopSources();
    for (const pending of this.pending.values()) pending.reject(new Error('Sound model changed'));
    this.pending.clear(); this.cache.clear(); this.peaks.clear(); this.emit('peaks');
    this.worker.postMessage({type:'model',model});
    if (playing) this.start();
  }
  setQueue(items, index = 0, autoplay = true) {
    this.queue = [...items]; this.index = index;
    this.emit('queue'); this.load(autoplay);
  }
  async load(autoplay = true) {
    const item = this.queue[this.index]; if (!item) return;
    const gen = ++this.generation;
    this.abort?.abort(); this.worker?.terminate(); this.worker=null; this.workerReady=false; this.stopSources();
    for (const p of this.pending.values()) p.reject(new Error('Track changed'));
    this.pending.clear(); this.cache.clear(); this.peaks.clear();
    this.current = item; this.moduleInfo = null; this.position = 0; this.duration = 0; this.wantPlay = autoplay;
    this.emit('track', {item}); this.emit('peaks'); this.emit('queue');
    this.setState('loading', 'Downloading from Modland…');
    const ac = this.audio;
    if (autoplay) ac.resume().catch(() => {});
    this.abort = new AbortController();
    try {
      const response = await fetch(archiveURL(item.path), {signal:this.abort.signal, cache:'no-store'});
      if (!response.ok) throw new Error(`Modland download failed (HTTP ${response.status}).`);
      const data = await response.arrayBuffer();
      if (gen !== this.generation) return;
      try {
        this.moduleInfo = {path:item.path, header:parseMODHeader(new Uint8Array(data)), size:data.byteLength};
        this.emit('info',this.moduleInfo);
      } catch { /* Playback reports unsupported files through the worker. */ }
      this.setState('loading', 'Preparing module…');
      const worker = this.worker = new Worker(new URL('./render-worker.js', import.meta.url), {type:'module'});
      const initModel=this.model;
      worker.onmessage = ({data: message}) => {
        if (gen !== this.generation) return;
        if (message.type === 'ready') {
          this.workerReady=true;
          if (this.model!==initModel) worker.postMessage({type:'model',model:this.model});
          this.duration = message.timeline.duration; this.totalFrames = message.timeline.frames;
          this.emit('time');
          if (this.wantPlay) this.start(); else this.setState('paused');
        } else if (message.type === 'audio') {
          const pending = this.pending.get(message.id); if (!pending) return;
          this.pending.delete(message.id);
          const chunk = {left:message.left, right:message.right};
          this.cache.set(message.start, chunk);
          while (this.cache.size > CACHE_SECONDS) this.cache.delete(this.cache.keys().next().value);
          this.addPeaks(message.start, chunk);
          pending.resolve(chunk);
        } else if (message.type === 'error') {
          const pending = this.pending.get(message.id);
          if (pending) { this.pending.delete(message.id); pending.reject(new Error(message.message)); }
          else if (message.id === undefined) this.setState('error', message.message);
        }
      };
      worker.onerror = () => { if (gen === this.generation) this.setState('error', 'Replay worker failed to start.'); };
      worker.postMessage({type:'init', rate:ac.sampleRate, model:initModel, module:data}, [data]);
    } catch (error) { if (gen === this.generation && error.name !== 'AbortError') this.setState('error', error.message || 'Modland download failed.'); }
  }
  addPeaks(start, chunk) {
    const rate = this.audio.sampleRate, bucket = Math.floor(rate / 10);
    for (let i=0; i<chunk.left.length; i += bucket) {
      let peak = 0;
      for (let j=i; j<Math.min(i+bucket,chunk.left.length); j++) peak = Math.max(peak, Math.abs(chunk.left[j]), Math.abs(chunk.right[j]));
      this.peaks.set(Math.floor((start+i)*10/rate), peak);
    }
    this.emit('peaks');
  }
  chunk(start) {
    if (this.cache.has(start)) { const chunk = this.cache.get(start); this.cache.delete(start); this.cache.set(start, chunk); return Promise.resolve(chunk); }
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {resolve, reject});
      this.worker.postMessage({type:'render', id, start, frames:this.audio.sampleRate});
    });
  }
  stopSources() {
    this.scheduleId = (this.scheduleId || 0) + 1;
    for (const s of this.sources) { try { s.stop(); } catch {} }
    this.sources.clear();
  }
  async start() {
    if (!this.worker || !this.duration) return;
    await this.audio.resume();
    this.stopSources();
    const id = this.scheduleId;
    this.anchorPosition = this.position;
    this.anchorTime = this.audio.currentTime + 0.05;
    this.nextFrame = Math.floor(this.position * this.audio.sampleRate);
    this.nextTime = this.anchorTime;
    this.setState('playing');
    this.schedule(id);
  }
  async schedule(id) {
    if (id !== this.scheduleId || this.state !== 'playing' || this.scheduling) return;
    this.scheduling = true;
    try {
      const rate = this.audio.sampleRate;
      while (id === this.scheduleId && this.state === 'playing' && this.nextFrame < this.totalFrames && this.nextTime < this.audio.currentTime + 2) {
        const start = Math.floor(this.nextFrame / rate) * rate;
        const chunk = await this.chunk(start);
        if (id !== this.scheduleId || this.state !== 'playing') break;
        // If rendering is slower than playback, pause the playback clock while buffering.
        if (this.nextTime < this.audio.currentTime + 0.01) {
          const gap = this.audio.currentTime + 0.05 - this.nextTime;
          this.nextTime += gap; this.anchorTime += gap;
        }
        const offset = this.nextFrame - start, count = chunk.left.length - offset;
        if (count <= 0) break;
        const buffer = this.audio.createBuffer(2, count, rate);
        buffer.copyToChannel(chunk.left.subarray(offset), 0); buffer.copyToChannel(chunk.right.subarray(offset), 1);
        const source = this.audio.createBufferSource(); source.buffer = buffer; source.connect(this.mixInput);
        source.onended = () => this.sources.delete(source);
        this.sources.add(source); source.start(this.nextTime);
        this.nextTime += count / rate; this.nextFrame += count;
      }
    } catch (error) { if (id === this.scheduleId) this.setState('error', error.message); }
    finally { this.scheduling = false; }
    // A seek may have invalidated this request while it was in flight.
    if (id !== this.scheduleId && this.state === 'playing') this.schedule(this.scheduleId);
  }
  tick() {
    if (this.state === 'playing') {
      this.position = Math.min(this.duration, this.anchorPosition + Math.max(0, this.audio.currentTime - this.anchorTime));
      if (this.position >= this.duration) { this.position = this.duration; this.stopSources(); this.ended(); }
      else this.schedule(this.scheduleId);
    }
    this.emit('time');
  }
  toggle() {
    if (!this.current) return;
    if (this.state === 'error') return this.load(true);
    if (this.state === 'loading') { this.wantPlay = !this.wantPlay; return; }
    if (this.state === 'playing') { this.tick(); this.stopSources(); this.setState('paused'); }
    else { if (this.position >= this.duration) this.position = 0; this.wantPlay = true; this.start(); }
  }
  seek(seconds) {
    if (!this.duration) return;
    const playing = this.state === 'playing';
    this.stopSources(); this.position = Math.max(0, Math.min(this.duration, seconds));
    this.emit('time'); if (playing) this.start();
  }
  next(force = true) {
    if (!this.queue.length) return;
    if (this.shuffle && this.queue.length > 1) this.index = (this.index + 1 + Math.floor(Math.random() * (this.queue.length - 1))) % this.queue.length;
    else if (this.index + 1 < this.queue.length) this.index++;
    else if (this.repeat === 'all' || force) this.index = 0;
    else { this.setState('paused'); return; }
    this.load(true);
  }
  previous() { if (this.position > 3) this.seek(0); else if (this.queue.length) { this.index = (this.index + this.queue.length - 1) % this.queue.length; this.load(true); } }
  ended() { if (this.repeat === 'one') { this.position = 0; this.start(); } else this.next(false); }
  setRepeat() { const modes = ['off','all','one']; this.repeat = modes[(modes.indexOf(this.repeat)+1)%3]; localStorage.setItem('shallowmod.repeat',this.repeat); this.emit('queue'); }
  setShuffle() { this.shuffle = !this.shuffle; localStorage.setItem('shallowmod.shuffle',this.shuffle); this.emit('queue'); }
}
