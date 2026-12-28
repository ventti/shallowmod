// Exercise daily incremental sample synchronization against a local static site.
const {chromium}=require('playwright-core');
const {existsSync,createReadStream}=require('node:fs');
const crypto=require('node:crypto'), http=require('node:http'), path=require('node:path'), assert=require('node:assert/strict');
const executable=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if(!executable)throw Error('Set CHROME_PATH to a Chrome or Chromium executable.');
const root=path.resolve(process.env.SHALLOWMOD_WEB_ROOT||path.join(__dirname,'..'));
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const DAY=86400000, A='Protracker/A/a.mod', B='Protracker/B/b.mod', C='Protracker/C/café.mod';
const sample=()=>({version:2,format:'shallowmod-sample-index',coverage:{parsed:3,missing:2},hashes:['a'.repeat(64),'b'.repeat(64)],songs:[
  [A,100,'1'.repeat(32),'old drums',[0],[0,0,4]],
  [B,200,'2'.repeat(32),'shared bass',[0,1],[0,0,4,1,1,6]],
  [C,300,'3'.repeat(32),'third voice',[1],[0,1,6]]],skipped:[]});
let fixture, counts, failManifest=false, badChunk=false, missingChunk=false, holdChunks=false, held=[], holdManifest=false, streamManifest=false;
function resetCounts(){counts={manifest:0,full:0,chunks:[],labelManifest:0,labelFull:0,labelChunks:[],other:[]};}
const server=http.createServer((req,res)=>{
  const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  if(name==='/test.html'){res.setHeader('Content-Type','text/html');return res.end('<!doctype html><title>Sample database test</title>');}
  if(name==='/data/sample-label-manifest.json') {
    counts.labelManifest++;if(failManifest)return res.writeHead(503).end('offline');
    res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(fixture.labels.manifest));
  }
  if(name==='/data/sample-label-index.json') {counts.labelFull++;res.setHeader('Content-Type','application/json');return res.end(fixture.labels.full);}
  if(name.startsWith('/data/sample-label-chunks/')) {
    counts.labelChunks.push(name);
    if(missingChunk)return res.writeHead(404).end('missing');
    const content=fixture.labels.files[name.split('/').pop()];if(!content)return res.writeHead(404).end();
    res.setHeader('Content-Type','application/json');return res.end(badChunk?'{}':content);
  }
  if(name==='/data/sample-manifest.json') {counts.manifest++;if(failManifest)return res.writeHead(503).end('offline');res.setHeader('Content-Type','application/json');
    if(holdManifest){res.write('{');setTimeout(()=>res.end('}'),500);return;}
    if(streamManifest){const body=JSON.stringify(fixture.manifest),size=Math.ceil(body.length/5);let offset=0;const send=()=>{if(res.destroyed)return;res.write(body.slice(offset,offset+size));offset+=size;if(offset<body.length)setTimeout(send,50);else res.end();};send();return;}
    return res.end(JSON.stringify(fixture.manifest));}
  if(name==='/data/sample-index.json') {counts.full++;res.setHeader('Content-Type','application/json');return res.end(fixture.full);}
  if(name.startsWith('/data/sample-chunks/')) {
    counts.chunks.push(name);const send=()=>{
      if(missingChunk)return res.writeHead(404).end('missing');
      const content=fixture.files[name.split('/').pop()];if(!content)return res.writeHead(404).end();
      res.setHeader('Content-Type','application/json');res.end(badChunk?'{}':content);
    };
    if(holdChunks){held.push(send);const release=()=>{if(!held.length)return;const actions=held;held=[];holdChunks=false;actions.forEach(f=>f());};if(held.length===2)release();else setTimeout(release,400);}else send();return;
  }
  counts.other.push(name);
  const file=path.resolve(root,'.'+(name==='/'?'/index.html':name));
  if(!file.startsWith(root+path.sep))return res.writeHead(403).end();
  const types={'.js':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.wasm':'application/wasm'};
  res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');
  const stream=createReadStream(file);stream.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});stream.pipe(res);
});
async function main(){
  const {partitionSamples,partitionLabels,sampleBucket}=await import('../js/sample-store.js');
  assert.equal(sampleBucket(C),'81');
  assert.equal(new Set([A,B,C].map(sampleBucket)).size,3);
  function publish(data){
    const full=JSON.stringify(data), chunks=partitionSamples(data), files={}, shards={};
    for(const [key,value] of Object.entries(chunks)) {const text=JSON.stringify(value), revision=hash(text);shards[key]=revision;files[`${key}-${revision}.json`]=text;}
    const labels={version:1,format:'shallowmod-sample-label-index',coverage:data.coverage,songs:data.songs.map(row=>[row[0],row[3]])};
    const labelFull=JSON.stringify(labels),labelFiles={},labelShards={};
    for(const [key,value] of Object.entries(partitionLabels(labels))) {const text=JSON.stringify(value),revision=hash(text);labelShards[key]=revision;labelFiles[`${key}-${revision}.json`]=text;}
    fixture={full,files,manifest:{version:1,format:'shallowmod-sample-manifest',full:hash(full),coverage:data.coverage,shards},
      labels:{full:labelFull,files:labelFiles,manifest:{version:1,format:'shallowmod-sample-label-manifest',full:hash(labelFull),coverage:data.coverage,shards:labelShards}}};
  }
  let data=sample();publish(data);resetCounts();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`;
  const browser=await chromium.launch({executablePath:executable,headless:true});
  const context=await browser.newContext({serviceWorkers:'block'});
  async function setup(page,clock,timeout=20000){
    await page.goto(url+'test.html');
    await page.evaluate(async ({now,timeout})=>{
      const {createSampleLoader}=await import('./js/sample-store.js');
      const {createSampleIndex,createSampleIndexFromShards}=await import('./js/sample-worker.js');
      window.testClock=now;window.loadSamples=createSampleLoader(createSampleIndexFromShards,createSampleIndex,{clock:()=>window.testClock,timeout});
    },{now:clock,timeout});
  }
  const run=page=>page.evaluate(async()=>{
    const index=await window.loadSamples();
    return {search:index.search('drums'),newSearch:index.search('updated'),shared:index.shared('Protracker/A/a.mod'),
      coverage:index.coverage,stale:index.stale,storage:index.storage,nextCheck:index.nextCheck};
  });
  try {
    const page=await context.newPage();await setup(page,1000000000);
    let result=await run(page);
    assert.deepEqual(result.search,[A]);assert.deepEqual(result.shared.matches,[{path:B,count:1}]);
    assert.equal(result.storage,true);assert.equal(result.stale,false);
    assert.equal(counts.manifest,1);assert.equal(counts.full,1);assert.equal(counts.chunks.length,0);
    await run(page);assert.equal(counts.manifest,1,'No second check in the same day');
    // A new worker or page reads the persisted database without network traffic.
    await setup(page,1000000000+DAY-1);result=await run(page);
    assert.equal(result.storage,true);assert.equal(counts.manifest,1);assert.equal(counts.full,1);
    // A failed check keeps the old data and does not record a successful refresh.
    failManifest=true;await setup(page,1000000000+DAY+1);result=await run(page);
    assert(result.stale);assert.deepEqual(result.search,[A]);assert.equal(counts.manifest,2);
    await run(page);assert.equal(counts.manifest,2,'Failures back off in memory');
    // A stalled network response must also return the saved copy.
    failManifest=false;holdManifest=true;await setup(page,1000000000+DAY+2,100);result=await run(page);
    assert(result.stale);assert.deepEqual(result.search,[A]);holdManifest=false;
    // Update one chunk and remove another; no full index is fetched again.
    failManifest=false;data=sample();data.songs[0][3]='updated drums';data.songs.pop();data.coverage={parsed:2,missing:3};publish(data);
    await page.evaluate(()=>window.testClock+=300001);result=await run(page);
    assert(!result.stale);assert.deepEqual(result.newSearch,[A]);assert.equal(result.coverage.parsed,2);
    assert.equal(counts.full,1);assert.equal(counts.chunks.length,1);assert(counts.chunks[0].includes('/'+sampleBucket(A)+'-'));
    const stored=await page.evaluate(()=>new Promise((resolve,reject)=>{const r=indexedDB.open('shallowmod.samples');r.onsuccess=()=>{const tx=r.result.transaction('data');const keys=tx.objectStore('data').getAllKeys();keys.onsuccess=()=>resolve(keys.result);keys.onerror=()=>reject(keys.error);};r.onerror=()=>reject(r.error);}));
    assert(!stored.includes('chunk:'+sampleBucket(C)),'Deleted chunks must be removed');
    // A missing or damaged update leaves the previous snapshot intact.
    data.songs[0][3]='newer drums';publish(data);missingChunk=true;
    await setup(page,1000000000+2*DAY+300005);result=await run(page);
    assert(result.stale);assert.deepEqual(result.newSearch,[A]);missingChunk=false;
    badChunk=true;await setup(page,1000000000+2*DAY+300006);result=await run(page);
    assert(result.stale);assert.deepEqual(result.newSearch,[A]);badChunk=false;
    // Concurrent tabs may fetch the same changed chunk, but cannot mix versions.
    const other=await context.newPage();const next=1000000000+2*DAY+300007;
    await Promise.all([setup(page,next),setup(other,next)]);holdChunks=true;
    const [one,two]=await Promise.all([run(page),run(other)]);
    assert(!one.stale&&!two.stale);assert.deepEqual(one.newSearch,[]);assert.deepEqual(two.newSearch,[]);
    assert.deepEqual(one.search,[A]);assert.deepEqual(two.search,[A]);
    await setup(page,next+1);result=await run(page);assert(!result.stale);assert.deepEqual(result.newSearch,[]);
    // Corruption can be repaired from the first-download snapshot.
    await page.evaluate(bucket=>new Promise((resolve,reject)=>{const r=indexedDB.open('shallowmod.samples');r.onsuccess=()=>{const tx=r.result.transaction('data','readwrite');tx.objectStore('data').delete('chunk:'+bucket);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);};}),sampleBucket(A));
    const priorFull=counts.full;await setup(page,next+2);result=await run(page);
    assert.equal(result.storage,true);assert.equal(counts.full,priorFull+1);assert.deepEqual(result.search,[A]);
    // Existing users can still search their old combined cache while offline.
    const upgrade=await context.newPage();await upgrade.goto(url+'test.html');
    await upgrade.evaluate(async now=>{
      const {createSampleLabelLoader}=await import('./js/sample-store.js');
      const {createSampleLabelIndex,createSampleLabelIndexFromShards,createSampleIndexFromShards}=await import('./js/sample-worker.js');
      window.testClock=now;window.loadLabels=createSampleLabelLoader(createSampleLabelIndexFromShards,createSampleLabelIndex,createSampleIndexFromShards,{clock:()=>window.testClock});
    },next+3);
    const upgradeFull=counts.full,upgradeLabels=counts.labelFull;failManifest=true;
    let upgraded=await upgrade.evaluate(async()=>{const index=await loadLabels();return {matches:index.search('drums'),stale:index.stale,storage:index.storage};});
    assert.deepEqual(upgraded.matches,[A]);assert(upgraded.stale&&upgraded.storage);
    assert.equal(counts.full,upgradeFull,'offline upgrade must not fetch fingerprints');
    assert.equal(counts.labelFull,upgradeLabels);
    failManifest=false;await upgrade.evaluate(()=>window.testClock+=300001);
    upgraded=await upgrade.evaluate(async()=>{const index=await loadLabels();return {matches:index.search('drums'),stale:index.stale,storage:index.storage};});
    assert.deepEqual(upgraded.matches,[A]);assert(!upgraded.stale&&upgraded.storage);
    assert.equal(counts.labelFull,upgradeLabels+1);assert.equal(counts.full,upgradeFull);await upgrade.close();
    // Private browsing/storage denial uses an in-memory copy instead of failing.
    const noStore=await browser.newContext({serviceWorkers:'block'});const blocked=await noStore.newPage();
    await blocked.addInitScript(()=>Object.defineProperty(window,'indexedDB',{value:undefined}));await setup(blocked,next);
    result=await run(blocked);assert.equal(result.storage,false);assert.deepEqual(result.search,[A]);
    await noStore.close();
    const noCrypto=await browser.newContext({serviceWorkers:'block'});const limited=await noCrypto.newPage();
    await limited.addInitScript(()=>Object.defineProperty(window.crypto,'subtle',{value:undefined}));await setup(limited,next);
    result=await run(limited);assert.equal(result.storage,false);assert.deepEqual(result.search,[A]);
    await noCrypto.close();
    // A response that keeps making progress may take longer than the timeout.
    const progressive=await browser.newContext({serviceWorkers:'block'});const progressing=await progressive.newPage();
    streamManifest=true;await setup(progressing,next,100);const started=Date.now();result=await run(progressing);
    assert(Date.now()-started>=150);assert.equal(result.storage,true);assert.deepEqual(result.search,[A]);
    streamManifest=false;await progressive.close();await other.close();
    // Label synchronization has its own cache and independent change set.
    data=sample();publish(data);
    const labelContext=await browser.newContext({serviceWorkers:'block'}),labelPage=await labelContext.newPage();
    async function setupLabels(now){
      await labelPage.goto(url+'test.html');await labelPage.evaluate(async now=>{
        const {createSampleLoader}=await import('./js/sample-store.js');
        const {createSampleLabelIndex,createSampleLabelIndexFromShards}=await import('./js/sample-worker.js');
        window.testClock=now;window.loadLabels=createSampleLoader(createSampleLabelIndexFromShards,createSampleLabelIndex,{dataset:'labels',clock:()=>window.testClock});
      },now);
    }
    const runLabels=()=>labelPage.evaluate(async()=>{const index=await window.loadLabels();return {matches:index.search('drums'),newMatches:index.search('updated'),coverage:index.coverage,stale:index.stale,storage:index.storage};});
    const labelStart=2000000000,fullBefore=counts.full,labelBefore=counts.labelFull;
    await setupLabels(labelStart);let labelResult=await runLabels();
    assert.deepEqual(labelResult.matches,[A]);assert(labelResult.storage);assert.equal(counts.labelFull,labelBefore+1);assert.equal(counts.full,fullBefore);
    await setupLabels(labelStart+DAY-1);await runLabels();assert.equal(counts.labelFull,labelBefore+1);
    // Fingerprint-only changes do not cause label chunk downloads.
    data.hashes[0]='f'.repeat(64);publish(data);const beforeChunks=counts.labelChunks.length;
    await setupLabels(labelStart+DAY+1);labelResult=await runLabels();assert(!labelResult.stale);
    assert.equal(counts.labelChunks.length,beforeChunks);assert.equal(counts.full,fullBefore);
    // Updating a label and removing a song downloads only the changed chunk.
    data.songs[0][3]='updated drums';data.songs.pop();data.coverage={parsed:2,missing:3};publish(data);
    await setupLabels(labelStart+2*DAY+2);labelResult=await runLabels();
    assert.deepEqual(labelResult.newMatches,[A]);assert.equal(labelResult.coverage.parsed,2);
    assert.equal(counts.labelChunks.length,beforeChunks+1);assert(counts.labelChunks.at(-1).includes('/'+sampleBucket(A)+'-'));
    assert.equal(counts.labelFull,labelBefore+1);assert.equal(counts.full,fullBefore);
    const labelKeys=await labelPage.evaluate(()=>new Promise((resolve,reject)=>{const r=indexedDB.open('shallowmod.sampleLabels');r.onsuccess=()=>{const tx=r.result.transaction('data'),keys=tx.objectStore('data').getAllKeys();keys.onsuccess=()=>resolve(keys.result);keys.onerror=()=>reject(keys.error);};r.onerror=()=>reject(r.error);}));
    assert(!labelKeys.includes('chunk:'+sampleBucket(C)));
    data.songs[0][3]='newer drums';publish(data);badChunk=true;
    await setupLabels(labelStart+3*DAY+3);labelResult=await runLabels();assert(labelResult.stale);assert.deepEqual(labelResult.newMatches,[A]);
    badChunk=false;await setupLabels(labelStart+3*DAY+4);labelResult=await runLabels();assert(!labelResult.stale);assert.deepEqual(labelResult.newMatches,[]);
    failManifest=true;await setupLabels(labelStart+4*DAY+5);labelResult=await runLabels();assert(labelResult.stale);assert.deepEqual(labelResult.matches,[A]);
    failManifest=false;await labelContext.close();
    // The lightweight path also works without persistent storage or WebCrypto.
    for(const mode of ['storage','crypto']) {
      const limitedContext=await browser.newContext({serviceWorkers:'block'}),limitedPage=await limitedContext.newPage();
      await limitedPage.addInitScript(mode=>{if(mode==='storage')Object.defineProperty(window,'indexedDB',{value:undefined});else Object.defineProperty(window.crypto,'subtle',{value:undefined});},mode);
      await limitedPage.goto(url+'test.html');const before=counts.full;
      const limitedResult=await limitedPage.evaluate(async()=>{
        const {createSampleLabelLoader}=await import('./js/sample-store.js');
        const {createSampleLabelIndex,createSampleLabelIndexFromShards,createSampleIndexFromShards}=await import('./js/sample-worker.js');
        const index=await createSampleLabelLoader(createSampleLabelIndexFromShards,createSampleLabelIndex,createSampleIndexFromShards)();
        return {matches:index.search('drums'),storage:index.storage};
      });
      assert.deepEqual(limitedResult.matches,[A]);assert.equal(limitedResult.storage,false);assert.equal(counts.full,before);
      await limitedContext.close();
    }
    // Exercise the actual search UI with the chunked database on phone and
    // desktop, including the on-page fallback and a stale offline copy.
    const track='Protracker/4-Mat/06-11-90 crosswind.mod';
    data=sample();data.songs[0][0]=track;data.songs[1][0]='Protracker/4-Mat/6beat.mod';publish(data);
    for(const [width,fallback] of [[320,false],[1440,true]]) {
      const uiContext=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block'});
      const ui=await uiContext.newPage();
      if(fallback)await ui.addInitScript(()=>{const Original=window.Worker;window.Worker=function(url,options){if(String(url).includes('sample-worker.js'))throw Error('No worker');return new Original(url,options);};});
      const privateRequests=[];await ui.route('https://firestore.googleapis.com/**',route=>{privateRequests.push(route.request().url());return route.abort();});
      const beforeLabels=counts.labelFull,beforeFingerprints=counts.full;
      await ui.goto(url);await ui.waitForSelector('.home .chips');
      await ui.locator('ion-searchbar input').fill('sample:drums');
      await ui.waitForFunction(()=>document.querySelector('#view [data-track]')?.textContent.toLowerCase().includes('crosswind'));
      assert(await ui.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.equal(privateRequests.length,0);assert.equal(counts.labelFull,beforeLabels+1);
      assert.equal(counts.full,beforeFingerprints,'label search must not download sample fingerprints');
      await ui.locator('[data-menu]').first().click();await ui.locator('ion-action-sheet:visible').last().getByText('Find songs with shared samples',{exact:true}).click();
      await ui.waitForFunction(()=>document.querySelector('#view [data-track]')?.textContent.toLowerCase().includes('6beat'));
      assert.equal(counts.full,beforeFingerprints+1,'shared lookup downloads fingerprints on demand');
      await ui.click('#back');await ui.waitForSelector('#view [data-track]');
      const beforeManifest=counts.labelManifest,beforeFull=counts.labelFull;
      await ui.reload();await ui.waitForSelector('.home .chips');await ui.locator('ion-searchbar input').fill('sample:drums');
      await ui.waitForSelector('#view [data-track]');assert.equal(counts.labelManifest,beforeManifest);assert.equal(counts.labelFull,beforeFull);
      // Age only the public sample database, then take the manifest offline.
      await ui.evaluate(()=>new Promise((resolve,reject)=>{const r=indexedDB.open('shallowmod.sampleLabels');r.onsuccess=()=>{const tx=r.result.transaction('data','readwrite'),store=tx.objectStore('data'),get=store.get('meta');get.onsuccess=()=>{const meta=get.result;meta.checkedAt=Date.now()-86400001;store.put(meta,'meta');};tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);};}));
      failManifest=true;await ui.reload();await ui.waitForSelector('.home .chips');await ui.locator('ion-searchbar input').fill('sample:drums');
      await ui.getByText(/Saved copy; update unavailable/).waitFor();await ui.waitForSelector('#view [data-track]');
      assert(await ui.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.equal(privateRequests.length,0);
      failManifest=false;await uiContext.close();
    }
    // Starting with a shared lookup must not fetch the label index either.
    const reverseContext=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'}),reverse=await reverseContext.newPage();
    const labelsBefore=counts.labelFull,manifestsBefore=counts.labelManifest,fingerprintsBefore=counts.full;
    await reverse.goto(url);await reverse.waitForSelector('.home .chips');await reverse.locator('ion-searchbar input').fill('4-mat crosswind');
    await reverse.waitForSelector('#view [data-track]');await reverse.locator('[data-menu]').first().click();
    await reverse.locator('ion-action-sheet:visible').last().getByText('Find songs with shared samples',{exact:true}).click();
    await reverse.waitForFunction(()=>document.querySelector('#view [data-track]')?.textContent.toLowerCase().includes('6beat'));
    assert.equal(counts.full,fingerprintsBefore+1);assert.equal(counts.labelFull,labelsBefore);assert.equal(counts.labelManifest,manifestsBefore);
    await reverseContext.close();
    console.log('Sample databases: independent labels and fingerprints, daily updates, removals, offline fallback, integrity, concurrent tabs, repair and browser fallbacks passed.');
  } finally {await context.close();await browser.close();server.closeAllConnections();server.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;server.closeAllConnections();server.close();});
