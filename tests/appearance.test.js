import test from 'node:test';
import assert from 'node:assert/strict';
import { AppearanceSettings, DEFAULT_HUE, accentRgb } from '../js/appearance.js';

test('warm default, saved custom hue, and reset are persistent',()=>{
  const storage=new Map();globalThis.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)};
  const a=new AppearanceSettings();assert.equal(a.hue,24);assert.deepEqual(accentRgb(DEFAULT_HUE),[255,196,156]);
  a.setHue(248);assert.equal(new AppearanceSettings().hue,248);assert.deepEqual(accentRgb(248),[169,156,255]);
  a.setHue(DEFAULT_HUE);assert.equal(new AppearanceSettings().hue,DEFAULT_HUE);
  for(let hue=0;hue<=360;hue++){const rgb=accentRgb(hue).map(v=>{v/=255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2;});const l=rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;const bg=[27,23,27].map(v=>((v/255+0.055)/1.055)**2);const b=bg[0]*.2126+bg[1]*.7152+bg[2]*.0722;assert((l+.05)/(b+.05)>4.5,`hue ${hue} must contrast with the background`);}
});
