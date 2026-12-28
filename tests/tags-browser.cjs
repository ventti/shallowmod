// Browse music tags and historical competition charts without live archive requests.
const {chromium}=require('playwright-core');
const {existsSync,createReadStream}=require('node:fs');
const path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const executable=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if(!executable)throw Error('Set CHROME_PATH to Chrome or Chromium.');
const root=path.resolve(process.env.SHALLOWMOD_WEB_ROOT||path.resolve(__dirname,'..')),types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.wasm':'application/wasm'};
const server=http.createServer((req,res)=>{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname),file=path.resolve(root,'.'+(name==='/'?'/index.html':name));if(!file.startsWith(root+path.sep))return res.writeHead(403).end();res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');const input=createReadStream(file);input.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});input.pipe(res);});
const comp={id:21147,party_id:5429,party:'Evoke 2026',name:'Tracked Music – Head-Noddin‘ Beats',position:2,ranking:'2',score:'264',event_date:'2026-08-21'};
const long='unbroken'.repeat(28),fixture={tracks:[
 ['Protracker/Other/second.mod',2108,{id:3,title:'Other Song',authors:['Other'],groups:[],date:'2026',tags:['uk-garage'],competitions:[{...comp,position:3,ranking:'3'}]}],
 ['Protracker/Virgill/that meme again.mod',2108,{id:396564,title:'That Meme Again',authors:['Virgill'],groups:['Alcatraz','Haujobb'],date:'2026-08-22',tags:['4ch','mod','2ch','uk-garage','<img src=x onerror=1>',long],competitions:[comp]}],
 ['Protracker/Other/unranked.mod',2108,{id:4,title:'No Placing',authors:['Other'],groups:[],date:'2026',tags:[],competitions:[{...comp,position:9,ranking:''}]}],
 ['Protracker/Other/different.mod',2108,{id:5,title:'Other Event Song',authors:['Other'],groups:[],date:'2025',tags:[],competitions:[{...comp,id:31147,party_id:6000,party:'Other Event 2025',position:1,ranking:'1',event_date:'2025-04'}]}],
 ['Protracker/Other/unknown.mod',2108,{id:6,title:'Unknown Event Song',authors:['Other'],groups:[],tags:[],competitions:[{id:401,party_id:7000,party:'Yearless 2026',name:'Music',position:1,ranking:'1',event_date:null}]}],
 ['Protracker/Other/dated.mod',2108,{id:7,title:'Dated Event Song',authors:['Other'],groups:[],tags:[],competitions:[{id:402,party_id:7001,party:'Event Without Year',name:'Music',position:1,ranking:'1',event_date:'2024-07'}]}],
 ['Protracker/Other/plain.mod',2108],
 ...Array.from({length:105},(_,i)=>[`Protracker/Extra/song-${i}.mod`,2108,{id:1000+i,title:`Extra ${i}`,authors:['Extra'],groups:[],tags:[],competitions:[{id:1000+i,party_id:10000+i,party:`Event 1980 ${String(i).padStart(3,'0')}`,name:'Music',position:1,ranking:'1',event_date:'1980'}]}]),
 ...[1981,1991,2001,2011,2021,2022,2023,2024].flatMap((year,i)=>Array.from({length:6},(_,j)=>[`Protracker/Featured/event-${i}-song-${j}.mod`,2108,{id:30000+i*6+j,title:`Featured ${i} ${j}`,authors:['Featured'],groups:[],tags:[],competitions:[{id:20000+i,party_id:20000+i,party:`Featured Event ${year}`,name:'Music',position:j+1,ranking:String(j+1),event_date:String(year)}]}]))
],modarchive:{version:2,records:{
 'Protracker/Other/second.mod':{id:1,size:2108,title:'Other Song',genre:'Electronic - Drum & Bass',md5:'a'.repeat(32)},
 'Protracker/Virgill/that meme again.mod':{id:2,size:2108,title:'That Meme Again',genre:'Electronic - Drum & Bass',md5:'b'.repeat(32)}
}}};
const mod=Buffer.alloc(1084+1024);mod.write('M.K.',1080);mod[950]=1;mod[1084+63*16+2]=15;
async function rotationChecks(browser,url,errors,phone){
 const page=await browser.newPage({timezoneId:'UTC',viewport:phone?{width:390,height:844}:{width:1440,height:900},hasTouch:phone,isMobile:phone});page.on('pageerror',e=>errors.push(e.message));
 await page.clock.install({time:new Date('2026-12-19T23:59:55Z')});
 await page.route('**/data/index.json',r=>r.fulfill({json:fixture}));await page.route('**/data/composers.json',r=>r.fulfill({status:404,body:''}));
 const ids=()=>page.locator('.chart-shelf [data-chart-event]').evaluateAll(els=>els.map(el=>Number(el.dataset.chartEvent)));
 try{
  await page.goto(url);await page.locator('.chart-shelf [data-chart-event]').first().waitFor();const before=await ids();assert.equal(before.length,7);assert.equal(new Set(before).size,7);
  const pathsByEvent=new Map();for(const row of fixture.tracks)for(const c of row[2]?.competitions||[]){if(!pathsByEvent.has(c.party_id))pathsByEvent.set(c.party_id,new Set());pathsByEvent.get(c.party_id).add(row[0]);}assert(before.every(id=>pathsByEvent.get(id).size>=6));
  assert.match(await page.locator('.chart-shelf [data-chart-event]').first().locator('.shelf-sub').last().innerText(),/6 modules/);assert.match(await page.locator('.chart-shelf [data-chart-event]').first().getAttribute('aria-label'),/6 modules/);assert(await page.locator('.chart-shelf .shelf-sub').last().evaluate(el=>el.scrollWidth<=el.clientWidth));
  const yearByEvent=new Map(fixture.tracks.flatMap(row=>(row[2]?.competitions||[]).map(c=>[c.party_id,c.event_date?Number(c.event_date.slice(0,4)):null])));
  assert(before.some(id=>Math.floor(yearByEvent.get(id)/10)===198));assert(before.some(id=>Math.floor(yearByEvent.get(id)/10)===202));
  const first=page.locator('.chart-shelf [data-chart-event]').first(),title=await first.locator('.shelf-title').innerText();await first.click();assert.equal(await page.locator('.composer-name').innerText(),title);await page.click('#back');assert.deepEqual(await ids(),before);
  const focused=page.locator('.chart-shelf [data-chart-event]').first();await focused.focus();assert(await focused.evaluate(el=>document.activeElement===el));await page.clock.fastForward(7000);
  assert.deepEqual(await ids(),before);assert(await focused.evaluate(el=>document.activeElement===el),'midnight must not remove a focused card');
  await page.locator('ion-searchbar input').focus();await page.clock.fastForward(100);await page.waitForFunction(old=>{const current=[...document.querySelectorAll('.chart-shelf [data-chart-event]')].map(el=>Number(el.dataset.chartEvent));return current.length===7&&current.some((id,i)=>id!==old[i]);},before);
  const next=await ids();assert.notDeepEqual([...next].sort((a,b)=>a-b),[...before].sort((a,b)=>a-b));assert(await page.locator('ion-searchbar input').evaluate(el=>document.activeElement===el));
  await page.reload();await page.locator('.chart-shelf [data-chart-event]').first().waitFor();assert.deepEqual(await ids(),next);
  await page.clock.setSystemTime(new Date('2026-12-21T12:00:00Z'));await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await page.waitForFunction(old=>{const current=[...document.querySelectorAll('.chart-shelf [data-chart-event]')].map(el=>Number(el.dataset.chartEvent));return current.length===7&&current.some((id,i)=>id!==old[i]);},next);
 }finally{await page.close();}
}
async function modArchiveChecks(browser,url,errors,phone){
 const page=await browser.newPage({viewport:phone?{width:320,height:700}:{width:1440,height:900},hasTouch:phone,isMobile:phone});
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('https://api.modarchive.org/**',route=>route.fulfill({status:503,headers:{'Access-Control-Allow-Origin':'*'},body:''}));
 await page.route('https://ftp.modland.com/**',route=>route.fulfill({status:503,headers:{'Access-Control-Allow-Origin':'*'},body:''}));
 const first='Protracker/Archive/old filename.mod',both='Protracker/Archive/both.mod',blank='Protracker/Archive/blank.mod',unsafe='Protracker/Archive/unsafe.mod',stale='Protracker/Archive/stale.mod';
 const attack='<img src=x onerror="window.injected=1">',longGenre='longgenre'.repeat(28);
 const record=(id,title,genre,size=2108)=>({id,size,title,genre,md5:'a'.repeat(32)});
 const index={tracks:[[first,2108],[both,2108,{id:77,title:'DemoZoo preferred',authors:['Author'],groups:[],tags:[]}],[blank,2108],[unsafe,2108],[stale,2108]],modarchive:{version:2,records:{
  [first]:record(101,'Archive title','Chiptune'),[both]:record(102,'Other title','Chiptune'),
  [blank]:record(103,'',''),[unsafe]:record(104,attack,longGenre),[stale]:record(105,'Stale title','Stale genre',2000)
 }}};
 try{
  await page.route('**/data/index.json',route=>route.fulfill({json:index}));
  await page.route('**/data/composers.json',route=>route.fulfill({status:404,body:''}));
  await page.route('https://modland.com/pub/modules/**',route=>route.fulfill({status:404}));
  await page.goto(url);await page.locator('.home').waitFor();
  await page.locator('ion-searchbar input').fill('Chiptune');
  await page.waitForFunction(()=>document.querySelectorAll('#view [data-track]').length===2);
  assert.deepEqual(await page.locator('#view [data-track] h2').allTextContents(),['Archive title','DemoZoo preferred']);
  await page.locator('ion-searchbar input').fill('#Chiptune');
  const chip=page.locator('#view [data-open-tag="tag:chiptune"]');
  await chip.waitFor();assert.equal(await page.locator('#view [data-track]').count(),2);
  assert(await chip.isVisible());assert.match(await chip.getAttribute('role'),/button/);
  if(phone)await chip.tap();else{await chip.focus();assert(await chip.evaluate(el=>document.activeElement===el));await page.keyboard.press('Enter');}
  assert.equal(await page.locator('.composer-name').innerText(),'Chiptune');
  assert.match(await page.locator('.composer-meta').innerText(),/Style · 2 modules/);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.goto(url+'#/track/'+first.split('/').map(encodeURIComponent).join('/'));
  await page.locator('[data-track-play]').waitFor();assert.equal(await page.locator('.composer-name').innerText(),'Archive title');
  const detail=page.locator('.track-info');
  assert.equal(await detail.getByRole('link',{name:'View on The Mod Archive (opens in a new tab)'}).getAttribute('href'),'https://modarchive.org/index.php?request=view_by_moduleid&query=101');
  assert(await page.locator('[data-open-tag="tag:chiptune"]').isVisible());
  await page.goto(url+'#/track/'+blank.split('/').map(encodeURIComponent).join('/'));
  await page.locator('[data-track-play]').waitFor();assert.equal(await page.locator('.composer-name').innerText(),'blank');assert.equal(await page.locator('.np-tags [data-open-tag]').count(),0);
  await page.goto(url+'#/track/'+stale.split('/').map(encodeURIComponent).join('/'));
  await page.locator('[data-track-play]').waitFor();assert.equal(await page.locator('.composer-name').innerText(),'stale');assert.equal(await page.getByRole('link',{name:'View on The Mod Archive (opens in a new tab)'}).count(),0);
  await page.goto(url+'#/track/'+unsafe.split('/').map(encodeURIComponent).join('/'));
  await page.locator('[data-track-play]').waitFor();assert.equal(await page.locator('.composer-name').innerText(),attack);
  assert.equal(await page.locator('.composer-head img[src="x"]').count(),0);assert.equal(await page.evaluate(()=>window.injected),undefined);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }finally{await page.close();}
}
// Imported and curated equivalents share one chip, count and browse page.
async function mergedTagChecks(browser,url,errors,phone){
 const page=await browser.newPage({viewport:phone?{width:320,height:700}:{width:1440,height:900},hasTouch:phone,isMobile:phone});
 page.on('pageerror',error=>errors.push(error.message));
 const imported='Protracker/Merge/imported.mod',curated='Protracker/Merge/curated.mod',both='Protracker/Merge/both.mod',removed='Protracker/Merge/removed.mod';
 const record=id=>({id,size:2108,title:'',genre:'Pop - Synth',md5:'a'.repeat(32)});
 const index={tracks:[[imported,2108],[curated,2108],[both,2108],[removed,2108]],modarchive:{version:2,records:{[imported]:record(1),[both]:record(2),[removed]:record(3)}}};
 const choices={v:1,tunes:{[curated]:{'0':['synthpop']},[both]:{'0':['synthpop']},[removed]:{'0':['dark']}},removed:{[curated]:{'0':[]},[both]:{'0':[]},[removed]:{'0':['synthpop']}}};
 try{
  await page.route('**/data/index.json',route=>route.fulfill({json:index}));
  await page.route('**/data/tags-index.json',route=>route.fulfill({json:choices}));
  await page.route('**/data/composers.json',route=>route.fulfill({status:404,body:''}));
  await page.goto(url);await page.locator('.home').waitFor();
  await page.locator('ion-searchbar input').fill('#Synthpop');
  const chip=page.locator('#view [data-open-tag="tag:synthpop"]');await chip.waitFor();
  assert.equal(await chip.count(),1);assert.match(await chip.innerText(),/3/);
  await page.waitForFunction(()=>document.querySelectorAll('#view [data-track]').length===3);
  assert.equal(await page.locator('#view [data-open-tag^="genre:"]').count(),0);
  if(phone)await chip.tap();else{await chip.focus();await page.keyboard.press('Enter');}
  assert.equal(await page.locator('.composer-name').innerText(),'Synthpop');
  assert.match(await page.locator('.composer-meta').innerText(),/Style · 3 modules/);
  assert.equal(await page.locator('#view [data-track]').count(),3);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.click('ion-tab-button[tab="home"]');await page.locator('ion-searchbar input').fill('#Pop - Synth');
  await page.locator('#view [data-open-tag="tag:synthpop"]').waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('#view [data-track]').length===3);
  assert.equal(await page.locator('#view [data-open-tag]').count(),1);
  await page.locator('ion-searchbar input').fill('Pop - Synth');
  await page.waitForFunction(()=>document.querySelectorAll('#view [data-track]').length===2);
  await page.goto(url+'#/track/'+removed.split('/').map(encodeURIComponent).join('/'));
  await page.locator('[data-track-play]').waitFor();
  assert.equal(await page.locator('.composer-head [data-open-tag="tag:synthpop"]').count(),0);
  assert(await page.locator('.composer-head [data-open-tag="tag:dark"]').isVisible());
 }finally{await page.close();}
}
// Unknown source categories use the regular Style section and tag pages.
async function unknownStyleChecks(browser,url,errors,phone){
 const page=await browser.newPage({viewport:phone?{width:320,height:700}:{width:1440,height:900},hasTouch:phone,isMobile:phone});
 page.on('pageerror',error=>errors.push(error.message));
 const other='Protracker/Unknown/other.mod',future='Protracker/Unknown/future.mod',known='Protracker/Unknown/known.mod';
 const record=(id,genre)=>({id,size:2108,title:'',genre,md5:'a'.repeat(32)});
 const index={tracks:[[other,2108],[future,2108],[known,2108]],modarchive:{version:2,records:{[other]:record(1,'Other'),[future]:record(2,'Future Style'),[known]:record(3,'Chiptune')}}};
 try{
  await page.route('**/data/index.json',route=>route.fulfill({json:index}));
  await page.route('**/data/tags-index.json',route=>route.fulfill({json:{v:1,tunes:{[future]:{'0':['dark']}},removed:{[future]:{'0':[]}}}}));
  await page.route('**/data/composers.json',route=>route.fulfill({status:404,body:''}));
  await page.goto(url);await page.locator('.home').waitFor();await page.locator('[data-all-tags]').click();
  const headings=await page.locator('#view h2.sound-section').allTextContents();
  assert.deepEqual(headings,['Style','Mood','Use','Sound']);
  assert.doesNotMatch(await page.locator('#view').innerText(),/Mod Archive genres/);
  const style=page.locator('#view h2.sound-section').filter({hasText:'Style'}).locator('xpath=following-sibling::*[1]');
  assert.equal(await style.locator('[data-open-tag="genre:Other"]').count(),1);
  assert.equal(await style.locator('[data-open-tag="genre:Future Style"]').count(),1);
  assert.equal(await style.locator('[data-open-tag="tag:chiptune"]').count(),1);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  for(const [id,label] of [['genre:Other','Other'],['genre:Future Style','Future Style']]){
   const chip=page.locator('#view [data-open-tag]').filter({hasText:label}).filter({has:page.locator('span.tag-count')});
   assert.equal(await chip.getAttribute('data-open-tag'),id);assert.equal(await chip.getAttribute('role'),'button');
   if(phone)await chip.tap();else{await chip.focus();await page.keyboard.press('Enter');}
   assert.equal(await page.locator('.composer-name').innerText(),label);
   assert.match(await page.locator('.composer-meta').innerText(),/Style · 1 module/);
   assert.equal(await page.locator('#view [data-track]').count(),1);await page.click('#back');
  }
  await page.click('ion-tab-button[tab="home"]');await page.locator('ion-searchbar input').fill('#Future Style');
  await page.locator('#view [data-open-tag="genre:Future Style"]').waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('#view [data-track]').length===1);
 }finally{await page.close();}
}
async function sizeTagChecks(browser,url,errors,phone){
 const page=await browser.newPage({viewport:phone?{width:320,height:700}:{width:1440,height:900},hasTouch:phone,isMobile:phone});
 page.on('pageerror',error=>errors.push(error.message));
 const both='Protracker/Test/both.mod',large='Protracker/Test/large.mod',equal='Protracker/Test/equal.mod',unknown='Protracker/Test/unknown.mod',bad='Protracker/Test/bad.mod';
 const index={tracks:[[both,600000],[large,650000],[equal,358400],[unknown,0],[bad,358399]],
  modarchive:{version:2,records:{[both]:{id:99,size:600000,title:'Both',genre:'Chiptune',md5:'a'.repeat(32)}}}};
 try{
  await page.route('**/data/index.json',route=>route.fulfill({json:index}));
  await page.route('**/data/composers.json',route=>route.fulfill({status:404,body:''}));
  await page.route('https://modland.com/pub/modules/**',route=>route.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*'},body:mod}));
  await page.goto(url+'#/track/'+both.split('/').map(encodeURIComponent).join('/'));
  await page.locator('[data-track-play]').waitFor();
  assert(await page.locator('.composer-head [data-open-tag="tag:chiptune"]').isVisible());
  assert(await page.locator('.composer-head [data-open-tag="size:over-350kb"]').isVisible());
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.click('ion-tab-button[tab="home"]');await page.locator('ion-searchbar input').fill('#>350kB');
  await page.waitForFunction(()=>document.querySelectorAll('#view [data-track]').length===2);
  const chip=page.locator('#view [data-open-tag="size:over-350kb"]');await chip.waitFor();
  if(phone)await chip.tap();else{await chip.focus();await page.keyboard.press('Enter');}
  assert.equal(await page.locator('.composer-name').innerText(),'>350kB');
  assert.match(await page.locator('.composer-meta').innerText(),/File size · 2 modules/);
  assert.match(await page.locator('#view').innerText(),/These modules may be too large to play on an A500 with a 512kB RAM expansion/);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator('[data-play-all]').click();await page.waitForFunction(()=>shallowmod.player.state==='playing',{timeout:30000});
  if(phone)await page.click('#mini');
  assert(await page.locator('#np-tags [data-open-tag="tag:chiptune"]').isVisible());
  assert(await page.locator('#np-tags [data-open-tag="size:over-350kb"]').isVisible());
  for(const path of [equal,unknown,bad]){
   await page.goto(url+'#/track/'+path.split('/').map(encodeURIComponent).join('/'));
   await page.locator('[data-track-play]').waitFor();
   assert.equal(await page.locator('.composer-head [data-open-tag="size:over-350kb"]').count(),0);
  }
 }finally{await page.close();}
}
async function sceneOrgChecks(browser,url,errors,phone){
 const page=await browser.newPage({viewport:phone?{width:320,height:700}:{width:1440,height:900},hasTouch:phone,isMobile:phone});
 page.on('pageerror',error=>errors.push(error.message));
 const track=fixture.tracks[1], module='/parties/2026/evoke26/tracked-music/that_meme_again.mod';
 const entry={path:track[0],size:track[1],archive:module};
 const source='/parties/2026/evoke26/info/results.txt';
 const result={...comp,id:90001,party_id:90002,ranking:'1',position:1,score:'300'};
 const index={tracks:[track],sceneorg:{version:1,sources:{
  [source]:{entries:[{...entry,result}]},
  [module.replace('.mod','.nfo')]:{entries:[{...entry,dates:['2026-08-23']}]}
 }}};
 try{
  await page.route('**/data/index.json',route=>route.fulfill({json:index}));
  await page.route('https://modland.com/pub/modules/**',route=>route.fulfill({status:404}));
  await page.route('https://ftp.modland.com/**',route=>route.fulfill({status:503,headers:{'Access-Control-Allow-Origin':'*'},body:''}));
  await page.goto(url+'#/track/'+track[0].split('/').map(encodeURIComponent).join('/'));
  await page.getByText('Needs curation · sources differ',{exact:true}).waitFor();
  const detail=page.locator('.track-info');
  assert.match(await detail.innerText(),/Released \(DemoZoo\)\s+2026-08-22/);
  assert.match(await detail.innerText(),/Released \(Scene.org\)\s+2026-08-23/);
  assert.match(await detail.innerText(),/Competition \(DemoZoo\)\s+.*2nd/);
  assert.match(await detail.innerText(),/Competition \(Scene.org\)\s+.*1st/);
  assert.equal(await detail.getByRole('link',{name:'Scene.org source'}).last().getAttribute('href'),
    'https://files.scene.org/view'+source);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const chart=detail.getByRole('button',{name:'Chart'});
  if(phone)await chart.tap();else{await chart.focus();await page.keyboard.press('Enter');}
  await page.locator('.chart-rank').waitFor();
  assert.equal(await page.locator('.chart-rank').innerText(),'2nd');
 }finally{await page.close();}
}
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`,browser=await chromium.launch({executablePath:executable,headless:true,args:['--autoplay-policy=no-user-gesture-required']}),errors=[];
 try{for(const phone of [true,false]){
  const page=await browser.newPage({viewport:phone?{width:320,height:700}:{width:1440,height:900},hasTouch:phone,isMobile:phone});page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/data/index.json',r=>r.fulfill({json:fixture}));await page.route('**/data/composers.json',r=>r.fulfill({status:404,body:''}));
  await page.route('https://modland.com/pub/modules/**',r=>{const range=r.request().headers().range,headers={'Access-Control-Allow-Origin':'*','Access-Control-Expose-Headers':'Content-Range'};return r.fulfill(range?{status:206,headers:{...headers,'Content-Range':`bytes 0-1083/${mod.length}`},body:mod.subarray(0,1084)}:{status:200,headers,body:mod});});
  await page.goto(url);await page.waitForSelector('.home');assert.equal(await page.locator('.chart-shelf [data-chart-event]').count(),7);assert.equal(await page.getByRole('heading',{name:'Competitions',exact:true}).count(),1);assert(await page.locator('[data-all-tags]').isVisible());assert(await page.locator('[data-all-events]').isVisible());
  const placement=await page.locator('.chart-heading').evaluate(el=>{const heading=el.querySelector('h2').getBoundingClientRect(),action=el.querySelector('[data-all-events]').getBoundingClientRect();return {gap:action.left-heading.right,centerOffset:Math.abs((heading.top+heading.bottom-action.top-action.bottom)/2)};});assert(placement.gap>=0&&placement.gap<=24);assert(placement.centerOffset<2);
  assert.equal(await page.locator('[data-open-tag^="event:"],[data-open-tag^="competition:"],[data-open-tag^="placing:"]').count(),0);
  const firstCard=page.locator('.chart-shelf [data-chart-event]').first(),firstEvent=await firstCard.locator('.shelf-title').innerText();await firstCard.click();assert.equal(await page.locator('.composer-name').innerText(),firstEvent);await page.click('#back');
  await page.locator('ion-searchbar input').fill('that meme again');await page.waitForFunction(()=>document.querySelector('[data-track] h2')?.textContent==='That Meme Again');
  assert.match(await page.locator('[data-track]').first().innerText(),/2026-08-22/);assert.equal(await page.locator('[data-track] img').count(),0);assert.equal(await page.locator('[data-search-composer]').innerText(),'Virgill / Alcatraz ^ Haujobb');assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator('[data-menu]').first().click();await page.locator('ion-action-sheet').last().getByText('Song info',{exact:true}).click();await page.locator('[data-track-play]').waitFor();
  assert.match(await page.locator('#view').innerText(),/Evoke 2026 · Tracked Music – Head-Noddin‘ Beats · 2nd/);assert.match(await page.locator('#view').innerText(),/2026-08-22/);assert.doesNotMatch(await page.locator('#view').innerText(),/Demozoo/);assert.equal(await page.locator('.composer-head img[src="x"]').count(),0);assert.equal(await page.locator('.composer-head [data-open-tag^="event:"]').count(),0);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator('[data-chart-competition="21147"]').click();assert.equal(await page.locator('.composer-name').innerText(),comp.name);assert.match(await page.locator('.composer-meta').innerText(),/Evoke 2026 · 3 modules/);assert.match(await page.locator('#view').innerText(),/placings are not renumbered/);
  assert.deepEqual(await page.locator('#view [data-track] h2').allTextContents(),['That Meme Again','Other Song','No Placing']);assert.deepEqual(await page.locator('#view .chart-rank').allTextContents(),['2nd','3rd','—']);assert.equal(await page.locator('#view .chart-rank').last().getAttribute('aria-label'),'No recorded placing');assert.equal(await page.evaluate(()=>shallowmod.player.current),null);
  await page.screenshot({path:phone?'/tmp/shallowmod-chart-phone.png':'/tmp/shallowmod-chart-desktop.png'});
  await page.locator('#view [data-menu]').first().click();const sheet=page.locator('ion-action-sheet:visible').last();await sheet.waitFor();const dismissed=sheet.evaluate(el=>el.onDidDismiss());await sheet.getByText('Cancel',{exact:true}).click();await dismissed;assert.equal(await page.evaluate(()=>shallowmod.player.current),null);
  await page.locator('[data-play-all]').click();await page.waitForFunction(()=>shallowmod.player.state==='playing',{timeout:30000});assert.deepEqual(await page.evaluate(()=>shallowmod.player.queue.map(t=>t.path)),['Protracker/Virgill/that meme again.mod','Protracker/Other/second.mod','Protracker/Other/unranked.mod']);
  await page.locator('#view [data-chart-event="5429"]').click();assert.equal(await page.locator('.composer-name').innerText(),'Evoke 2026');assert.equal(await page.locator('#view [data-chart-competition]').count(),1);await page.click('#back');assert.equal(await page.locator('.composer-name').innerText(),comp.name);await page.click('#back');assert.equal(await page.locator('.composer-name').innerText(),'That Meme Again');
  if(phone)await page.click('#mini');assert(await page.locator('#np-tags [data-open-tag="tag:drum-and-bass"]').isVisible());assert.equal(await page.locator('#np-tags [data-open-tag^="event:"],#np-tags [data-open-tag^="competition:"],#np-tags [data-open-tag^="placing:"]').count(),0);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator('#np-tags [data-open-tag="tag:drum-and-bass"]').click();await page.waitForFunction(()=>document.querySelector('.composer-name')?.textContent==='Drum & Bass');assert.equal(await page.locator('#view [data-track]').count(),2);assert.equal(await page.evaluate(()=>shallowmod.player.state),'playing');await page.click('#back');
  await page.click('ion-tab-button[tab="home"]');await page.locator('ion-searchbar input').fill('#Drum & Bass');await page.waitForFunction(()=>document.querySelectorAll('#view [data-track]').length===2);assert.equal(await page.locator('#view [data-open-tag^="competition:"]').count(),0);await page.locator('#view [data-open-tag="tag:drum-and-bass"]').click();assert.equal(await page.locator('.composer-name').innerText(),'Drum & Bass');await page.click('#back');assert.equal(await page.locator('ion-searchbar input').inputValue(),'#Drum & Bass');
  await page.click('ion-tab-button[tab="home"]');await page.locator('[data-all-tags]').click();assert.equal(await page.locator('#title').innerText(),'Tags');assert.equal(await page.locator('#view [data-open-tag^="event:"],#view [data-open-tag^="competition:"],#view [data-open-tag^="placing:"]').count(),0);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.click('#back');
  await page.locator('ion-searchbar input').fill('Evoke 2026');await page.waitForFunction(()=>document.querySelectorAll('#view [data-track]').length===3);assert.equal(await page.locator('#view [data-open-tag^="event:"]').count(),0);await page.click('ion-tab-button[tab="home"]');
  await page.locator('ion-searchbar input').fill('#uk-garage');await page.getByText(/No tag matches/).waitFor();assert.equal(await page.locator('#view [data-open-tag^="tag:"]').count(),0);await page.click('ion-tab-button[tab="home"]');
  await page.locator('ion-searchbar input').fill('#Evoke');await page.getByText(/No tag matches/).waitFor();await page.click('ion-tab-button[tab="home"]');
  if(phone)await page.locator('[data-all-events]').tap();else{const action=page.locator('[data-all-events] button');await action.focus();assert(await action.evaluate(el=>el.getRootNode().activeElement===el));await page.keyboard.press('Enter');}assert.equal(await page.locator('#title').innerText(),'Competitions');
  const decade=()=>page.locator('[data-event-decade="2020"]'),year=()=>page.locator('[data-event-year="2026"]');
  assert.equal(await decade().getAttribute('aria-expanded'),'false');assert.equal(await page.locator('#event-decade-2020').getAttribute('hidden'),'');assert.equal(await page.locator('#event-results [data-chart-event]').count(),0);
  assert.equal(await page.getByRole('button',{name:/2020s/,expanded:false}).count(),1);
  if(phone)await decade().tap();else{await decade().focus();await page.keyboard.press('Enter');await page.waitForFunction(()=>document.activeElement===document.querySelector('[data-event-decade="2020"]'));assert(await decade().evaluate(el=>document.activeElement===el));assert.notEqual(await decade().evaluate(el=>getComputedStyle(el).outlineStyle),'none');}
  assert.equal(await decade().getAttribute('aria-expanded'),'true');assert.equal(await year().getAttribute('aria-expanded'),'false');assert.equal(await page.locator('[data-event-year="2025"]').count(),1);
  if(phone)await year().tap();else{await year().focus();await page.keyboard.press('Space');await page.waitForFunction(()=>document.activeElement===document.querySelector('[data-event-year="2026"]'));assert(await year().evaluate(el=>document.activeElement===el));assert.notEqual(await year().evaluate(el=>getComputedStyle(el).outlineStyle),'none');}
  assert.equal(await year().getAttribute('aria-expanded'),'true');assert(await page.locator('#event-results [data-chart-event="5429"]').isVisible());assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:phone?'/tmp/shallowmod-event-years-phone.png':'/tmp/shallowmod-event-years-desktop.png'});
  await page.locator('#event-results [data-chart-event="5429"]').click();assert.equal(await page.locator('.composer-name').innerText(),'Evoke 2026');await page.locator('#view [data-chart-competition="21147"]').click();assert.equal(await page.locator('#view [data-track]').count(),3);await page.click('#back');await page.click('#back');
  assert.equal(await decade().getAttribute('aria-expanded'),'true');assert.equal(await year().getAttribute('aria-expanded'),'true');assert(await page.locator('#event-results [data-chart-event="5429"]').isVisible());
  await year().click();assert.equal(await year().getAttribute('aria-expanded'),'false');assert.equal(await page.locator('#event-results [data-chart-event="5429"]').count(),0);await year().click();await decade().click();assert.equal(await decade().getAttribute('aria-expanded'),'false');await decade().click();assert.equal(await year().getAttribute('aria-expanded'),'true');
  await page.locator('[data-event-decade="unknown"]').click();assert(await page.locator('#event-results [data-chart-event="7000"]').isVisible());await page.locator('#event-results [data-chart-event="7000"]').click();assert.equal(await page.locator('.composer-name').innerText(),'Yearless 2026');await page.click('#back');assert.equal(await page.locator('[data-event-decade="unknown"]').getAttribute('aria-expanded'),'true');await page.locator('[data-event-decade="unknown"]').click();
  if(!phone){await decade().click();await page.locator('[data-event-decade="1980"]').click();await page.locator('[data-event-year="1980"]').click();assert.equal(await page.locator('#event-results [data-chart-event]').count(),100);assert.equal(await page.locator('#infinite').evaluate(el=>el.disabled),false);await page.locator('#infinite').evaluate(el=>el.dispatchEvent(new CustomEvent('ionInfinite',{bubbles:true})));assert.equal(await page.locator('#event-results [data-chart-event]').count(),105);}
  await page.locator('#event-search input').fill('Evoke');await page.waitForFunction(()=>document.querySelectorAll('#event-results [data-chart-event]').length===1);assert(await page.locator('#event-results [data-chart-event="5429"]').isVisible());
  if(!phone){const button=page.locator('#event-results [data-chart-event="5429"] button');await button.focus();assert(await button.evaluate(el=>el.getRootNode().activeElement===el));await page.keyboard.press('Enter');}else await page.locator('#event-results [data-chart-event="5429"]').tap();
  assert.equal(await page.locator('.composer-name').innerText(),'Evoke 2026');await page.locator('#view [data-chart-competition="21147"]').click();assert.equal(await page.locator('#view [data-track]').count(),3);await page.click('#back');await page.click('#back');assert.equal(await page.locator('#event-search input').inputValue(),'Evoke');
  await page.locator('#event-search input').fill('not-an-event');await page.getByText(/No events match/).waitFor();await page.locator('#event-search input').fill('2024');await page.locator('#event-results [data-chart-event="7001"]').waitFor();await page.locator('#event-search input').fill('Other Event');await page.locator('#event-results [data-chart-event="6000"]').waitFor();await page.locator('#event-results [data-chart-event="6000"]').click();await page.locator('#view [data-chart-competition="31147"]').click();assert.equal(await page.locator('.composer-name').innerText(),comp.name);assert.equal(await page.locator('#view [data-track]').count(),1);assert.equal(await page.locator('#view .chart-rank').innerText(),'1st');
  await page.close();
 }
 const empty=await browser.newPage({viewport:{width:390,height:844}});empty.on('pageerror',e=>errors.push(e.message));await empty.route('**/data/index.json',r=>r.fulfill({json:{tracks:[['Protracker/Other/plain.mod',2108]]}}));await empty.goto(url);await empty.waitForSelector('.home');assert.equal(await empty.locator('[data-all-events]').count(),0);assert.equal(await empty.locator('[data-all-tags]').count(),0);await empty.close();
 const threshold=fixture.tracks.filter(row=>row[2]?.competitions?.[0]?.party_id===20000);
 for(const count of [5,6]){
  const small=await browser.newPage({viewport:{width:390,height:844}});small.on('pageerror',e=>errors.push(e.message));await small.route('**/data/index.json',r=>r.fulfill({json:{tracks:threshold.slice(0,count)}}));await small.goto(url);await small.waitForSelector('.home');
  assert.equal(await small.locator('.chart-shelf [data-chart-event]').count(),count===6?1:0);assert(await small.locator('[data-all-events]').isVisible());
  await small.locator('[data-all-events]').click();await small.locator('[data-event-decade="1980"]').click();await small.locator('[data-event-year="1981"]').click();assert(await small.locator('#event-results [data-chart-event="20000"]').isVisible());await small.close();
 }
 await modArchiveChecks(browser,url,errors,true);await modArchiveChecks(browser,url,errors,false);
 await mergedTagChecks(browser,url,errors,true);await mergedTagChecks(browser,url,errors,false);
 await unknownStyleChecks(browser,url,errors,true);await unknownStyleChecks(browser,url,errors,false);
 await sizeTagChecks(browser,url,errors,true);await sizeTagChecks(browser,url,errors,false);
 await sceneOrgChecks(browser,url,errors,true);await sceneOrgChecks(browser,url,errors,false);
 await rotationChecks(browser,url,errors,true);await rotationChecks(browser,url,errors,false);
 assert.deepEqual(errors,[]);console.log('Daily competitions, source metadata, genres, playback, keyboard and navigation passed on phone and desktop.');
 }finally{await browser.close();server.closeAllConnections();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;server.closeAllConnections();server.close();});
