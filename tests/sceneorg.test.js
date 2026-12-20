import test from 'node:test';
import assert from 'node:assert/strict';
import {metadata} from '../js/mod.js';
import {createCompetitionIndex} from '../js/charts.js';
import {competitionResults,enrichFromSceneOrg,releaseDate} from '../js/sceneorg.js';

const path='Protracker/Aria/Light Years.mod', archive='/parties/2024/signal24/music/light.mod';
const demo={id:1,title:'Light Years',date:'2024-08-17',competitions:[
  {id:2,party_id:3,party:'Signal 2024',name:'Tracked Music',ranking:'2',position:2,score:'600',event_date:'2024-08-16'}
]};
const result={id:9,party_id:10,party:'Signal 2024',name:'tracked music',ranking:'3',
  position:3,score:'593',event_date:'2024-08-16',event_end:'2024-08-18'};
const scene=(entries)=>({version:1,sources:{'/parties/2024/signal24/results.txt':{entries}}});
const record=(values)=>({path,archive,size:2108,...values});

test('both conflicting sources remain visible and charts retain DemoZoo values',()=>{
  const item=metadata(path,2108,demo), before=structuredClone(item.demozoo);
  enrichFromSceneOrg([item],scene([record({result,dates:['2024-08-18']})]));
  assert.deepEqual(item.demozoo,before);
  assert.equal(item.sceneorg.needsCuration,true);
  assert.equal(item.sceneorg.results[0].ranking,'3');
  assert.equal(item.sceneorg.dates[0].value,'2024-08-18');
  assert.equal(releaseDate(item),'2024-08-17');
  assert.equal(createCompetitionIndex([item]).competitions.get(2).entries[0].ranking,'2');
});

test('standalone Scene.org results reach charts and explicit dates fill gaps',()=>{
  const item=metadata(path,2108);
  enrichFromSceneOrg([item],scene([record({result,dates:['2024-08-18']})]));
  assert.equal(item.sceneorg.needsCuration,false);
  assert.equal(releaseDate(item),'2024-08-18');
  assert.equal(createCompetitionIndex([item]).competitions.get(9).entries[0].ranking,'3');
});

test('matching partial dates are compatible and an agreed placing fills a gap',()=>{
  const item=metadata(path,2108,{...demo,date:'2024',competitions:[{
    ...demo.competitions[0],ranking:'',position:null,score:''
  }]});
  enrichFromSceneOrg([item],scene([record({result,dates:['2024-08-18']})]));
  assert.equal(item.sceneorg.needsCuration,false);
  assert.equal(competitionResults(item)[0].ranking,'3');
  assert.equal(item.demozoo.competitions[0].ranking,'');
  assert.equal(releaseDate(item),'2024');
});

test('stale entries and unsafe links are ignored',()=>{
  const item=metadata(path,2108);
  enrichFromSceneOrg([item],scene([record({result,size:2200}),record({result,archive:'/parties/../bad'})]));
  assert.equal(item.sceneorg,undefined);
  assert.deepEqual(competitionResults(item),[]);
});
