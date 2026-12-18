import test from 'node:test';
import assert from 'node:assert/strict';
import { AppearanceSettings, DEFAULT_HUE, accentRgb } from '../js/appearance.js';

test('near-white default, saved custom hue, and reset are persistent',()=>{
  const storage=new Map();globalThis.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)};
  const a=new AppearanceSettings();assert.equal(a.hue,DEFAULT_HUE);assert.deepEqual(accentRgb(DEFAULT_HUE),[243,244,246]);assert.deepEqual(accentRgb(undefined),[243,244,246]);
  a.setHue(200);assert.equal(new AppearanceSettings().hue,200);assert.deepEqual(accentRgb(200),[153,214,245]);
  a.setHue(24);assert.equal(new AppearanceSettings().hue,24); // Keep existing warm choices.
  a.setHue(DEFAULT_HUE);assert.equal(new AppearanceSettings().hue,DEFAULT_HUE);assert.deepEqual(a.syncPrefs,{accentHue:DEFAULT_HUE});
  a.setHue(200);a.applySynced({accentHue:DEFAULT_HUE});assert.equal(a.hue,DEFAULT_HUE);a.applySynced({});assert.equal(a.hue,DEFAULT_HUE);
  for(let hue=0;hue<=360;hue++){const rgb=accentRgb(hue).map(v=>{v/=255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2;});const l=rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;for(const color of [[20,27,37],[27,38,52]]){const bg=color.map(v=>((v/255+0.055)/1.055)**2);const b=bg[0]*.2126+bg[1]*.7152+bg[2]*.0722;assert((l+.05)/(b+.05)>4.5,`hue ${hue} must contrast with ${color}`);}}
});
