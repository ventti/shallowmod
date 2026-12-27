import test from 'node:test';
import assert from 'node:assert/strict';
import {createSampleIndex,normalizeSampleSearch,createSampleRequestHandler} from '../js/sample-worker.js';
const hashes=['a'.repeat(64),'b'.repeat(64),'c'.repeat(64)];
const data=()=>({version:1,format:'shallowmod-sample-index',coverage:{parsed:4,missing:2},hashes,
  songs:[['Protracker/A/a.mod',1,'0'.repeat(32),'bäss\nhistorical contact',[0,1]],
         ['Protracker/B/b.mod',1,'1'.repeat(32),'other',[1,0,2]],
         ['Protracker/C/c.mod',1,'2'.repeat(32),'credits',[1]],
         ['Protracker/D/d.mod',1,'3'.repeat(32),'empty',[]]],skipped:[]});
test('sample search preserves and matches all message slots without case or accent sensitivity',()=>{
  const index=createSampleIndex(data());
  assert.deepEqual(index.search('BASS contact'),['Protracker/A/a.mod']);
  assert.deepEqual(index.search('HISTORICAL'),['Protracker/A/a.mod']);
  assert.deepEqual(index.search(''),[]);
  assert.equal(normalizeSampleSearch('Café'),'cafe');
  assert.deepEqual(index.coverage,{parsed:4,missing:2});
});
test('shared songs count distinct matching hashes and omit the source',()=>{
  const index=createSampleIndex(data());
  assert.deepEqual(index.shared('Protracker/A/a.mod'),{found:true,matches:[{path:'Protracker/B/b.mod',count:2},{path:'Protracker/C/c.mod',count:1}]});
  assert.deepEqual(index.shared('Protracker/D/d.mod'),{found:true,matches:[]});
  assert.deepEqual(index.shared('Protracker/no.mod'),{found:false,matches:[]});
});
test('invalid indices fail rather than fabricate results',()=>{
  for(const corrupt of [d=>d.songs[0][4].push(9),d=>d.songs[0][4].push(0),d=>d.songs.push(d.songs[0]),d=>d.coverage.parsed=5,d=>d.hashes=['bad']]) {
    const d=data();corrupt(d);assert.throws(()=>createSampleIndex(d));
  }
});

test('only the latest pending search scans the newly loaded index',async()=>{
  let resolve;const pending=new Promise(r=>resolve=r), searched=[], messages=[];
  const handle=createSampleRequestHandler(()=>pending,message=>messages.push(message));
  const a=handle({id:1,type:'search',value:'old'}),b=handle({id:2,type:'search',value:'new'});
  resolve({coverage:{parsed:1},search:q=>{searched.push(q);return [q];}});
  await Promise.all([a,b]);
  assert.deepEqual(searched,['new']);assert.equal(messages.length,1);assert.equal(messages[0].id,2);
});

function withSlots() {
  const d=data();d.version=2;
  d.songs[0].push([0,0,4,1,1,6,2,0,4]);
  d.songs[1].push([0,1,6,1,0,4,2,2,8]);
  d.songs[2].push([0,1,6]);d.songs[3].push([]);
  return d;
}
test('individual sample lookup includes repeated source slots and detects mismatched sizes',()=>{
  const index=createSampleIndex(withSlots());
  assert.deepEqual(index.sharedSample('Protracker/A/a.mod',0,4),{found:true,matches:[{path:'Protracker/A/a.mod',count:1,sameSlots:[2]},{path:'Protracker/B/b.mod',count:1}]});
  assert.deepEqual(index.sharedSample('Protracker/A/a.mod',1,6),{found:true,matches:[{path:'Protracker/B/b.mod',count:1},{path:'Protracker/C/c.mod',count:1}]});
  assert.deepEqual(index.sharedSample('Protracker/A/a.mod',2,4),{found:true,matches:[{path:'Protracker/A/a.mod',count:1,sameSlots:[0]},{path:'Protracker/B/b.mod',count:1}]});
  assert.equal(index.sharedSample('Protracker/A/a.mod',0,6).reason,'changed');
  assert.equal(index.sharedSample('Protracker/A/a.mod',9,4).reason,'sample');
  assert.equal(index.sharedSample('Protracker/no.mod',0,4).reason,'song');
  assert.equal(createSampleIndex(data()).sharedSample('Protracker/A/a.mod',0,4).reason,'legacy');
  const mixed=withSlots();mixed.songs[0][5]=null;
  assert.equal(createSampleIndex(mixed).sharedSample('Protracker/A/a.mod',0,4).reason,'legacy');
});
test('rejects malformed, duplicate and incomplete slot data',()=>{
  for(const corrupt of [d=>d.songs[0][5].push(1),d=>d.songs[0][5][0]=31,d=>d.songs[0][5][1]=2,
      d=>d.songs[0][5][2]=3,d=>d.songs[0][5][3]=0,d=>d.songs[0][5]=[0,0,4]]) {
    const d=withSlots();corrupt(d);assert.throws(()=>createSampleIndex(d));
  }
});
test('worker dispatches a specific-sample request',async()=>{
  const sent=[],index=createSampleIndex(withSlots());
  await createSampleRequestHandler(async()=>index,m=>sent.push(m))({id:1,type:'sample',value:JSON.stringify(['Protracker/A/a.mod',0,4])});
  assert.deepEqual(sent[0].result.matches,[{path:'Protracker/A/a.mod',count:1,sameSlots:[2]},{path:'Protracker/B/b.mod',count:1}]);
});
