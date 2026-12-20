import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.self = globalThis;
const {connectMediaSession} = await import('../js/media-session.js');

test('system media actions and metadata follow the active MOD', async t => {
  const keys = ['navigator', 'MediaMetadata', 'Image', 'document'];
  const originals = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  t.after(() => keys.forEach((key,i) => {
    if (originals[i]) Object.defineProperty(globalThis, key, originals[i]);
    else delete globalThis[key];
  }));
  const handlers = {}, positions = [], images = [];
  const session = {
    setActionHandler(action,handler) { handlers[action] = handler; },
    setPositionState(state) { positions.push(state); },
  };
  Object.defineProperty(globalThis, 'navigator', {configurable:true, value:{mediaSession:session}});
  globalThis.MediaMetadata = class { constructor(info) { Object.assign(this, info); } };
  globalThis.Image = class { constructor() { images.push(this); } };
  globalThis.document = {createElement:()=>({
    getContext:()=>({drawImage(){}}),
    toDataURL:()=>'data:image/png;base64,cover',
  })};

  const player = Object.assign(new EventTarget(), {position:30, duration:90});
  const calls = [];
  for (const action of ['play','pause','next','previous','seek']) player[action] = (...args) => calls.push([action,...args]);
  const emit = (event,detail = {}) => player.dispatchEvent(new CustomEvent(event,{detail}));
  connectMediaSession(player);
  handlers.play();
  handlers.pause();
  handlers.stop();
  handlers.nexttrack();
  handlers.previoustrack();
  handlers.seekforward({});
  handlers.seekbackward({seekOffset:5});
  handlers.seekto({seekTime:60});
  assert.deepEqual(calls, [
    ['play'], ['pause'], ['pause'], ['next'], ['previous'], ['seek',40], ['seek',25], ['seek',60],
  ]);

  const track = title => emit('track',{item:{path:`Protracker/Test/${title}.mod`,title,author:'Test',
    demozoo:{authors:['Credited Artist'],groups:['Crew']}}});
  player.duration = 0;
  track('First');
  track('Second');
  assert.equal(positions.at(-1), undefined);
  images[1].onload();
  await Promise.resolve();
  assert.equal(session.metadata.title,'Second');
  assert.equal(session.metadata.artist,'Credited Artist / Crew');
  assert.equal(session.metadata.artwork[0].sizes,'512x512');
  images[0].onload();
  await Promise.resolve();
  assert.equal(session.metadata.title,'Second');

  track('Cover unavailable');
  images[2].onerror();
  await Promise.resolve();
  assert.equal(session.metadata.title,'Cover unavailable');
  assert.equal(session.metadata.artwork,undefined);

  Object.assign(player,{duration:90,position:30});
  emit('state',{state:'paused'});
  assert.equal(session.playbackState,'paused');
  assert.equal(positions.at(-1).position,30);
  player.position = 30.2;
  emit('time',{immediate:true});
  assert.equal(positions.at(-1).position,30.2);
  emit('state',{state:'playing'});
  assert.equal(session.playbackState,'playing');
  player.state = 'paused';
  player.dispatchEvent(new Event('state'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(session.playbackState,'paused');
  emit('state',{state:'error'});
  assert.equal(session.playbackState,'none');
});
