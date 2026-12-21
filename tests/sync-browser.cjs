// UI, backup and two-device encrypted sync against an in-memory Firestore stand-in.
const {chromium}=require('playwright-core');
const {existsSync,createReadStream,readFileSync}=require('node:fs');
const path=require('node:path'), http=require('node:http'), assert=require('node:assert/strict');
const browserPath=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if(!browserPath)throw Error('Set CHROME_PATH to a Chrome or Chromium executable.');
const root=path.resolve(process.env.SHALLOWMOD_WEB_ROOT || path.resolve(__dirname,'..')), types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.wasm':'application/wasm'};
const server=http.createServer((req,res)=>{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname), file=path.resolve(root,'.'+(name==='/'?'/index.html':name));if(!file.startsWith(root+path.sep))return res.writeHead(403).end();res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');const input=createReadStream(file);input.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});input.pipe(res);});
const a='Protracker/4-Mat/06-11-90 crosswind.mod', b='Protracker/4-Mat/1978.mod';
const emulator=process.env.SHALLOWMOD_EMULATOR || '';

async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`;
 const browser=await chromium.launch({executablePath:browserPath,headless:true}); const errors=[];
 const watch=p=>p.on('pageerror',e=>errors.push(e.message));
 try {
  const page=await browser.newPage({viewport:{width:390,height:844},acceptDownloads:true});watch(page);let google=0;
  await page.route('**/js/sync-config.js',r=>r.fulfill({status:200,contentType:'text/javascript',body:'export const FIREBASE={};'}));
  page.on('request',r=>{if(/firestore|firebaseappcheck|recaptcha/.test(new URL(r.url()).hostname))google++;});
  await page.addInitScript(({a})=>{localStorage.setItem('shallowmod.favorites',JSON.stringify([a]));localStorage.setItem('shallowmod.playlists',JSON.stringify([{id:'one',name:'My list',items:[a]}]));localStorage.setItem('shallowmod.plays',JSON.stringify({[a]:3}));},{a});
  await page.goto(url);await page.waitForSelector('.home .chips');
  await page.click('ion-tab-button[tab=settings]');assert(await page.locator('[data-settings="Playlist cloud sync"].unconfigured').isVisible());
  await page.click('[data-settings="Help"]');await page.click('[data-settings="Help/search"]');assert.match(await page.locator('#view').innerText(),/module title, composer/);await page.click('#back');await page.click('#back');
  await page.click('[data-settings="About"]');assert.match(await page.locator('#view').innerText(),/Modland/);assert.equal(await page.getByRole('link',{name:'The Mod Archive'}).getAttribute('href'),'https://modarchive.org/');const logo=page.locator('.notice-logo');assert.equal(await logo.getAttribute('src'),'icons/icon-192.png');await logo.evaluate(img=>img.decode());assert.equal(await logo.evaluate(img=>img.naturalWidth),192);await page.click('#back');
  await page.click('[data-settings="Privacy"]');await page.waitForFunction(()=>document.querySelector('#view article')?.textContent.includes('Online services'));assert.match(await page.locator('#view').innerText(),/Finland/);await page.click('#back');
  await page.click('[data-settings="Playlist cloud sync"]');assert((await page.locator('#sync-sheet ion-item[disabled]').count())>=2);assert.match(await page.locator('#sync-sheet').innerText(),/not configured for this build/);
  const download=page.waitForEvent('download');await page.click('#sync-export');const exported=JSON.parse(readFileSync(await (await download).path(),'utf8'));
  assert.equal(exported.format,'shallowmod-user-data');assert.equal(exported.data.prefs.machineModel,'A500');assert.equal(exported.data.prefs.stereoMix,0);assert(!('passkey' in exported.data));assert.equal(exported.data.playlists.find(p=>p.favorites).items[0].path,a);
  const incoming={format:'shallowmod-user-data',version:1,data:{prefs:{machineModel:'A1200',stereoMix:70},playlists:[{id:'two',name:'Imported',items:[{path:b,song:1}]},{id:'favorites',favorites:true,name:'Favorites',items:[{path:b,song:1}]}],plays:{[a+'#1']:[5,1]},recent:[],playedLists:[]}};
  await page.setInputFiles('#user-data-input',{name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(incoming))});await page.getByText('Import',{exact:true}).click();
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('shallowmod.playlists')||'[]').length===2);assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.sound'))),{machineModel:'A1200',stereoMix:70});assert.equal(await page.evaluate(()=>shallowmod.player.model),'A1200');assert.equal(await page.evaluate(()=>shallowmod.player.stereoMix),70);assert.deepEqual(new Set(await page.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.favorites')))),new Set([a,b]));assert.equal(await page.evaluate(a=>JSON.parse(localStorage.getItem('shallowmod.plays'))[a],a),5);
  assert.equal(google,0);await page.close();
  const configured=await browser.newPage({viewport:{width:390,height:844}});watch(configured);let cloudRequests=0;
  configured.on('request',r=>{if(/firestore|firebaseappcheck|recaptcha/.test(new URL(r.url()).hostname))cloudRequests++;});
  await configured.goto(url);await configured.waitForSelector('.home .chips');await configured.click('ion-tab-button[tab=settings]');
  assert.equal(await configured.locator('[data-settings="Playlist cloud sync"].unconfigured').count(),0);
  await configured.click('[data-settings="Playlist cloud sync"]');assert(await configured.locator('#sync-on').isVisible());assert.equal(cloudRequests,0);await configured.close();

  // Stand-in honors Firestore's document preconditions; no cloud project is contacted.
  const docs=new Map(), requests=[];let rev=0;
  async function fake(route){const req=route.request(),u=new URL(req.url()), id=u.pathname,method=req.method();requests.push({method,url:req.url(),body:req.postData()});const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','content-type':'application/json'};const send=(status,data={})=>route.fulfill({status,headers,body:JSON.stringify(data)});
   if(method==='OPTIONS')return send(200);if(method==='GET')return docs.has(id)?send(200,docs.get(id)):send(404);
   if(method==='POST'&&id.endsWith('/documents:commit')){const write=JSON.parse(req.postData()).writes[0], docId='/v1/'+write.update.name, old=docs.get(docId), pre=write.currentDocument;if((pre.exists===false&&old)||(pre.updateTime&&old?.updateTime!==pre.updateTime))return send(409,{error:{status:'FAILED_PRECONDITION'}});const doc={fields:write.update.fields,updateTime:`rev${++rev}`};docs.set(docId,doc);return send(200,{writeResults:[{updateTime:doc.updateTime}]});}
   if(method==='DELETE'){docs.delete(id);return send(200);}return send(400);
  }
  async function device(seed){const context=await browser.newContext({viewport:{width:390,height:844}});await context.route('**/js/sync-config.js',r=>r.fulfill({status:200,contentType:'text/javascript',body:`export const FIREBASE={apiKey:'test',projectId:'demo-shallowmod'${emulator?`,endpoint:${JSON.stringify(emulator)}`:''}};`}));if(!emulator)await context.route('https://firestore.googleapis.com/**',fake);const p=await context.newPage();if(emulator)p.on('request',r=>{if(r.url().startsWith(emulator+'/v1/'))requests.push({method:r.method(),url:r.url(),body:r.postData()});});watch(p);await p.addInitScript(seed=>{for(const [key,value] of Object.entries(seed))localStorage.setItem('shallowmod.'+key,JSON.stringify(value));},seed);await p.goto(url);await p.waitForSelector('.home .chips');return {p,context};}
  const first=await device({favorites:[a],playlists:[{id:'one',name:'Device one',items:[a]}],plays:{[a]:3},recent:[a],sound:{machineModel:'A1200',stereoMix:60}});
  await first.p.click('ion-tab-button[tab=settings]');await first.p.click('[data-settings="Playlist cloud sync"]');await first.p.click('#sync-on');await first.p.waitForFunction(()=>shallowmod.sync.status==='synced');await first.p.waitForSelector('#sync-qr svg',{timeout:15000});const key=await first.p.evaluate(()=>shallowmod.sync.key);
  const second=await device({favorites:[b],playlists:[{id:'two',name:'Device two',items:[b]}],plays:{[a]:5},recent:[b]});
  await second.p.evaluate(key=>shallowmod.sync.useKey(key),key);assert.equal(await second.p.evaluate(()=>shallowmod.sync.status),'synced',await second.p.evaluate(()=>shallowmod.sync.error));
  await first.p.evaluate(()=>shallowmod.sync.syncNow());assert.equal(await first.p.evaluate(()=>shallowmod.sync.status),'synced');
  for(const p of [first.p,second.p]) {assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.sound'))),{machineModel:'A1200',stereoMix:60});assert.equal(await p.evaluate(()=>shallowmod.player.model),'A1200');assert.equal(await p.evaluate(()=>shallowmod.player.stereoMix),60);}
  await second.p.click('ion-tab-button[tab=settings]');await second.p.click('[data-settings="Sound"]');
  await second.p.locator('#sound-model ion-segment-button[value="A500"]').click();
  await second.p.locator('#sound-mix').evaluate(el=>el.dispatchEvent(new CustomEvent('ionChange',{detail:{value:30}})));
  await second.p.evaluate(()=>shallowmod.sync.syncNow());await first.p.evaluate(()=>shallowmod.sync.syncNow());
  for(const p of [first.p,second.p]) {assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.sound'))),{machineModel:'A500',stereoMix:30});assert.equal(await p.evaluate(()=>shallowmod.player.stereoMix),30);}
  for(const p of [first.p,second.p]){assert.deepEqual(new Set(await p.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.favorites')))),new Set([a,b]));assert.equal(await p.evaluate(a=>JSON.parse(localStorage.getItem('shallowmod.plays'))[a],a),8);assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.playlists')).length),2);}
  await second.p.click('ion-tab-button[tab=home]');await second.p.locator('ion-searchbar input').fill('1978');await second.p.waitForSelector('[data-track]');await second.p.locator('[data-menu]').first().click();await second.p.getByText('Remove from Favorites',{exact:true}).click();
  await second.p.waitForFunction(b=>!JSON.parse(localStorage.getItem('shallowmod.favorites')).includes(b),b);await second.p.evaluate(()=>shallowmod.sync.syncNow());await first.p.evaluate(()=>shallowmod.sync.syncNow());assert.deepEqual(await first.p.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.favorites'))),[a]);
  assert(requests.some(r=>r.method==='POST'&&r.url.includes('documents:commit')));assert(!requests.some(r=>r.body?.includes('Device one')||r.body?.includes('Protracker')));assert(!requests.some(r=>r.url.includes(key)));
  if(emulator){
    const docURL=requests.find(r=>r.method==='GET'&&r.url.includes('/vaults2/')).url.split('?')[0];
    const doc=await (await fetch(docURL)).json();
    assert.equal((await fetch(docURL,{method:'DELETE'})).status,403,'unproven deletion must fail');
    const bad={fields:{...doc.fields,n:{integerValue:String(Number(doc.fields.n.integerValue)+1)},proof:{stringValue:'0'.repeat(64)}}};
    assert.equal((await fetch(docURL,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify(bad)})).status,403,'unproven update must fail');
    assert.equal((await fetch(docURL.slice(0,docURL.lastIndexOf('/')))).status,403,'listing vaults must fail');
    const name=docURL.slice((emulator+'/v1/').length), parent=name.slice(0,name.indexOf('/vaults2/'));
    const commit=fields=>({writes:[{update:{name,fields},currentDocument:{updateTime:doc.updateTime}}]});
    const post=body=>fetch(`${emulator}/v1/${parent}:commit`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await post(commit(bad.fields))).status,403,'commit requires a valid owner proof');
    const n=Number(doc.fields.n.integerValue), proof=await first.p.evaluate(async n=>{const {tokenFor,ownerHash}=await import('/js/live-share-core.js');const {writeSeed}=await shallowmod.sync.vault();return {proof:await tokenFor(writeSeed,n),owner:await ownerHash(await tokenFor(writeSeed,n+1))};},n);
    const legitimate=commit({...doc.fields,n:{integerValue:String(n+1)},proof:{stringValue:proof.proof},owner:{stringValue:proof.owner}});
    legitimate.writes[0].currentDocument.updateTime='2000-01-01T00:00:00Z';
    const stale=await post(legitimate);assert(!stale.ok,'stale revision must not write');assert.match(await stale.text(),/FAILED_PRECONDITION|ABORTED/);
  }

  const third=await device({});await third.p.evaluate(key=>shallowmod.sync.useKey(key),key);assert.equal(await third.p.evaluate(()=>shallowmod.sync.status),'synced');await first.p.evaluate(()=>shallowmod.sync.syncNow());
  const secondId=await second.p.evaluate(()=>shallowmod.sync.deviceId);
  await first.p.evaluate(id=>shallowmod.sync.removeDevice(id),secondId);
  const newKey=await first.p.evaluate(()=>shallowmod.sync.key);assert.notEqual(newKey,key);
  await second.p.evaluate(()=>shallowmod.sync.syncNow());assert.equal(await second.p.evaluate(()=>shallowmod.sync.removed),true);
  await third.p.evaluate(()=>shallowmod.sync.syncNow());assert.equal(await third.p.evaluate(()=>shallowmod.sync.status),'synced');assert.equal(await third.p.evaluate(()=>shallowmod.sync.key),newKey);assert.deepEqual(await third.p.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.favorites'))),[a]);
  await first.p.evaluate(()=>shallowmod.sync.deleteRemote());assert.equal(await first.p.evaluate(()=>shallowmod.sync.enabled),false);assert.deepEqual(await first.p.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.favorites'))),[a]);await third.context.close();
  assert.deepEqual(errors,[]);await first.context.close();await second.context.close();console.log(`Settings, Help, Privacy, backup and encrypted three-device sync passed (${emulator?'Firestore emulator and rules':'in-memory stand-in'}).`);
 } finally{await browser.close();server.closeAllConnections();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;server.closeAllConnections();server.close();});
