import test from 'node:test';
import assert from 'node:assert/strict';
import {metadata} from '../js/mod.js';
import {createCompetitionIndex,eventYear,daySeed,millisecondsToNextDay,dailyCompetitionEvents} from '../js/charts.js';
import {execFileSync} from 'node:child_process';

const comp=(id,party_id,party,name,ranking,position,event_date)=>({id,party_id,party,name,ranking,position,...(event_date===undefined?{}:{event_date})});
const song=(name,competitions)=>metadata(`Protracker/Artist/${name}.mod`,123,{id:1,title:name,authors:['Artist'],tags:[],competitions});
const eventTracks=(id,year,count=6)=>Array.from({length:count},(_,i)=>song(`Event ${id} track ${i}`,[comp(id,id,`Event ${id}`,'Music',String(i+1),i+1,year)]));

test('keeps identically named competitions at different events separate',()=>{
 const a=comp(10,100,'Event 2025','4 Channel Music','3',3,'2025-05-02'),b=comp(11,101,'Other Event 2026','4 Channel Music','1',1,'2026');
 const first=song('First',[a,b]),second=song('Second',[{...a,ranking:'2',position:2}]);
 const charts=createCompetitionIndex([first,second]);
 assert.equal(charts.events.size,2);assert.equal(charts.competitions.size,2);
 assert.deepEqual(charts.competitions.get(10).entries.map(e=>[e.item.title,e.ranking]),[['Second','2'],['First','3']]);
 assert.deepEqual(charts.competitions.get(11).entries.map(e=>e.item.title),['First']);
 assert.equal(charts.events.get(100).paths.size,2);assert.equal(charts.sortedEvents[0].name,'Other Event 2026');
 assert.deepEqual(charts.decades.map(d=>[d.decade,d.years.map(y=>y.year)]),[[2020,[2026,2025]]]);
});

test('preserves ties, missing rankings, original order fields and unique paths',()=>{
 const c=comp(10,100,'Event','Music','2',2),a=song('A',[c,c]),b=song('B',[{...c,ranking:'2',position:2}]),z=song('Z',[{...c,ranking:'',position:7}]),unknown=song('Unknown',[{...c,ranking:'DQ',position:null}]);
 const charts=createCompetitionIndex([z,b,a,unknown]);
 assert.deepEqual(charts.competitions.get(10).entries.map(e=>[e.item.title,e.ranking]),[['A','2'],['B','2'],['Z',''],['Unknown','DQ']]);
 assert.equal(charts.events.get(100).paths.size,4);
 assert.equal(a.demozoo.competitions[0].position,2);assert.deepEqual(charts.unknownEvents.map(e=>e.name),['Event']);
});

test('groups authoritative years by decade, never guessing from names or song dates',()=>{
 const a=song('A',[comp(10,100,'Event with no year','Music','1',1,'1994-12-27')]);
 const b=song('B',[comp(11,101,'Event 2026','Music','1',1,null)]);
 const c=song('C',[comp(12,102,'Event 1999','Music','1',1,'2001-03')]);
 const d=song('D',[comp(13,103,'Event 2026','Music','1',1,'not a date')]);
 const e=song('E',[comp(14,104,'Event','Music','1',1,'2020')]);
 const charts=createCompetitionIndex([a,b,c,d,e]);
 assert.deepEqual(charts.decades.map(g=>[g.decade,g.years.map(y=>y.year)]),[[2020,[2020]],[2000,[2001]],[1990,[1994]]]);
 assert.equal(charts.events.get(100).year,1994);assert.equal(charts.events.get(102).year,2001);
 assert.deepEqual(new Set(charts.unknownEvents.map(x=>x.id)),new Set([101,103]));
});

test('marks conflicting or explicitly withdrawn event dates unknown',()=>{
 const a=comp(10,100,'Event','Music','1',1,'2020-01-01');
 const conflict=createCompetitionIndex([song('A',[a]),song('B',[{...a,event_date:'2021-01-01'}])]);
 assert.equal(conflict.events.get(100).year,null);assert.equal(conflict.unknownEvents.length,1);
 const missing=createCompetitionIndex([song('A',[a]),song('B',[{...a,event_date:null}])]);
 assert.equal(missing.events.get(100).year,null);
 const legacy=createCompetitionIndex([song('A',[a]),song('B',[comp(10,100,'Event','Music','2',2)])]);
 assert.equal(legacy.events.get(100).year,2020);
});

test('validates year, month and day precision',()=>{
 for(const [value,year] of [['1994',1994],['2020-02',2020],['2020-02-29',2020],['2000-02-29',2000],['2023-02-29',null],['1900-02-29',null],['2025-13',null],['0000',null],['2024-1',null],['Event 2025',null],[null,null]]) assert.equal(eventYear(value),year,String(value));
});

test('ignores inconsistent event assignments and handles an empty catalogue',()=>{
 const c=comp(10,100,'Event','Music','1',1),bad=comp(10,101,'Wrong event','Music','2',2);
 const charts=createCompetitionIndex([song('A',[c]),song('B',[bad])]);
 assert.equal(charts.events.size,1);assert.equal(charts.competitions.get(10).entries.length,1);
 const empty=createCompetitionIndex([]);assert.deepEqual(empty.sortedEvents,[]);assert.deepEqual(empty.decades,[]);assert.equal(empty.competitions.size,0);
});


test('daily home events are stable, varied and include each available decade',()=>{
 const tracks=[];
 for(const [d,decade] of [1980,1990,2000,2010,2020].entries())for(let i=0;i<5;i++){
   const id=d*10+i+1;tracks.push(...eventTracks(id,String(decade+i)));
 }
 const index=createCompetitionIndex(tracks), ids=items=>items.map(e=>e.id);
 const morning=new Date(2026,11,19,0,1),evening=new Date(2026,11,19,23,59),tomorrow=new Date(2026,11,20,0,1);
 const selected=dailyCompetitionEvents(index,morning);
 assert.equal(selected.length,7);assert.equal(new Set(ids(selected)).size,7);
 assert.deepEqual(ids(selected),ids(dailyCompetitionEvents(index,evening)));
 assert.notDeepEqual(ids(selected),ids(dailyCompetitionEvents(index,tomorrow)));
 assert.deepEqual(new Set(selected.map(e=>Math.floor(e.year/10)*10)),new Set([1980,1990,2000,2010,2020]));
 assert.deepEqual(ids(selected),ids(dailyCompetitionEvents(createCompetitionIndex([...tracks].reverse()),morning)));
 const three=dailyCompetitionEvents(index,morning,3);assert.equal(three.length,3);assert.equal(new Set(three.map(e=>Math.floor(e.year/10))).size,3);
 assert.deepEqual(dailyCompetitionEvents(index,morning,0),[]);assert.deepEqual(dailyCompetitionEvents(createCompetitionIndex([]),morning),[]);
});

test('features only events with at least six distinct module paths',()=>{
 // Five paths recorded in two competitions are still only five modules.
 const five=Array.from({length:5},(_,i)=>song(`Five ${i}`,[comp(1,1,'Five','Music','1',1,'1994'),comp(2,1,'Five','Other','1',1,'1994')]));
 const six=eventTracks(3,'2020'),unknown=eventTracks(4,null),tooSmallUnknown=eventTracks(5,null,5);
 const index=createCompetitionIndex([...five,...five,...six,...unknown,...tooSmallUnknown]),day=new Date(2026,0,1);
 assert.equal(index.events.get(1).paths.size,5);assert.equal(index.events.get(1).competitions.size,2);
 assert.equal(index.events.get(3).paths.size,6);assert.equal(index.events.get(4).year,null);
 assert.deepEqual(new Set(dailyCompetitionEvents(index,day).map(e=>e.id)),new Set([3,4]));
 assert.equal(index.sortedEvents.length,4); // Smaller events still remain browseable.
 assert.deepEqual(dailyCompetitionEvents(createCompetitionIndex([...five,...tooSmallUnknown]),day),[]);
 assert.equal(dailyCompetitionEvents(index,day,1).length,1);
 assert.equal(dailyCompetitionEvents(index,day,-1).length,0);
});

test('local-day seed and midnight timer follow daylight-saving changes',()=>{
 const url=new URL('../js/charts.js',import.meta.url).href;
 const script=`import {daySeed,millisecondsToNextDay} from ${JSON.stringify(url)};
 const spring=new Date(2026,2,8,0,0),fall=new Date(2026,10,1,0,0);
 console.log(JSON.stringify({spring:millisecondsToNextDay(spring),fall:millisecondsToNextDay(fall),springA:daySeed(spring),springB:daySeed(new Date(2026,2,8,23,59)),next:daySeed(new Date(2026,2,9,0,0))}));`;
 const result=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',script],{env:{...process.env,TZ:'America/New_York'},encoding:'utf8'}));
 assert.equal(result.spring,23*3600000);assert.equal(result.fall,25*3600000);assert.equal(result.springA,result.springB);assert.notEqual(result.springA,result.next);
 assert.equal(daySeed(new Date(2026,11,19,1)),daySeed(new Date(2026,11,19,22)));assert(millisecondsToNextDay(new Date(2026,11,19,12))>0);
});


test('adjacent days change at least one event when more than seven are available',()=>{
 const tracks=[];
 for(const [index,year] of [1980,1990,2000,2010,2020,2021,2022,2023].entries()){
   const id=index+1;tracks.push(...eventTracks(id,String(year)));
 }
 const index=createCompetitionIndex(tracks);let previous=null;
 for(let day=1;day<=45;day++){
   const values=dailyCompetitionEvents(index,new Date(2026,0,day)).map(e=>e.id).sort((a,b)=>a-b);
   assert.equal(values.length,7);assert.equal(new Set(values).size,7);
   if(previous)assert.notDeepEqual(values,previous);previous=values;
 }
});

test('when there are more eras than slots, the eras rotate across days',()=>{
 const tracks=Array.from({length:8},(_,i)=>eventTracks(i+1,String(1940+i*10))).flat();
 const index=createCompetitionIndex(tracks),first=dailyCompetitionEvents(index,new Date(2026,0,1)).map(e=>e.id).sort((a,b)=>a-b),next=dailyCompetitionEvents(index,new Date(2026,0,2)).map(e=>e.id).sort((a,b)=>a-b);
 assert.equal(first.length,7);assert.equal(next.length,7);assert.notDeepEqual(first,next);
});
