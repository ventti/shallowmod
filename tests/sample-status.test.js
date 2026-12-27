import test from 'node:test';
import assert from 'node:assert/strict';
import {createSampleStatusIndex} from '../js/sample-status.js';
const data=()=>({version:1,format:'shallowmod-sample-status',songs:[['Protracker/A/a.mod',[0,4,1,2,6,0]]]});
test('occurrence summary distinguishes shared, unique and unknown samples',()=>{
  const index=createSampleStatusIndex(data());
  assert.deepEqual(index.get('Protracker/A/a.mod'),[{number:0,length:4,shared:true},{number:2,length:6,shared:false}]);
  assert.equal(index.get('Protracker/Missing/no.mod'),null);
});
test('invalid summaries are rejected instead of claiming uniqueness',()=>{
  for(const corrupt of [d=>d.songs[0][1].push(1),d=>d.songs[0][1][2]=2,d=>d.songs[0][1][1]=3,
      d=>d.songs[0][1][3]=0,d=>d.songs[0][0]='../bad',d=>d.songs.push(d.songs[0])]) {
    const d=data();corrupt(d);assert.throws(()=>createSampleStatusIndex(d));
  }
});
