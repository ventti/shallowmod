import test from 'node:test';
import assert from 'node:assert/strict';
import {metadata} from '../js/mod.js';
import {trackTags,createTagIndex,formatRanking} from '../js/tags.js';

test('indexes music tags without turning events or placings into tags',()=>{
  const raw={id:12,title:'Tune',authors:['Artist'],groups:[],date:'2001',tags:['chip','chip','mod'],competitions:[
    {id:20,party_id:30,party:'Event 2001',name:'Music',ranking:'2',position:2}]};
  const item=metadata('Protracker/Artist/tune.mod',123,raw),tags=trackTags(item);
  assert.deepEqual(tags,[]);assert.equal(item.title,'Tune');assert.equal(item.demozoo.competitions.length,1);
  const idx=createTagIndex([item]);assert(!idx.has('tag:chip')); assert(!idx.has('tag:mod'));
  assert(!idx.has('event:30'));assert(!idx.has('competition:20'));assert(!idx.has('placing:2'));
  assert.deepEqual(trackTags(metadata('Protracker/X/no.mod')),[]);
});

test('ignores invalid imported tags and competition objects',()=>{
  const item=metadata('Protracker/X/no.mod',0,{id:1,tags:['safe',null,'','a'.repeat(256)],competitions:[null,{id:-1,party_id:1,party:'X',name:'Y',ranking:'2'}]});
  assert.equal(item.demozoo.tags,undefined);assert.deepEqual(item.demozoo.competitions,[]);
});

test('formats numeric placings with ordinal suffixes and keeps other results',()=>{
  for(const [value,expected] of Object.entries({'1':'1st','2':'2nd','3':'3rd','4':'4th','11':'11th','12':'12th','13':'13th','21':'21st','22':'22nd','23':'23rd','111':'111th','121':'121st','1-3':'1-3','DQ':'DQ'})) assert.equal(formatRanking(value),expected);
});

test('indexes Mod Archive genres and uses archive titles as a fallback',()=>{
  const archive={id:100,size:2108,title:'Archive title',genre:'Chiptune'};
  const demo={id:5,title:'Demozoo title',tags:['chip']};
  const both=metadata('Protracker/A/first.mod',2108,demo,archive);
  const only=metadata('Protracker/B/second.mod',2108,null,archive);
  const stale=metadata('Protracker/A/first.mod',2110,null,archive);
  assert.equal(both.title,'Demozoo title');
  assert.equal(only.title,'Archive title');
  assert.equal(stale.title,'first');
  assert.deepEqual(trackTags(stale),[]);
  assert.deepEqual(createTagIndex([both,only]).get('genre:Chiptune').items,[both,only]);
  assert.deepEqual(trackTags(both).map(tag=>tag.id),['genre:Chiptune']);
});


test('tags modules larger than 350 KiB by file size',()=>{
  const item=metadata('Protracker/A/tune.mod',350*1024+1,null,{id:100,size:350*1024+1,title:'Tune',genre:'Chiptune'});
  assert.deepEqual(trackTags(item).map(t=>t.id),['genre:Chiptune','size:over-350kb']);
  const tags=createTagIndex([item]);assert.deepEqual(tags.get('size:over-350kb').items,[item]);
  assert.equal(tags.get('size:over-350kb').label,'>350kB');
  for(const size of [0,350*1024-1,350*1024,-1,'600000',NaN,Infinity]){
    assert.deepEqual(trackTags(metadata('Protracker/A/unknown.mod',size)),[]);
  }
});
