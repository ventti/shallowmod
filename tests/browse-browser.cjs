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
tracks.find(([p])=>p==='Protracker/Ache/coop-Nrg/collab.mod')[2]={id:1,title:'collab',authors:['Nrg'],groups:['Group'],date:'1995'};
tracks.find(([p])=>p==='Protracker/Ache/another.mod')[2]={id:2,title:'another',authors:['X'.repeat(180)],groups:[],date:'1990'};

async function shortcutChecks(browser,url,errors,phone){
 const page=await browser.newPage({viewport:phone?{width:390,height:844}:{width:1440,height:900},hasTouch:phone,isMobile:phone});let downloads=0;
 const mod=Buffer.alloc(1084+1024);mod.write('M.K.',1080);mod[950]=1;mod[1084+63*16+2]=15;
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/data/index.json',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({tracks})}));
 await page.route('https://modland.com/pub/modules/Protracker/**',route=>{downloads++;return route.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*'},body:mod});});
 const search=async q=>{await page.locator('ion-searchbar input').fill(q);await page.waitForFunction(q=>document.querySelector('#view [data-track] h2')?.textContent.toLowerCase().includes(q.toLowerCase()),q);};
 const link=()=>page.getByRole('link',{name:'Nrg / Group, open Modland composer directory Ache'});
 const subtitleMetrics=()=>page.locator('#view [data-track] p').first().evaluate(el=>{const p=el.getBoundingClientRect(),row=el.closest('ion-item').getBoundingClientRect(),style=getComputedStyle(el),first=el.firstChild.nodeType===Node.TEXT_NODE?el.firstChild:el.firstChild.firstChild,date=[...el.childNodes].find(n=>n.nodeType===Node.TEXT_NODE&&n.textContent.includes('1995'));const letter=document.createRange();letter.setStart(first,0);letter.setEnd(first,1);const year=document.createRange(),at=date.textContent.indexOf('1995');year.setStart(date,at);year.setEnd(date,at+4);return {text:el.textContent,color:style.color,font:style.font,top:p.top-row.top,height:p.height,rowHeight:row.height,letterTop:letter.getBoundingClientRect().top-p.top,yearTop:year.getBoundingClientRect().top-p.top};});
 try {
  await page.goto(url);await page.waitForSelector('.home');await search('collab');
  assert.equal(await link().innerText(),'Nrg / Group');assert.match(await page.locator('#view [data-track] p').innerText(),/Nrg \/ Group · 1995/);const styling=await link().evaluate(el=>{const link=getComputedStyle(el),text=getComputedStyle(el.parentElement);return {linkColor:link.color,textColor:text.color,linkFont:link.font,textFont:text.font,decoration:link.textDecorationLine};});assert.equal(styling.linkColor,styling.textColor);assert.equal(styling.linkFont,styling.textFont);assert.equal(styling.decoration,'none');if(!phone){await link().hover();assert.equal(await link().evaluate(el=>getComputedStyle(el).textDecorationLine),'none');}const hit=await link().boundingBox();assert(hit.width>=24&&hit.height>=24);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const linkedMetrics=await subtitleMetrics();await page.screenshot({path:phone?'/tmp/shallowmod-search-composer-phone.png':'/tmp/shallowmod-search-composer-desktop.png'});assert.equal(await page.evaluate(()=>shallowmod.player.current),null);
  if(phone)await link().tap();else await link().click();
  assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/Ache');const nested=page.locator('#view .dir-list').getByText('coop-Nrg',{exact:true});assert(await nested.isVisible());
  assert.equal(await page.locator('[data-search-composer]').count(),0);assert.equal(await page.evaluate(()=>shallowmod.player.current),null);assert.equal(downloads,0);
  await nested.click();const plainMetrics=await subtitleMetrics();assert.equal(linkedMetrics.text,plainMetrics.text);assert.equal(linkedMetrics.color,plainMetrics.color);assert.equal(linkedMetrics.font,plainMetrics.font);for(const key of ['top','height','rowHeight','letterTop','yearTop'])assert(Math.abs(linkedMetrics[key]-plainMetrics[key])<0.51,`${key} differs: ${linkedMetrics[key]} vs ${plainMetrics[key]}`);await page.click('#back');
  await page.click('#back');assert.equal(await page.locator('ion-searchbar input').inputValue(),'collab');
  await page.locator('ion-searchbar input').focus();let reached=false;
  for(let i=0;i<20;i++){await page.keyboard.press('Tab');if(await link().evaluate(el=>document.activeElement===el)){reached=true;break;}}
  assert(reached,'composer link must be reachable by keyboard');assert(await link().evaluate(el=>el.matches(':focus-visible')));
  assert.notEqual(await link().evaluate(el=>getComputedStyle(el).outlineStyle),'none');await page.keyboard.press('Enter');
  assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/Ache');assert.equal(await page.evaluate(()=>shallowmod.player.current),null);assert.equal(downloads,0);await page.click('#back');assert.equal(await page.locator('ion-searchbar input').inputValue(),'collab');
  await page.locator('[data-menu]').first().click();const sheet=page.locator('ion-action-sheet:visible').last();await sheet.waitFor({state:'visible'});const dismissed=sheet.evaluate(el=>el.onDidDismiss());await sheet.getByText('Cancel',{exact:true}).click();await dismissed;assert.equal(downloads,0);
  if(phone){
   await page.setViewportSize({width:320,height:700});await search('another');const long=page.locator('[data-search-composer]');assert(await long.isVisible());assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   assert(await long.evaluate(el=>el.getBoundingClientRect().width<=el.closest('ion-label').getBoundingClientRect().width));
   await page.locator('[data-menu]').first().click();const longSheet=page.locator('ion-action-sheet:visible').last();await longSheet.waitFor({state:'visible'});const longDismissed=longSheet.evaluate(el=>el.onDidDismiss());await longSheet.getByText('Cancel',{exact:true}).click();await longDismissed;
   await long.tap();assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/Ache');assert.equal(downloads,0);await page.click('#back');
   await search('collision');const short=page.getByRole('link',{name:'A, open Modland composer directory A'}),shortHit=await short.boundingBox();assert(shortHit.width>=24&&shortHit.height>=24);await short.tap();assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/A');await page.click('#back');
   await page.locator('ion-searchbar input').fill('no-such-module-xyz');await page.locator('#view .empty').waitFor({state:'visible'});assert.equal(await page.locator('[data-search-composer]').count(),0);
   await search('evil');assert.equal(await page.locator('#view img').count(),0);await page.locator('[data-search-composer]').tap();assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/<img src=x onerror=1>');assert.equal(await page.locator('#view img').count(),0);await page.click('#back');
   await search('unknown');await page.locator('[data-search-composer]').tap();assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/_unknown');await page.click('#back');await page.setViewportSize({width:390,height:844});
  }
  await search('collab');const request=page.waitForRequest(r=>r.url().includes('/Ache/coop-Nrg/collab.mod'));if(phone){const point=await page.locator('#view [data-track] p').evaluate(el=>{const text=[...el.childNodes].find(n=>n.nodeType===Node.TEXT_NODE&&n.textContent.includes('1995'));const range=document.createRange();range.selectNodeContents(text);const r=range.getBoundingClientRect();return {x:r.right-3,y:r.y+r.height/2};});await page.touchscreen.tap(point.x,point.y);}else await page.locator('#view [data-track] h2').first().click();await request;
  await page.waitForFunction(()=>shallowmod.player.current?.path==='Protracker/Ache/coop-Nrg/collab.mod'&&shallowmod.player.state==='playing',{timeout:30000});
  const before=downloads,queue=await page.evaluate(()=>shallowmod.player.queue.map(t=>t.path)),generation=await page.evaluate(()=>shallowmod.player.generation);await link().click();
  assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/Ache');assert.equal(await page.evaluate(()=>shallowmod.player.current.path),'Protracker/Ache/coop-Nrg/collab.mod');assert.equal(await page.evaluate(()=>shallowmod.player.state),'playing');assert.equal(await page.evaluate(()=>shallowmod.player.generation),generation);assert.deepEqual(await page.evaluate(()=>shallowmod.player.queue.map(t=>t.path)),queue);assert.equal(downloads,before);
 } finally {await page.close();}
}

async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`;
 const browser=await chromium.launch({executablePath:executable,headless:true,args:['--autoplay-policy=no-user-gesture-required']});
 const errors=[];
 try{
  await shortcutChecks(browser,url,errors,true);await shortcutChecks(browser,url,errors,false);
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
  console.log('Browse: composer shortcuts, phone and desktop keyboard access, special names, pagination, playback and back navigation passed.');
 } finally {await browser.close();server.closeAllConnections();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;server.closeAllConnections();server.close();});
