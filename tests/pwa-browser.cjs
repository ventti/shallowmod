// Exercise the installed shell, platform prompts and offline/cache boundaries in Chromium.
const {chromium}=require('playwright-core');
const {existsSync,createReadStream,mkdtempSync,rmSync,readFileSync}=require('node:fs');
const os=require('node:os');
const path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const executable=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if(!executable)throw Error('Set CHROME_PATH to a Chrome or Chromium executable.');
const root=path.resolve(process.env.SHALLOWMOD_WEB_ROOT||path.join(__dirname,'..'));
const cacheName=require('node:fs').readFileSync(path.join(root,'service-worker.js'),'utf8').match(/const CACHE = "([^"]+)";/)[1];
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png','.wasm':'application/wasm'};
let workerVersion=1, requests=[];
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');requests.push([req.method,url.pathname,url.search,req.headers.range||'']);
  if(url.pathname==='/api/private'||url.pathname.endsWith('.mod')){res.setHeader('Content-Type','text/plain');return res.end('private network data');}
  const file=path.resolve(root,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)));
  if(!file.startsWith(root+path.sep))return res.writeHead(403).end();
  res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');
  if(url.pathname==='/service-worker.js'&&workerVersion>1){const source=require('node:fs').readFileSync(file,'utf8').replace(`const CACHE = "${cacheName}";`,`const CACHE = "${cacheName}-test-update";`);return res.end(source);}
  const input=createReadStream(file);input.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});input.pipe(res);
});
const cached=page=>page.evaluate(async name=>{const c=await caches.open(name);return (await c.keys()).map(r=>r.url);},cacheName);
async function checkAbout(browser,url,width){
 const page=await browser.newPage({viewport:{width,height:900}});
 try{
  const match=readFileSync(path.join(root,'js/help.js'),'utf8').match(/<code data-version>([^<]+)<\/code>/);assert(match,'About must contain a version marker');
  await page.goto(url);await page.waitForSelector('.home .chips');await page.click('ion-tab-button[tab="settings"]');await page.click('[data-settings="About"]');
  const version=page.locator('code[data-version]'),link=page.locator('a[title="View changelog"]');
  assert.equal(await version.textContent(),match[1]);assert.equal(await link.getAttribute('href'),'https://github.com/ventti/shallowmod/releases');
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }finally{await page.close();}
}
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`;
 const browser=await chromium.launch({executablePath:executable,headless:true});
 try{
  for(const width of [320,1440])await checkAbout(browser,url,width);
  const context=await browser.newContext({viewport:{width:390,height:844}}),page=await context.newPage();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url);await page.waitForSelector('.home');
  assert.equal(await page.locator('.install-card').count(),0,'No offer on unsupported browsers');
  // Registration is disabled on localhost for ordinary development; explicitly
  // register the production worker on this isolated loopback test server.
  await page.evaluate(async()=>{await caches.open('another-app');await navigator.serviceWorker.register('./service-worker.js');await navigator.serviceWorker.ready;});
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  let keys=await cached(page);
  assert(keys.includes(url)&&keys.includes(url+'data/index.json')&&keys.includes(url+'data/tags-index.json')&&keys.includes(url+'js/tags-vocab.json')&&keys.includes(url+'js/install.js'),'Shell pre-cached');
  const cdp=await context.newCDPSession(page),manifest=await cdp.send('Page.getAppManifest');
  assert.equal(manifest.url,url+'manifest.webmanifest');assert.deepEqual(manifest.errors,[]);
  const installability=await cdp.send('Page.getInstallabilityErrors');
  assert.deepEqual(installability.installabilityErrors.filter(e=>e.errorId!=='in-incognito'),[],JSON.stringify(installability)); // Playwright contexts are incognito.
  // A controlled online visit captures the Ionic lazy components used by the UI.
  await page.reload();await page.waitForSelector('.home .chips');
  await page.click('ion-tab-button[tab="settings"]');await page.waitForSelector('[data-settings="Sound"]');
  await page.click('ion-tab-button[tab="home"]');
  await page.waitForTimeout(1200);
  keys=await cached(page);
  assert(keys.some(k=>k.includes('@ionic/core@9.0.4/')),'Ionic CDN assets cached');
  // Only explicit shell URLs are saved, even when arbitrary endpoints and
  // sensitive data resemble ordinary GETs or the network request has a query.
  for(const pattern of ['https://modland.com/**','https://ftp.modland.com/**','https://api.modarchive.org/**','https://archive.org/**','https://**.archive.org/**','https://firestore.googleapis.com/**','https://firebaseappcheck.googleapis.com/**']) await page.route(pattern,route=>route.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*'},body:'private network data'}));
  await page.evaluate(async()=>{
    for(const url of ['https://modland.com/test.mod','https://ftp.modland.com/test.mod','https://api.modarchive.org/test.mod','https://archive.org/test.mod','https://ia801907.us.archive.org/test.mod','https://firestore.googleapis.com/test','https://firebaseappcheck.googleapis.com/test']) await fetch(url);
    await fetch('/api/private?token=secret');await fetch('/song.mod',{cache:'no-store'});
    await fetch('/css/app.css?private=secret');await fetch('/api/private',{method:'POST'});
    await fetch('/js/help.js',{headers:{Range:'bytes=0-10'}});
    await fetch('/js/help.js',{cache:'no-store'});
  });
  keys=await cached(page);
  assert(!keys.some(k=>/private|secret|song\.mod|modland\.com|modarchive\.org|archive\.org|firestore\.googleapis\.com|firebaseappcheck\.googleapis\.com/.test(k)),JSON.stringify(keys));
  assert(requests.some(([m,p,q])=>m==='GET'&&p==='/css/app.css'&&q==='?private=secret'));
  assert(requests.some(([m,p,,range])=>m==='GET'&&p==='/js/help.js'&&range==='bytes=0-10'));
  // Simulate Chromium's one-shot prompt without triggering a real install.
  const offer=()=>page.evaluate(()=>{const e=new Event('beforeinstallprompt',{cancelable:true});e.prompt=async()=>{window.promptCalls=(window.promptCalls||0)+1;};e.userChoice=Promise.resolve({outcome:'dismissed'});window.dispatchEvent(e);return e.defaultPrevented;});
  assert(await offer());await page.waitForSelector('.install-card');
  await page.locator('[data-install-hide]').click();assert.equal(await page.locator('.install-card').count(),0);
  assert((await page.evaluate(()=>+localStorage.getItem('shallowmod.installHidden')))>0);
  await page.click('ion-tab-button[tab="settings"]');await page.waitForSelector('#install-open');await page.click('#install-open');
  await page.waitForFunction(()=>window.promptCalls===1);await page.waitForFunction(()=>!document.querySelector('#install-open'));
  assert(await offer());await page.waitForSelector('#install-open');
  await page.evaluate(()=>window.dispatchEvent(new Event('appinstalled')));await page.waitForFunction(()=>!document.querySelector('#install-open'));
  await page.click('ion-tab-button[tab="browse"]');assert(await page.locator('#install-app-wrap').isHidden());
  // The worker supplies the public shell and previously used UI while offline;
  // the archive and private endpoints must not be silently returned from cache.
  await context.setOffline(true);await page.goto(url+'#/settings/help');await page.waitForSelector('[data-settings="Help/search"]');
  assert.match(await page.locator('#title').innerText(),/Help/);
  assert.equal(await page.evaluate(async()=>{const r=await fetch('/data/tags-index.json');return r.ok;}),true,'published tags are available offline');
  assert.equal(await page.evaluate(async()=>{try{await fetch('/song.mod');return 'unexpected';}catch{return 'offline';}}),'offline');
  assert.equal(await page.evaluate(async()=>{try{await fetch('/api/private');return 'unexpected';}catch{return 'offline';}}),'offline');
  await context.setOffline(false);await page.goto(url);await page.waitForSelector('.home');
  // Update activates the new version and deletes only this app's old cache.
  workerVersion=2;await page.evaluate(async()=>{const reg=await navigator.serviceWorker.getRegistration();await reg.update();});
  await page.waitForFunction(async name=>{const names=await caches.keys();return names.includes(name+'-test-update')&&!names.includes(name);},cacheName,{timeout:30000});
  assert((await page.evaluate(()=>caches.keys())).includes('another-app'));
  assert.deepEqual(errors,[]);
  await context.close();
  // iOS uses Share → Add to Home Screen, with no install offer in standalone.
  const ios=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true,userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'});
  await ios.addInitScript(()=>{Object.defineProperty(navigator,'standalone',{value:sessionStorage.getItem('standalone')==='yes',configurable:true});});
  const ip=await ios.newPage();await ip.goto(url);await ip.waitForSelector('.install-card');await ip.locator('[data-install]').click();
  const alert=ip.locator('ion-alert.info-alert');await alert.waitFor();
  const instructions=alert.locator('.alert-message');
  assert.equal(await instructions.textContent(),"1. Tap the Share button in the toolbar.\n2. Choose Add to Home Screen.\n3. Tap Add.");
  assert(!((await instructions.innerText()).includes('<br>')));
  assert.equal(await instructions.evaluate(el=>getComputedStyle(el).whiteSpace),'pre-line');
  assert.equal(await instructions.evaluate(el=>getComputedStyle(el).textAlign),'start');
  await alert.getByText('Got it').click();
  await ip.locator('[data-install-hide]').click();await ip.click('ion-tab-button[tab="settings"]');assert(await ip.locator('#install-open').isVisible());
  await ip.evaluate(()=>sessionStorage.setItem('standalone','yes')); 
  await ip.reload();await ip.waitForSelector('.home');assert.equal(await ip.locator('.install-card').count(),0);
  await ip.click('ion-tab-button[tab="settings"]');assert.equal(await ip.locator('#install-open').count(),0);
  await ios.close();
  const iosChrome=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true,userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.0.0 Mobile/15E148 Safari/604.1'});
  await iosChrome.addInitScript(()=>Object.defineProperty(navigator,'standalone',{value:false,configurable:true}));
  const chromePhone=await iosChrome.newPage();await chromePhone.goto(url);await chromePhone.waitForSelector('.install-card');await chromePhone.locator('[data-install]').click();
  const chromeSteps=chromePhone.locator('ion-alert.info-alert .alert-message');await chromeSteps.waitFor();
  assert.equal(await chromeSteps.textContent(),"1. Tap Share in the browser's ⋯ menu.\n2. Choose Add to Home Screen.\n3. Tap Add.");
  assert.equal(await chromeSteps.evaluate(el=>getComputedStyle(el).whiteSpace),'pre-line');await iosChrome.close();
  // A real Chromium install event in a regular profile (not just a synthetic
  // event in an incognito context). Headless Chrome may dismiss its native UI,
  // but the call must reach the trusted event during the user's click.
  const profile=mkdtempSync(path.join(os.tmpdir(),'shallowmod-install-'));
  let normal;
  try{
    normal=await chromium.launchPersistentContext(profile,{executablePath:executable,headless:true,viewport:{width:1000,height:800}});
    await normal.addInitScript(()=>{window.nativeInstall={events:0,calls:0,active:false};addEventListener('beforeinstallprompt',e=>{if(!e.isTrusted)return;window.nativeInstall.events++;const prompt=e.prompt.bind(e);e.prompt=()=>{window.nativeInstall.calls++;window.nativeInstall.active=navigator.userActivation.isActive;return prompt();};});});
    const desktop=normal.pages()[0]||await normal.newPage();await desktop.goto(url);await desktop.waitForSelector('.home');
    await desktop.evaluate(async()=>{await navigator.serviceWorker.register('./service-worker.js');await navigator.serviceWorker.ready;});
    await desktop.waitForSelector('.install-card',{timeout:30000});await desktop.locator('[data-install]').click();
    await desktop.waitForFunction(()=>window.nativeInstall.calls===1);
    assert((await desktop.evaluate(()=>nativeInstall.events))>0);assert(await desktop.evaluate(()=>nativeInstall.active),'Prompt requires a user gesture');
  }finally{await normal?.close();rmSync(profile,{recursive:true,force:true});}
  console.log('PWA: real Chromium prompt, manifest installability, iOS instructions, offline shell, private-data exclusions and worker updates passed.');
 }finally{await browser.close();server.closeAllConnections();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;server.closeAllConnections();server.close();});
