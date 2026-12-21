import test from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../js/player.js';

function setup(t, openOutput) {
  t.mock.method(globalThis, 'setInterval', () => {});
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {configurable:true, value:{getItem:()=>null}});
  const player = new Player();
  if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
  else delete globalThis.localStorage;

  const frames = new Float32Array(100).fill(0.5);
  const scheduled = [];
  player.context = {
    state:'running', currentTime:10, sampleRate:100,
    resume:async () => {},
    createBuffer:() => ({copyToChannel(){}}),
    createBufferSource:() => ({
      connect(){},
      start(time) { scheduled.push(time); openOutput?.(); },
      stop(){},
    }),
  };
  Object.assign(player, {
    current:{title:'Module'}, duration:1, streamEnd:1, worker:{}, workerReady:true,
    state:'paused', sessionDestination:{},
  });
  player.cache.set(0, {left:frames, right:frames});
  let resolve, reject;
  player.sessionAudio = {
    paused:true,
    play() {
      this.paused = false;
      return new Promise((ok, fail) => { resolve = ok; reject = fail; });
    },
    pause() { this.paused = true; },
  };
  return {player, scheduled, resolve:() => resolve(), reject:error => reject(error)};
}

test('Play feeds MOD samples before the stream element confirms playback', async t => {
  const {player, scheduled, resolve} = setup(t, () => resolve());
  const states = [];
  player.addEventListener('state', ({detail}) => states.push(detail.state));
  const playing = player.play();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(scheduled, [10.05]);
  await playing;
  assert.deepEqual(states, ['playing']);
  player.pause();
  assert.deepEqual(states, ['playing', 'paused']);
  assert.equal(player.sessionAudio.paused, true);
});

test('a late stream start failure reports an error for the active Play', async t => {
  const {player, reject} = setup(t);
  const playing = player.play();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(player.state, 'playing');
  reject(new DOMException('Output blocked', 'NotAllowedError'));
  await playing;
  assert.equal(player.state, 'error');
  assert.match(player.message, /Audio output could not start/);
  assert.equal(player.sources.size, 0);
});

test('a stream start failure after Pause does not overwrite the paused state', async t => {
  const {player, reject} = setup(t);
  const playing = player.play();
  await new Promise(resolve => setImmediate(resolve));
  player.pause();
  reject(new DOMException('Output blocked', 'NotAllowedError'));
  await playing;
  assert.equal(player.state, 'paused');
  assert.equal(player.sessionAudio.paused, true);
});

test('Play restarts a stopped stream even while the audio context is running', async t => {
  const {player, resolve} = setup(t, () => resolve());
  await player.play();
  await new Promise(resolve => setImmediate(resolve));
  player.sessionAudio.paused = true;
  await player.play();
  assert.equal(player.sessionAudio.paused, false);
  assert.equal(player.state, 'playing');
});
