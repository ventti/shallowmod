import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseMODHeader, fetchMODInfo, visibleSamples, MOD_HEADER_SIZE} from '../js/module-info.js';

function header() {
  const b=new Uint8Array(MOD_HEADER_SIZE);b.set([77,46,75,46],1080);b[950]=3;b.set([0,2,0],952);
  b.set(new TextEncoder().encode('Song title'),0);b.set(new TextEncoder().encode('<credits>'),20);
  b[42]=0x12;b[43]=0x34;b[44]=15;b[45]=64;b[46]=0;b[47]=5;b[48]=0;b[49]=8;
  b.set(new TextEncoder().encode('  Written by someone  '),50);return b;
}
test('reads title, order positions and all 31 sample headers',()=>{
  const info=parseMODHeader(header());assert.equal(info.title,'Song title');assert.equal(info.signature,'M.K.');assert.equal(info.positions,3);assert.equal(info.patterns,2);assert.equal(info.samples.length,31);
  assert.deepEqual(info.samples[0],{number:0,name:'<credits>',length:0x2468,finetune:-1,volume:64,loopStart:10,loopLength:16});
  assert.equal(info.samples[1].name,'  Written by someone  ');assert.equal(info.samples[1].length,0);assert.equal(info.samples[30].number,30);
});
test('keeps leading and middle empty slots and drops unused trailing ones',()=>{
  const data=header();data.fill(0,20,950);data.set(new TextEncoder().encode('  credits  '),20+4*30);
  let samples=visibleSamples(parseMODHeader(data).samples);assert.equal(samples.length,5);assert.deepEqual(samples.map(s=>s.number),[0,1,2,3,4]);assert.equal(samples[0].name,'');assert.equal(samples[4].name,'  credits  ');
  data.fill(0,20,950);assert.equal(visibleSamples(parseMODHeader(data).samples).length,0);
  data[20+30*30+23]=1;samples=visibleSamples(parseMODHeader(data).samples);assert.equal(samples.length,31);assert.equal(samples[30].length,2);
});
test('rejects short, unsupported, and malformed order tables',()=>{
  assert.throws(()=>parseMODHeader(new Uint8Array(20)),/short/);const b=header();b.set([56,67,72,78],1080);assert.throws(()=>parseMODHeader(b),/supported/);
  const c=header();c[950]=0;assert.throws(()=>parseMODHeader(c),/song length/);const d=header();d[952]=128;assert.throws(()=>parseMODHeader(d),/pattern/);
});
test('requests only the header and reports archive size',async()=>{
  let request;const info=await fetchMODInfo('Protracker/A/a.mod',{fetcher:async (url,options)=>{request={url,options};return new Response(header(),{status:206,headers:{'Content-Range':'bytes 0-1083/7890','Last-Modified':'Wed, 16 Mar 2005 03:14:22 GMT'}});}});
  assert.equal(request.options.headers.Range,'bytes=0-1083');assert.equal(request.options.cache,'no-store');assert.equal(info.size,7890);assert.equal(info.header.title,'Song title');
});
test('stops an ignored-range stream after the header and handles failures',async()=>{
  let cancelled=false;const stream=new ReadableStream({start(controller){controller.enqueue(header());},cancel(){cancelled=true;}});
  const info=await fetchMODInfo('Protracker/A/a.mod',{fetcher:async()=>new Response(stream,{status:200,headers:{'Content-Length':'5000000'}})});assert(cancelled);assert.equal(info.size,5000000);
  await assert.rejects(fetchMODInfo('Protracker/A/a.mod',{fetcher:async()=>new Response(null,{status:503})}),/503/);
  await assert.rejects(fetchMODInfo('Protracker/A/a.mod',{fetcher:async()=>new Response(header(),{status:206,headers:{'Content-Range':'bytes 100-1183/5000'}})}),/unexpected byte range/);
  await assert.rejects(fetchMODInfo('Protracker/A/a.mod',{fetcher:async()=>new Response(new Uint8Array(3))}),/short/);
});
