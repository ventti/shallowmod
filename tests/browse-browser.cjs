// Test ShallowMOD's virtual browse groups against a small, deterministic catalogue.
const {chromium}=require('playwright-core');
const {existsSync,createReadStream}=require('node:fs');
const path=require('node:path'), http=require('node:http'), assert=require('node:assert/strict');
const executable=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if(!executable)throw Error('Set CHROME_PATH to a Chrome or Chromium executable.');
const root=path.resolve(process.env.SHALLOWMOD_WEB_ROOT || path.resolve(__dirname,'..'));
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.wasm':'application/wasm'};
const server=http.createServer((req,res)=>{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname),file=path.resolve(root,'.'+(name==='/'?'/index.html':name));if(!file.startsWith(root+path.sep))return res.writeHead(403).end();res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');const input=createReadStream(file);input.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});input.pipe(res);});
const tracks=[
  'Protracker/4-Mat/crosswind.mod','Protracker/_unknown/unknown.mod',
  'Protracker/<img src=x onerror=1>/evil.mod',
  'Protracker/A/collision.mod','Protracker/Ache/solo.mod','Protracker/Ache/another.mod',
  'Protracker/Ache/coop-Nrg/collab.mod','Protracker/Álva/accent.mod','Protracker/Zeus/last.mod',
  ...Array.from({length:105},(_,i)=>`Protracker/Az-${String(i).padStart(3,'0')}/song.mod`),
].map(p=>[p,2108]);
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`;
 const browser=await chromium.launch({executablePath:executable,headless:true,args:['--autoplay-policy=no-user-gesture-required']});
 const errors=[];
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/data/index.json',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({tracks})}));
  await page.route('https://modland.com/pub/modules/Protracker/**',route=>route.abort());
  await page.goto(url);await page.waitForSelector('.home');await page.click('ion-tab-button[tab="browse"]');
  const dir=name=>page.locator('#view .dir-list').getByText(name,{exact:true});
  assert.deepEqual(await page.locator('#view .dir-list ion-label').allTextContents(),['0–9 & other','A','Z']);
  assert.match(await page.locator('.breadcrumb').innerText(),/grouped by first letter/i);
  assert(await page.locator('#browse-play-all').isHidden());
  await dir('0–9 & other').click();assert.equal(await page.locator('#title').innerText(),'0–9 & other');
  assert(await dir('4-Mat').isVisible());assert(await dir('_unknown').isVisible());
  assert(await dir('<img src=x onerror=1>').isVisible());assert.equal(await page.locator('#view img').count(),0);
  assert(await page.locator('#browse-play-all').isHidden());
  await dir('_unknown').click();assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/_unknown');
  assert.match(await page.locator('[data-track]').innerText(),/unknown/);
  await page.click('#back');assert.equal(await page.locator('#title').innerText(),'0–9 & other');
  await page.click('#back');assert.equal(await page.locator('#title').innerText(),'Browse');

  await dir('A').click();assert.equal(await page.locator('#title').innerText(),'A');
  assert.equal(await page.locator('.breadcrumb').innerText(),'Browse / A');
  assert.equal(await page.locator('#view [data-folder-index]').count(),100);
  assert.equal(await page.locator('#infinite').evaluate(el=>el.disabled),false);
  assert(await dir('Álva').isVisible());
  // A real folder named "A" must not be confused with the synthetic group.
  await dir('A').click();assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/A');
  assert.match(await page.locator('[data-track]').innerText(),/collision/);
  await page.click('#back');assert.equal(await page.locator('.breadcrumb').innerText(),'Browse / A');
  await page.locator('#infinite').evaluate(el=>el.dispatchEvent(new CustomEvent('ionInfinite',{bubbles:true})));
  assert.equal(await page.locator('#view [data-folder-index]').count(),108);
  assert.equal(await page.locator('#infinite').evaluate(el=>el.disabled),true);
  assert(await dir('Az-104').count());
  await dir('Ache').click();assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/Ache');
  assert(await page.locator('#browse-play-all').isVisible());assert.equal(await page.locator('[data-track]').count(),2);
  await page.click('#browse-play-all');
  assert.deepEqual(await page.evaluate(()=>shallowmod.player.queue.map(t=>t.path)),['Protracker/Ache/solo.mod','Protracker/Ache/another.mod']);
  await dir('coop-Nrg').click();assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/Ache/coop-Nrg');
  const request=page.waitForRequest(r=>r.url().includes('/coop-Nrg/collab.mod'));
  await page.locator('[data-track]').click();
  assert.equal(new URL((await request).url()).pathname,'/pub/modules/Protracker/Ache/coop-Nrg/collab.mod');
  assert.equal(await page.evaluate(()=>shallowmod.player.current.path),'Protracker/Ache/coop-Nrg/collab.mod');
  await page.click('#back');assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/Ache');
  await page.click('#back');assert.equal(await page.locator('.breadcrumb').innerText(),'Browse / A');
  await page.click('#back');assert.equal(await page.locator('#title').innerText(),'Browse');

  // Track links open the real nested archive directory without a group in its path.
  await page.goto(url+'#/track/Protracker/Ache/coop-Nrg/collab.mod');await page.waitForSelector('[data-track-folder]');
  await page.click('[data-track-folder]');assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/Ache/coop-Nrg');
  assert.match(await page.locator('[data-track]').innerText(),/collab/);await page.click('#back');
  assert(await page.locator('[data-track-folder]').isVisible());
  await page.click('ion-tab-button[tab="browse"]');assert.equal(await page.locator('#title').innerText(),'Browse');
  assert.deepEqual(errors,[]);
  console.log('Browse: virtual groups, special names, pagination, real nested paths, playback URLs, links and back navigation passed.');
 } finally {await browser.close();server.closeAllConnections();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;server.closeAllConnections();server.close();});
