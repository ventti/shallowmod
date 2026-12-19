import test from 'node:test';
import assert from 'node:assert/strict';
import {metadata} from '../js/mod.js';
import {trackTags,createTagIndex,formatRanking} from '../js/tags.js';

test('indexes music tags without turning events or placings into tags',()=>{
  const raw={id:12,title:'Tune',authors:['Artist'],groups:[],date:'2001',tags:['chip','chip','mod'],competitions:[
    {id:20,party_id:30,party:'Event 2001',name:'Music',ranking:'2',position:2}]};
  const item=metadata('Protracker/Artist/tune.mod',123,raw),tags=trackTags(item);
  assert.deepEqual(tags.map(t=>t.id),['tag:chip','tag:mod']);
  const idx=createTagIndex([item]);assert.equal(idx.get('tag:chip').items.length,1);
  assert(!idx.has('event:30'));assert(!idx.has('competition:20'));assert(!idx.has('placing:2'));
  assert.deepEqual(trackTags(metadata('Protracker/X/no.mod')),[]);
});

test('ignores invalid imported tags and competition objects',()=>{
  const item=metadata('Protracker/X/no.mod',0,{id:1,tags:['safe',null,'','a'.repeat(256)],competitions:[null,{id:-1,party_id:1,party:'X',name:'Y',ranking:'2'}]});
  assert.deepEqual(item.demozoo.tags,['safe']);assert.deepEqual(item.demozoo.competitions,[]);
});

test('formats numeric placings with ordinal suffixes and keeps other results',()=>{
  for(const [value,expected] of Object.entries({'1':'1st','2':'2nd','3':'3rd','4':'4th','11':'11th','12':'12th','13':'13th','21':'21st','22':'22nd','23':'23rd','111':'111th','121':'121st','1-3':'1-3','DQ':'DQ'})) assert.equal(formatRanking(value),expected);
});
