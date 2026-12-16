import test from 'node:test';
import assert from 'node:assert/strict';
import { SyncStore } from '../js/sync-store.js';
import { toBundle, parseBundle, mergeImport } from '../js/user-data.js';
import { EMPTY_CURATION } from '../js/sync-merge.js';
const a='Protracker/4-Mat/06-11-90 crosswind.mod', b='Protracker/4-Mat/1978.mod';
function fixture(initial={}) {
  const state={favorites:[],playlists:[],plays:{},recent:[],recentPlaylists:[],...structuredClone(initial)};
  let meta={}; const store=new SyncStore(()=>state,p=>Object.assign(state,p),{},m=>{meta=structuredClone(m);});
  return {state,store,get meta(){return meta;}};
}
const snapshot=s=>({playlists:s.playlists,plays:s.plays,recent:s.recent,playedLists:s.playedLists,prefs:{accentHue:248},devices:[],soundPresets:[],searches:[],curation:EMPTY_CURATION,passkey:null});
test('adapts existing local state and preserves timestamps on edits',()=>{
  const {state,store}=fixture({favorites:[a],playlists:[{id:'one',name:'Old',items:[a]}],plays:{[a]:1},recent:[a],recentPlaylists:['one']});
  assert.deepEqual(store.playlists[0].items,[{path:a,song:1}]);
  state.favorites.push(b);store.localChange('favorites');state.playlists[0].name='New';store.localChange('playlists');
  assert(store.playlists[0].updated>0); assert(store.playlists[1].updated>0);
  state.plays[a]++;state.recent=[a];store.localChange('plays');store.localChange('recent');assert(store.plays[a+'#1'][1]>0);assert(store.recent[0].at>0);
});
test('merges backups without doubling play counts or losing edits during a push',()=>{
  const left=fixture({favorites:[a],plays:{[a]:4},recent:[a]});
  const right=fixture({favorites:[b],playlists:[{id:'two',name:'Other',items:[b]}],plays:{[a]:7},recent:[b]});
  const local=snapshot(left.store), incoming=snapshot(right.store);
  const file=toBundle({...incoming,passkey:{secret:'private'}},[]); assert(!JSON.stringify(file).includes('private'));
  const parsed=parseBundle(JSON.stringify(file)); const merged=mergeImport(local,parsed.data);
  left.store.replaceAll(merged.playlists);
  left.state.plays[a]=5;left.store.localChange('plays'); // another play after the snapshot
  left.store.applySyncedHistory(merged,local);
  assert.deepEqual(new Set(left.state.favorites),new Set([a,b])); assert.equal(left.state.plays[a],8);
  const again=snapshot(left.store), twice=mergeImport(again,parsed.data);left.store.applySyncedHistory(twice,again);assert.equal(left.state.plays[a],8);
  assert.equal(left.state.playlists[0].items[0],b);
});
test('rejects invalid and other app backups, cleans hostile paths',()=>{
  assert.throws(()=>parseBundle('{'));assert.throws(()=>parseBundle('{"format":"shallowsid-user-data","version":1,"data":{}}'));
  const result=parseBundle(JSON.stringify({format:'shallowmod-user-data',version:1,data:{playlists:[{id:'ok',name:'<x>',items:[{path:a},{path:'Protracker/../../x.mod'}]}]}}));
  assert.deepEqual(result.data.playlists[0].items,[{path:a,song:1}]);
});
