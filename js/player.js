import { archiveURL } from './mod.js';
import { parseMODHeader } from './module-info.js';
import { DEFAULT_MODEL, DEFAULT_MIX, validModel, validMix, stereoGains } from './sound-settings.js';
import { createSessionAudio } from './session-audio.js';
import { waveformLevels } from './waveform-levels.js';
const CACHE_SECONDS = 32;
export class Player extends EventTarget {
  constructor() {
    super();
    this.queue = []; this.index = -1; this.current = null;
    this.state = 'idle'; this.wantPlay = false; this.position = 0; this.streamPosition = 0; this.streamEnd = 0; this.duration = 0;
    this.repeat = localStorage.getItem('shallowmod.repeat') || 'off';
    this.shuffle = localStorage.getItem('shallowmod.shuffle') === 'true';
    this.cache = new Map(); this.peaks = new Map(); this.pending = new Map();
    this.seq = 0; this.generation = 0; this.startRequest = 0; this.sources = new Set();
    this.model = DEFAULT_MODEL; this.stereoMix = DEFAULT_MIX; this.workerReady = false;
    setInterval(() => this.tick(), 120);
  }
  emit(name, detail = {}) { this.dispatchEvent(new CustomEvent(name, {detail})); }
  setState(state, message = '') {
    this.state = state; this.message = message;
    if (state === 'error') { this.stopSources(); this.stopWave(); }
    if (state === 'idle' || state === 'paused' || state === 'error') {
      this.wantPlay = false;
      this.pauseOutput();
    }
    this.emit('state', {state, message});
  }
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
      if (navigator.audioSession) {
        try { navigator.audioSession.type = 'playback'; } catch { /* Optional browser feature. */ }
      }
      if (navigator.mediaSession && typeof Audio === 'function') {
        // On Safari the element carries the MOD stream. Elsewhere the element
        // is silent and the graph still drives the speakers directly.
        try {
          const destination = navigator.audioSession ? ac.createMediaStreamDestination() : null;
          this.sessionAudio = createSessionAudio(this, destination?.stream);
          this.sessionDestination = destination;
        } catch { /* Keep ordinary Web Audio available. */ }
      }
      merge.connect(this.sessionDestination ?? ac.destination);
      this.applyMix(true);
    }
    return this.context;
  }
  startOutput() {
    const context = this.audio;
    const output = this.sessionAudio;
    if (output?.paused && !this.outputStart) {
      const starting = output.play();
      this.outputStart = starting;
      starting.catch(error => {
        // Loading retries when the renderer is ready. A canceled start belongs
        // to an earlier Play and must not interrupt a later one.
        if (error.name !== 'AbortError' && this.outputStart === starting &&
            this.workerReady && this.wantPlay && this.sessionDestination) {
          this.setState('error', 'Audio output could not start. Tap Play to retry.');
        }
      }).finally(() => {
        if (this.outputStart === starting) this.outputStart = null;
      });
    }
    // The stream element can wait for PCM before resolving play(). Resume the
    // context so the scheduler can feed it while that promise is still pending.
    return context.resume();
  }
  pauseOutput() {
    this.outputStart = null;
    this.sessionAudio?.pause();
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
    this.startWave();
    if (playing) this.start();
  }
  setQueue(items, index = 0, autoplay = true) {
    this.queue = [...items]; this.index = index;
    this.emit('queue'); this.load(autoplay);
  }
  async load(autoplay = true) {
    const item = this.queue[this.index]; if (!item) return;
    const gen = ++this.generation;
    this.abort?.abort(); this.worker?.terminate(); this.worker=null; this.workerReady=false; this.stopWave(); this.moduleBytes=null; this.stopSources();
    for (const p of this.pending.values()) p.reject(new Error('Track changed'));
    this.pending.clear(); this.cache.clear(); this.peaks.clear();
    this.current = item; this.moduleInfo = null; this.position = 0; this.streamPosition = 0; this.streamEnd = 0; this.duration = 0; this.timeline = null; this.wantPlay = autoplay;
    this.emit('track', {item}); this.emit('peaks'); this.emit('queue');
    this.setState('loading', 'Downloading from Modland…');
    const ac = this.audio;
    // Unlock the media element and context before awaiting a download.
    if (autoplay) this.startOutput().catch(() => {});
    else this.pauseOutput();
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
          this.timeline = message.timeline; this.duration = this.streamEnd = this.timeline.duration; this.totalFrames = this.timeline.frames;
          this.emit('time');
          if (this.wantPlay) this.start(); else this.setState('paused');
          this.startWave();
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
      // Retain the downloaded bytes for the independent overview worker and model changes.
      this.moduleBytes=data;
      const copy=data.slice(0);
      worker.postMessage({type:'init', rate:ac.sampleRate, model:initModel, module:copy}, [copy]);
    } catch (error) { if (gen === this.generation && error.name !== 'AbortError') this.setState('error', error.message || 'Modland download failed.'); }
  }
  addPeaks(start, chunk) {
    const {first,levels} = waveformLevels(start, chunk, this.audio.sampleRate, this.totalFrames);
    this.mergePeaks(first, levels);
  }
  mergePeaks(first, levels) {
    if (!levels.length) return;
    for (let i=0; i<levels.length; i++) this.peaks.set(first+i, levels[i]);
    this.emit('peaks');
  }
  stopWave() {
    this.waveWorker?.terminate();
    this.waveWorker = null;
  }
  startWave() {
    this.stopWave();
    if (!this.workerReady || !this.moduleBytes) return;
    // Keep overview rendering independent of playback and its bounded PCM cache.
    // Only small RMS arrays cross back; a failed overview falls back to live peaks.
    let worker;
    try {
      worker = this.waveWorker = new Worker(new URL('./render-worker.js', import.meta.url), {type:'module'});
      const request = start => {
        try { worker.postMessage({type:'overview',start,frames:this.audio.sampleRate*2}); }
        catch { if (this.waveWorker===worker) this.stopWave(); }
      };
      worker.onmessage = ({data:message}) => {
        if (this.waveWorker!==worker) return; // Track or sound model changed.
        if (message.type==='ready') request(0);
        else if (message.type==='overview') {
          this.mergePeaks(message.first, message.levels);
          if (this.waveWorker!==worker) return;
          const next=message.start+message.frames;
          if (message.frames && next<this.totalFrames) request(next);
          else this.stopWave();
        } else if (message.type==='error') this.stopWave();
      };
      worker.onerror = event => { event.preventDefault?.(); if (this.waveWorker===worker) this.stopWave(); };
      const copy=this.moduleBytes.slice(0);
      worker.postMessage({type:'init',rate:this.audio.sampleRate,model:this.model,module:copy}, [copy]);
    } catch { if (this.waveWorker===worker) this.stopWave(); }
  }
  continuous() {
    // Repeating a one-item queue must not re-download or restart its natural loop.
    return (this.repeat === 'one' || (this.repeat === 'all' && this.queue.length === 1)) && this.timeline?.reason === 'repeat';
  }
  endFrame() { return Math.ceil(this.streamEnd * this.audio.sampleRate); }
  displayPosition(position) {
    if (this.timeline?.reason !== 'repeat' || position < this.duration) return Math.min(position, this.duration);
    const loopStart = this.timeline.loopStart, loopLength = this.duration - loopStart;
    return loopStart + (position - this.duration) % loopLength;
  }
  chunk(start) {
    // A repeat disabled mid-loop still needs the real stream up to its next end.
    const continuous = this.continuous() || this.streamEnd > this.duration, cached = this.cache.get(start);
    const needed = this.continuous() ? this.audio.sampleRate : Math.min(this.audio.sampleRate, Math.max(0, this.endFrame() - start));
    if (cached && cached.left.length >= needed) { this.cache.delete(start); this.cache.set(start, cached); return Promise.resolve(cached); }
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {resolve, reject});
      this.worker.postMessage({type:'render', id, start, frames:this.audio.sampleRate, continuous});
    });
  }
  stopSources() {
    this.startRequest++;
    this.scheduleId = (this.scheduleId || 0) + 1;
    for (const s of this.sources) { try { s.stop(); } catch {} }
    this.sources.clear();
  }
  async start() {
    if (!this.worker || !this.duration) return;
    const request = ++this.startRequest, generation = this.generation;
    try { await this.startOutput(); }
    catch {
      if (request === this.startRequest && generation === this.generation) {
        this.setState('error', 'Audio output could not start. Tap Play to retry.');
      }
      return;
    }
    if (request !== this.startRequest || generation !== this.generation || !this.worker || !this.wantPlay) return;
    this.stopSources();
    const id = this.scheduleId;
    this.anchorPosition = this.streamPosition;
    this.anchorTime = this.audio.currentTime + 0.05;
    this.nextFrame = Math.floor(this.streamPosition * this.audio.sampleRate);
    this.nextTime = this.anchorTime;
    this.setState('playing');
    this.schedule(id);
  }
  async schedule(id) {
    if (id !== this.scheduleId || this.state !== 'playing' || this.scheduling) return;
    this.scheduling = true;
    try {
      const rate = this.audio.sampleRate;
      while (id === this.scheduleId && this.state === 'playing' && (this.continuous() || this.nextFrame < this.endFrame()) && this.nextTime < this.audio.currentTime + 2) {
        const start = Math.floor(this.nextFrame / rate) * rate;
        const chunk = await this.chunk(start);
        if (id !== this.scheduleId || this.state !== 'playing') break;
        // If rendering is slower than playback, pause the playback clock while buffering.
        if (this.nextTime < this.audio.currentTime + 0.01) {
          const gap = this.audio.currentTime + 0.05 - this.nextTime;
          this.nextTime += gap; this.anchorTime += gap;
        }
        const offset = this.nextFrame - start, count = Math.min(chunk.left.length - offset, this.continuous() ? Infinity : this.endFrame() - this.nextFrame);
        if (count <= 0) break;
        const buffer = this.audio.createBuffer(2, count, rate);
        buffer.copyToChannel(chunk.left.subarray(offset, offset+count), 0); buffer.copyToChannel(chunk.right.subarray(offset, offset+count), 1);
        const source = this.audio.createBufferSource(); source.buffer = buffer; source.connect(this.mixInput);
        source.onended = () => {
          this.sources.delete(source);
          // Keep the queue fed when a background page's timers are throttled.
          if (id === this.scheduleId && this.state === 'playing') this.tick();
        };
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
      this.streamPosition = this.anchorPosition + Math.max(0, this.audio.currentTime - this.anchorTime);
      if (!this.continuous() && this.streamPosition >= this.streamEnd) {
        this.streamPosition = this.streamEnd; this.position = this.duration;
        this.stopSources(); this.ended();
      } else {
        this.position = this.displayPosition(this.streamPosition);
        this.schedule(this.scheduleId);
      }
    }
    this.emit('time');
  }
  play() {
    if (!this.current) return;
    if (this.wantPlay) {
      if (this.state === 'playing' &&
          (this.audio.state !== 'running' || (this.sessionDestination && this.sessionAudio.paused))) return this.start();
      return;
    }
    if (this.state === 'error') return this.load(true);
    this.wantPlay = true;
    if (!this.workerReady) {
      this.startOutput().catch(() => {});
      this.setState('loading', this.message);
      return;
    }
    if (this.position >= this.duration) {
      this.position = this.streamPosition = 0; this.streamEnd = this.duration;
    }
    return this.start();
  }
  pause() {
    if (!this.current || !this.wantPlay) return;
    if (this.state === 'playing') {
      this.streamPosition = this.anchorPosition + Math.max(0, this.audio.currentTime - this.anchorTime);
      this.position = this.displayPosition(this.streamPosition);
    }
    this.wantPlay = false;
    this.stopSources();
    if (this.workerReady) this.setState('paused');
    else {
      this.pauseOutput();
      this.setState('loading', this.message);
    }
  }
  toggle() { return this.wantPlay ? this.pause() : this.play(); }
  seek(seconds) {
    if (!this.duration || !Number.isFinite(seconds)) return;
    const playing = this.state === 'playing' || (this.state === 'loading' && this.wantPlay);
    this.stopSources(); this.position = this.streamPosition = Math.max(0, Math.min(this.duration, seconds)); this.streamEnd = this.duration;
    // A seek from a paused track also cancels a resume waiting for the device.
    if (this.state === 'paused' && this.wantPlay) this.setState('paused');
    this.emit('time', {immediate:true}); if (playing) this.start();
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
  ended() {
    if (this.repeat === 'one' || (this.repeat === 'all' && this.queue.length === 1)) {
      // An explicit tracker stop restarts from the loaded module, not the network.
      this.position = this.streamPosition = 0; this.streamEnd = this.duration; this.start();
    } else this.next(false);
  }
  setRepeat() {
    const wasContinuous = this.continuous(), playing = this.state === 'playing';
    if (playing) {
      // Capture the clock without ending the track under the old repeat mode.
      this.streamPosition = this.anchorPosition + Math.max(0, this.audio.currentTime - this.anchorTime);
      this.position = this.displayPosition(this.streamPosition);
    }
    const modes = ['off','all','one']; this.repeat = modes[(modes.indexOf(this.repeat)+1)%3];
    const continuous = this.continuous();
    if (wasContinuous && !continuous && this.streamPosition >= this.duration) this.streamEnd = this.streamPosition + this.duration - this.position;
    else if (!wasContinuous && continuous && this.streamPosition < this.duration) this.streamEnd = this.duration;
    localStorage.setItem('shallowmod.repeat',this.repeat); this.emit('queue');
    if (wasContinuous !== continuous) {
      // Discard audio booked under the old end policy while preserving replay position.
      this.stopSources();
      if (playing) { this.start(); this.emit('time'); }
    } else if (playing) this.tick();
  }
  setShuffle() { this.shuffle = !this.shuffle; localStorage.setItem('shallowmod.shuffle',this.shuffle); this.emit('queue'); }
}
