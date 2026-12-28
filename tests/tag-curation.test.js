import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { metadata } from '../js/mod.js';
import { trackTags, createTagIndex, importedTagIds, effectiveTagIds, curatedTagEdit } from '../js/tags.js';
import { decodeTagIndex, decodeRemovedIndex, parseVocab } from '../js/tags-core.js';
import { TagService } from '../js/tag-service.js';

const vocabulary=JSON.parse(readFileSync(new URL('../js/tags-vocab.json',import.meta.url)));
const path='Protracker/Artist/example.mod';
const item=metadata(path,100,null,{id:1,size:100,genre:'Chiptune'});
function service(index={}) {
  const tags=new TagService({config:{apiKey:'x',projectId:'test'}});
  tags.vocab=parseVocab(vocabulary);tags.index=decodeTagIndex(index,tags.vocab);tags.removedIndex=decodeRemovedIndex(index,tags.vocab);return tags;
}
test('maps explicit source genres to categorized tags and retains unmapped ones',()=>{
  const tags=service();
  assert.deepEqual(trackTags(item,tags).map(t=>[t.id,t.group]),[['tag:chiptune','Style']]);
  const other=metadata(path,100,null,{id:1,size:100,genre:'A future unknown style'});
  assert.deepEqual(trackTags(other,tags).map(t=>[t.id,t.group]),[['genre:A future unknown style','Style']]);
  assert.equal(createTagIndex([other],tags).get('genre:A future unknown style').group,'Style');
  assert.equal(createTagIndex([item],tags).get('tag:chiptune').items[0],item);
  assert.equal(createTagIndex([item],tags).get('tag:dark').items.length,0);
});
test('legacy and empty choices replace mapped source labels and survive an export',()=>{
  for(const [ids,expected] of [[['dark'],['tag:dark']],[[],[]]]) {
    const tags=service({tunes:{[path]:{'0':ids}}});
    assert.equal(tags.hasOverride(path),true);
    assert.deepEqual(trackTags(item,tags).map(t=>t.id),expected);
  }
  assert.deepEqual([...decodeTagIndex({tunes:{[path]:{'0':[],'1':['dark']},'../evil.mod':{'0':['dark']}}},parseVocab(vocabulary)).get(path)],[[0,[]]]);
});
test('known archive categories use one editable tag, retaining genuinely unspecified genres',()=>{
  const tags=service();
  for(const [genre,id] of Object.entries({
    'Pop - Synth':'synthpop', 'Jazz - Acid':'acid-jazz', 'Electronic - Drum & Bass':'drum-and-bass',
    'Demo Style':'demo-style', 'Video Game':'video-game', 'Electronic - Breakbeat':'breakbeat',
    'Electronic - Other':'electronic', 'R & B':'rnb', 'One Hour Compo':'compotune'
  })) assert.deepEqual(importedTagIds({modarchive:{genre}},tags.vocab),[id],genre);
  const renamed=parseVocab({groups:[{name:'Style',tags:[{id:'demo-style',label:'Renamed'}]}]});
  assert.deepEqual(importedTagIds({modarchive:{genre:'Demo Style'}},renamed),['demo-style']);
  const seed=JSON.parse(gunzipSync(readFileSync(new URL('../data/modarchive-seed.json.gz',import.meta.url))));
  const genres=new Set(Object.values(seed.records).map(r=>r.genre).filter(Boolean));
  assert.deepEqual([...genres].filter(genre=>!importedTagIds({modarchive:{genre}},tags.vocab).length),['Other']);
  const other=metadata('Protracker/Artist/other.mod',100,null,{id:3,size:100,genre:'Other'});
  assert.deepEqual(trackTags(other,tags).map(t=>[t.id,t.group]),[['genre:Other','Style']]);
  const same=metadata('Protracker/Artist/synth.mod',100,null,{id:2,size:100,genre:'Pop - Synth'});
  const curated=metadata('Protracker/Artist/curated.mod',100);
  const both=service({tunes:{[same.path]:{'0':['synthpop']},[curated.path]:{'0':['synthpop']}},removed:{[same.path]:{'0':[]},[curated.path]:{'0':[]}}});
  assert.deepEqual(trackTags(same,both).map(t=>t.id),['tag:synthpop']);
  const entry=createTagIndex([same,curated],both).get('tag:synthpop');
  assert.deepEqual(entry.items,[same,curated]);assert.deepEqual([...entry.aliases],['Pop - Synth']);
});
test('new unique vocabulary names match future archive categories, but ambiguous names do not',()=>{
  const v=parseVocab({groups:[{name:'Style',tags:[{id:'new-genre',label:'New Genre'}]}]});
  assert.deepEqual(importedTagIds({modarchive:{genre:' new  genre '}},v),['new-genre']);
  const ambiguous=parseVocab({groups:[{name:'Style',tags:[{id:'one',label:'New Genre'},{id:'two',label:'New Genre'}]}]});
  assert.deepEqual(importedTagIds({modarchive:{genre:'New Genre'}},ambiguous),[]);
  assert.deepEqual(importedTagIds({modarchive:{genre:'__proto__'}},v),[]);
});
test('curator additions and explicit removals merge with future archive updates',()=>{
  const before=service();
  let edit=curatedTagEdit(item,before,new Set(['chiptune']),new Set(['chiptune','dark']));
  assert.deepEqual(edit,{tags:['dark'],removed:[]});
  const state={tunes:{[path]:{'0':edit.tags}},removed:{[path]:{'0':edit.removed}}};
  const after=service(state), newSource=metadata(path,100,null,{id:1,size:100,genre:'Funk'});
  assert.deepEqual(new Set(effectiveTagIds(item,after)),new Set(['dark','chiptune']));
  assert.deepEqual(new Set(effectiveTagIds(newSource,after)),new Set(['dark','funk']));
  assert.deepEqual(effectiveTagIds(metadata(path,100),after),['dark']);
  edit=curatedTagEdit(item,after,new Set(['dark','chiptune']),new Set(['dark']));
  assert.deepEqual(edit,{tags:['dark'],removed:['chiptune']});
  const suppressed=service({tunes:{[path]:{'0':edit.tags}},removed:{[path]:{'0':edit.removed}}});
  assert.deepEqual(effectiveTagIds(item,suppressed),['dark']);
  assert.deepEqual(new Set(effectiveTagIds(newSource,suppressed)),new Set(['dark','funk']));
  assert.deepEqual(curatedTagEdit(item,suppressed,new Set(['dark']),new Set(['dark','chiptune'])),{tags:['dark'],removed:[]});
});
test('historical removals are retained beyond the visible tag limit',()=>{
  const removed=[...parseVocab(vocabulary).byId.keys()].slice(0,20);
  const tags=service({tunes:{[path]:{'0':[]}},removed:{[path]:{'0':removed}}});
  assert.deepEqual(tags.songEdit(path,0).removed,removed);
});
test('legacy overrides retain their behavior and migrate conservatively on editing',()=>{
  const old=service({tunes:{[path]:{'0':['dark']}}});
  assert.deepEqual(effectiveTagIds(item,old),['dark']);
  assert.deepEqual(effectiveTagIds(metadata(path,100,null,{id:1,size:100,genre:'Funk'}),old),['dark']);
  const edit=curatedTagEdit(item,old,new Set(['dark']),new Set(['dark','funk']));
  assert.deepEqual(edit,{tags:['dark','funk'],removed:['chiptune']});
  const upgraded=service({tunes:{[path]:{'0':edit.tags}},removed:{[path]:{'0':edit.removed}}});
  assert.deepEqual(new Set(effectiveTagIds(item,upgraded)),new Set(['dark','funk']));
});
test('the generated rules match the published vocabulary',()=>{
  const rules=readFileSync(new URL('../firestore.rules',import.meta.url),'utf8');
  const ids=[...rules.match(/function tagIds\(\)\s*\{\s*return\s*\[([\s\S]*?)\]/)[1].matchAll(/'([a-z0-9-]+)'/g)].map(m=>m[1]);
  assert.deepEqual(ids,[...parseVocab(vocabulary).byId.keys(),...vocabulary.retired]);
});
