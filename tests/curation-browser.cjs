// Exercise tag drafting, navigation and admin controls in phone and desktop layouts.
const {chromium}=require('playwright-core');
const {existsSync,createReadStream}=require('node:fs');
const path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const executable=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if(!executable)throw Error('Set CHROME_PATH to Chrome or Chromium');
const root=path.resolve(process.env.SHALLOWMOD_WEB_ROOT||path.resolve(__dirname,'..'));
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.wasm':'application/wasm'};
const server=http.createServer((req,res)=>{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname),file=path.resolve(root,'.'+(name==='/'?'/index.html':name));if(!file.startsWith(root+path.sep))return res.writeHead(403).end();res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');const input=createReadStream(file);input.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});input.pipe(res);});
const song='Protracker/Artist/song.mod';
const fixture={tracks:[[song,2108]],modarchive:{version:2,records:{[song]:{id:123,size:2108,title:'Example',genre:'Chiptune',md5:'a'.repeat(32)}}}};
async function check(browser,url,phone,errors){
 const page=await browser.newPage({viewport:phone?{width:320,height:700}:{width:1440,height:900},hasTouch:phone,isMobile:phone});page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/data/index.json',r=>r.fulfill({json:fixture}));
 await page.route('**/data/tags-index.json',r=>r.fulfill({status:404}));
 await page.route('**/data/composers.json',r=>r.fulfill({status:404}));
 const mod=Buffer.alloc(2108);mod.write('M.K.',1080);mod[950]=1;mod[1084+63*16+2]=15;
 await page.route('https://modland.com/pub/modules/**',r=>r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*'},body:mod}));
 await page.goto(url);await page.locator('.home').waitFor();
 await page.evaluate(()=>{
  const tags=shallowmod.tags;tags.state={cid:'a'.repeat(64),role:'curator',seed:'b'.repeat(64)};tags.curator={active:true,role:'curator'};
  tags.refresh=async()=>{};tags.save=async(path,changes)=>{window.savedChanges=changes;tags.live.set(path+'#0',{path,song:0,tags:changes[0].tags,removed:changes[0].removed,by:tags.cid,at:Date.now()});tags.dispatchEvent(new Event('change'));};tags.dispatchEvent(new Event('change'));
 });
 assert(await page.locator('ion-tab-button[tab=curation]').isVisible());
 await page.locator('ion-searchbar input').fill('Example');await page.locator('#view [data-menu]').first().click();
 await page.locator('ion-action-sheet:visible').last().getByText('Edit Tags',{exact:true}).click();await page.locator('#tag-modal [data-toggle-tag="chiptune"]').waitFor();
 const chip=()=>page.locator('#tag-modal [data-toggle-tag="chiptune"]');assert.equal(await chip().getAttribute('aria-checked'),'true');
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 if(phone)await chip().tap();else{await chip().focus();await page.keyboard.press('Space');await page.waitForFunction(()=>document.activeElement===document.querySelector('#tag-modal [data-toggle-tag=chiptune]'));}assert.equal(await chip().getAttribute('aria-checked'),'false');
 await page.locator('#tag-cancel').click();await page.waitForFunction(()=>!document.querySelector('#tag-modal').isOpen);assert.equal(await page.evaluate(()=>window.savedChanges),undefined);
 await page.locator('#view [data-menu]').first().click();await page.locator('ion-action-sheet:visible').last().getByText('Edit Tags',{exact:true}).click();await chip().waitFor();assert.equal(await chip().getAttribute('aria-checked'),'true');
 await chip().click();await page.locator('#tag-modal [data-toggle-tag="dark"]').click();await page.locator('#tag-done').click();
 await page.waitForFunction(()=>window.savedChanges?.[0]?.tags.includes('dark'));assert.deepEqual(await page.evaluate(()=>window.savedChanges[0].tags),['dark']);assert.deepEqual(await page.evaluate(()=>window.savedChanges[0].removed),['chiptune']);
 await page.waitForFunction(()=>document.querySelector('#view [data-track]')?.textContent.includes('Dark'));
 await page.locator('#view [data-menu]').first().click();await page.locator('ion-action-sheet:visible').last().getByText('Edit Tags',{exact:true}).click();await page.locator('#tag-modal [data-toggle-tag="dark"]').waitFor();
 await page.locator('#tag-modal [data-toggle-tag="dark"]').click();await page.locator('#tag-modal').evaluate(el=>el.dismiss());await page.waitForFunction(()=>window.savedChanges?.[0]?.tags.length===0);assert.deepEqual(await page.evaluate(()=>window.savedChanges[0].removed),['chiptune']);
 // A newer edit arriving while the sheet is open must not be overwritten.
 await page.locator('#view [data-menu]').first().click();await page.locator('ion-action-sheet:visible').last().getByText('Edit Tags',{exact:true}).click();await page.locator('#tag-modal [data-toggle-tag="dark"]').waitFor();
 await page.locator('#tag-modal [data-toggle-tag="dark"]').click();
 await page.evaluate(path=>{const t=shallowmod.tags;t.live.set(path+'#0',{path,song:0,tags:['funk'],by:'c'.repeat(64),at:Date.now()});},song);
 await page.locator('#tag-done').click();await page.getByText(/Tags changed while editing/).waitFor();assert.deepEqual(await page.evaluate(()=>window.savedChanges[0].tags),[]);
 // A failed live refresh stays in the dialog and never saves a draft.
 await page.evaluate(()=>{shallowmod.tags.refresh=async()=>{throw Error('offline');};});
 await page.locator('#view [data-menu]').first().click();await page.locator('ion-action-sheet:visible').last().getByText('Edit Tags',{exact:true}).click();
 await page.getByText(/Couldn't load tags: offline/).waitFor();assert(await page.locator('#tag-retry').isVisible());await page.locator('#tag-cancel').click();await page.waitForFunction(()=>!document.querySelector('#tag-modal').isOpen);
 await page.evaluate(()=>{shallowmod.tags.refresh=async()=>{};});
 // The same editor is available from Now Playing on desktop and phone.
 await page.locator('#view [data-track]').first().click();await page.waitForFunction(()=>!!shallowmod.player.current);
 if(phone)await page.locator('#mini').click();
 await page.locator('#np-tags [data-edit-tags]').click();await page.locator('#tag-modal [data-toggle-tag="funk"]').waitFor();await page.locator('#tag-cancel').click();await page.waitForFunction(()=>!document.querySelector('#tag-modal').isOpen);
 if(phone)await page.locator('#np-modal').evaluate(el=>el.dismiss());
 await page.evaluate(()=>{
  const tags=shallowmod.tags;tags.state.role='admin';tags.curator.role='admin';tags.definitions=async()=>tags.definitionCache||[];
  tags.invites=async()=>[];tags.addDefinition=async(label,group,description)=>{tags.definitionCache=[{id:'example-tag',label,group,description,by:tags.cid}];};
  tags.editDefinition=async(id,label,group,description)=>{tags.definitionCache=[{id,label,group,description,by:tags.cid}];};tags.dispatchEvent(new Event('change'));
 });
 await page.locator('ion-tab-button[tab=curation]').click();await page.locator('#manage-tags').waitFor();assert.equal(await page.locator('#title').innerText(),'Admin');
 await page.locator('#manage-tags').click();await page.locator('#definition-form').waitFor();await page.locator('#definition-form [name=label]').fill('Example tag');await page.locator('#definition-form input[value=Mood]').check();await page.locator('#definition-form [name=description]').fill('A test description');await page.locator('#definition-form [type=submit]').click();
 await page.locator('[data-definition="example-tag"]').waitFor();assert.match(await page.locator('[data-definition="example-tag"]').getAttribute('class'),/is-pending/);
 const definition=page.locator('[data-definition="example-tag"]');if(phone)await definition.tap();else{await definition.focus();await page.keyboard.press('Enter');}
 await page.locator('#definition-form [name=label]').fill('Changed tag');await page.locator('#definition-form [type=submit]').click();await page.getByText('Changed tag',{exact:true}).waitFor();
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.close();
}
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`,browser=await chromium.launch({executablePath:executable,headless:true}),errors=[];try{await check(browser,url,true,errors);await check(browser,url,false,errors);assert.deepEqual(errors,[]);console.log('Tag drafts, removal, cancellation, dismissal and admin editing passed on phone and desktop.');}finally{await browser.close();server.closeAllConnections();server.close();}})().catch(e=>{console.error(e);process.exitCode=1;server.closeAllConnections();server.close();});
