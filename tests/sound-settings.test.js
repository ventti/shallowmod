import test from 'node:test';
import assert from 'node:assert/strict';
import { SoundSettings, stereoGains } from '../js/sound-settings.js';

function storage(initial) {
  const map=new Map(initial===undefined?[]:[['shallowmod.sound',initial]]);
  globalThis.localStorage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};
  return map;
}
test('sound defaults, persistent changes, reset, and malformed local data',()=>{
  const db=storage();const s=new SoundSettings();let changes=0;s.addEventListener('change',()=>changes++);
  assert.deepEqual(s.syncPrefs,{machineModel:'A500',stereoMix:0});
  s.setModel('A1200');s.setMix(45);s.setMix(45);assert.equal(changes,2);
  assert.deepEqual(JSON.parse(db.get('shallowmod.sound')),{machineModel:'A1200',stereoMix:45});
  assert.deepEqual(new SoundSettings().syncPrefs,s.syncPrefs);
  for(const model of ['A4000',null,1])s.setModel(model);
  for(const mix of [-1,101,2.5,'50',NaN])s.setMix(mix);
  assert.equal(changes,2);s.reset();assert.deepEqual(s.syncPrefs,{machineModel:'A500',stereoMix:0});assert.equal(changes,3);
  storage('{');assert.deepEqual(new SoundSettings().syncPrefs,{machineModel:'A500',stereoMix:0});
  storage(JSON.stringify({machineModel:'x',stereoMix:500}));assert.deepEqual(new SoundSettings().syncPrefs,{machineModel:'A500',stereoMix:0});
});
test('sync applies valid settings without losing unspecified choices',()=>{
  storage();const s=new SoundSettings();s.setModel('A1200');s.setMix(40);
  s.applySynced({prefs:{stereoMix:60,accentHue:180}});assert.deepEqual(s.syncPrefs,{machineModel:'A1200',stereoMix:60});
  s.applySynced({prefs:{machineModel:'evil',stereoMix:-1}});s.applySynced({prefs:null});assert.deepEqual(s.syncPrefs,{machineModel:'A1200',stereoMix:60});
  s.applySynced({prefs:{machineModel:'A500',stereoMix:0}});assert.deepEqual(new SoundSettings().syncPrefs,{machineModel:'A500',stereoMix:0});
});
test('post-stereo mix preserves level, reaches mono, and rejects bad values',()=>{
  assert.deepEqual(stereoGains(0),{direct:1,cross:0});
  assert.deepEqual(stereoGains(50),{direct:.75,cross:.25});
  assert.deepEqual(stereoGains(100),{direct:.5,cross:.5});
  assert.deepEqual(stereoGains(-1),{direct:1,cross:0});
  for(let mix=0;mix<=100;mix++) {const {direct,cross}=stereoGains(mix);assert.equal(direct+cross,1);}
});
