// Opt-in smoke test: creates, merges and deletes a test vault in the live project.
const {chromium}=require('playwright-core');
const {existsSync,readFileSync}=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
if(process.env.SHALLOWMOD_LIVE_SYNC_TEST!=='1')throw Error('This test writes and deletes a live test vault; set SHALLOWMOD_LIVE_SYNC_TEST=1 to run it.');
const browserPath=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if(!browserPath)throw Error('Set CHROME_PATH to a Chrome or Chromium executable.');
const url=process.env.SHALLOWMOD_LIVE_URL||'https://mod.extend.fi/';
const override=process.env.SHALLOWMOD_LIVE_CONFIG_OVERRIDE==='1' ? readFileSync(path.resolve(__dirname,'../js/sync-config.js'),'utf8') : null;
const a='Protracker/4-Mat/06-11-90 crosswind.mod', b='Protracker/4-Mat/1978.mod';
async function main(){
 const browser=await chromium.launch({executablePath:browserPath,headless:process.env.SHALLOWMOD_LIVE_HEADFUL!=='1'});let first,second,created=false;const requests=[],failures=[],errors=[];
 async function device(seed){
  const context=await browser.newContext({viewport:{width:1280,height:800}});
  if(override)await context.route('**/js/sync-config.js',r=>r.fulfill({status:200,contentType:'text/javascript',body:override}));
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{const u=new URL(r.url());if((u.hostname.includes('firebaseappcheck')||u.hostname.includes('firestore'))&&r.status()>=400&&r.status()!==404)failures.push(`${u.hostname}${u.pathname}: HTTP ${r.status()}`);});
  page.on('request',r=>{if(new URL(r.url()).hostname==='firestore.googleapis.com')requests.push({method:r.method(),url:r.url(),body:r.postData(),headers:r.headers()});});
  await page.addInitScript(seed=>{for(const [key,value] of Object.entries(seed))localStorage.setItem('shallowmod.'+key,JSON.stringify(value));},seed);
  await page.goto(url);await page.waitForSelector('.home .chips',{timeout:30000});return {page,context};
 }
 async function status(page){
  await page.waitForFunction(()=>['synced','error'].includes(shallowmod.sync.status),null,{timeout:60000});
  const result=await page.evaluate(()=>({status:shallowmod.sync.status,error:shallowmod.sync.error}));
  assert.equal(result.status,'synced',`${result.error}; service responses: ${failures.join(', ')}`);
 }
 try{
  first=await device({favorites:[a],playlists:[{id:'live-check-a',name:'Live check A',items:[a]}]});
  await first.page.click('ion-tab-button[tab=settings]');await first.page.click('[data-settings="Playlist cloud sync"]');created=true;await first.page.click('#sync-on');await status(first.page);
  const key=await first.page.evaluate(()=>shallowmod.sync.key);
  second=await device({favorites:[b],playlists:[{id:'live-check-b',name:'Live check B',items:[b]}]});
  await second.page.evaluate(key=>shallowmod.sync.useKey(key),key);await status(second.page);
  await first.page.evaluate(()=>shallowmod.sync.syncNow());await status(first.page);
  for(const {page} of [first,second])assert.deepEqual(new Set(await page.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.favorites')))),new Set([a,b]));
  const get=requests.find(r=>r.method==='GET'&&r.url.includes('/vaults2/'));assert(get,'No vault request captured');
  const token=get.headers['x-firebase-appcheck'];assert(token,'Firestore request did not include App Check');
  assert(!requests.some(r=>r.body?.includes('Live check')||r.body?.includes('Protracker')),'Plaintext was sent to Firestore');
  assert(!requests.some(r=>r.url.includes(key)),'Sync key was sent in a URL');
  const security=await first.page.evaluate(async({doc,token})=>{
    const h={'X-Firebase-AppCheck':token};const collection=doc.slice(0,doc.indexOf('/vaults2/'))+'/vaults2'+new URL(doc).search;
    return {list:(await fetch(collection,{headers:h})).status,delete:(await fetch(doc,{method:'DELETE',headers:h})).status};
  },{doc:get.url,token});
  assert.equal(security.list,403,'Listing must be forbidden');assert.equal(security.delete,403,'Unproven deletion must be forbidden');
  if(process.env.SHALLOWMOD_EXPECT_APPCHECK==='1'){
    const without=await first.page.evaluate(async doc=>(await fetch(doc,{cache:'no-store'})).status,get.url);
    assert.equal(without,403,'Firestore must reject requests without App Check');
  }
  await second.context.close();second=null;
  await first.page.evaluate(()=>shallowmod.sync.deleteRemote());created=false;
  const after=await first.page.evaluate(async({doc,token})=>(await fetch(doc,{headers:{'X-Firebase-AppCheck':token}})).status,{doc:get.url,token});
  assert.equal(after,404,'The live test vault must be deleted');
  assert.deepEqual(errors,[]);console.log('Live App Check, two-device encrypted sync, denied unauthorised operations and test-vault deletion passed.');
 } finally{
  if(second)await second.context.close();
  if(created&&first){try{if(await first.page.evaluate(()=>shallowmod.sync.hasKey)){await first.page.evaluate(()=>shallowmod.sync.deleteRemote());console.log('Cleaned up live test vault.');}}catch(e){console.error('Could not delete the live test vault:',e.message);}}
  if(first)await first.context.close();await browser.close();
 }
}
main().catch(e=>{console.error(e);process.exitCode=1});
