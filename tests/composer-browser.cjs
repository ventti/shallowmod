// Public composer names are optional, current, safely rendered and never cached offline.
const {chromium}=require('playwright-core');
const {existsSync,createReadStream}=require('node:fs');
const path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const executable=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if(!executable)throw Error('Set CHROME_PATH to Chrome or Chromium.');
const root=path.resolve(process.env.SHALLOWMOD_WEB_ROOT||path.resolve(__dirname,'..'));
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.wasm':'application/wasm'};
const server=http.createServer((req,res)=>{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname),file=path.resolve(root,'.'+(name==='/'?'/index.html':name));if(!file.startsWith(root+path.sep))return res.writeHead(403).end();res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');const input=createReadStream(file);input.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});input.pipe(res);});
const index={tracks:[['Protracker/Alice/one.mod',2108],['Protracker/Alice/two.mod',2108],['Protracker/Bob/one.mod',2108]]};
const mod=Buffer.alloc(1084+1024);mod.write('M.K.',1080);mod[950]=1;
const nameData=(verified=new Date().toISOString())=>({version:1,verified,names:{Alice:[1,'Alex <img src=x onerror=1>'],Bob:[2,'unbroken'.repeat(50)]}});
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`,browser=await chromium.launch({executablePath:executable,headless:true}),errors=[];
 try{
  for(const phone of [true,false]){
   const page=await browser.newPage({viewport:phone?{width:320,height:700}:{width:1440,height:900},hasTouch:phone,isMobile:phone});page.on('pageerror',e=>errors.push(e.message));
   let payload=nameData(),fail=false,delay=false,release=null,requests=0;
   await page.addInitScript(()=>{const original=window.fetch;window.nameFetchModes=[];window.fetch=function(input,options){if(String(input).includes('data/composers.json'))window.nameFetchModes.push(options?.cache);return original.apply(this,arguments);};});
   await page.route('**/data/index.json',r=>r.fulfill({json:index}));
   await page.route('**/data/composers.json',async r=>{requests++;if(delay)await new Promise(resolve=>release=resolve);try{if(fail)await r.fulfill({status:503,body:''});else await r.fulfill({json:payload});}catch{}});
   await page.route('https://modland.com/pub/modules/**',r=>r.fulfill({status:206,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Expose-Headers':'Content-Range','Content-Range':`bytes 0-1083/${mod.length}`},body:mod.subarray(0,1084)}));
   let visit=0;const song=folder=>url+`?visit=${++visit}#/track/Protracker/${folder}/one.mod`;
   const open=async folder=>{await page.goto(song(folder));await page.waitForSelector('[data-track-author]');await page.click('[data-track-author]');await page.locator('.composer-head').waitFor();};
   await open('Alice');await page.getByText('Alex <img src=x onerror=1> · 2 modules',{exact:true}).waitFor();assert.equal(await page.locator('.composer-name').innerText(),'Alice');assert.equal(await page.locator('.composer-meta img').count(),0);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert(await page.locator('[data-composer-folder]').isVisible());assert.equal(await page.evaluate(()=>shallowmod.player.current),null);
   await page.screenshot({path:phone?'/tmp/shallowmod-composer-name-phone.png':'/tmp/shallowmod-composer-name-desktop.png'});
   await page.click('[data-composer-folder]');assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/Alice');await page.click('#back');await page.getByText('Alex <img src=x onerror=1> · 2 modules',{exact:true}).waitFor();
   if(!phone){const folder=page.locator('[data-composer-folder] button');await folder.focus();assert(await folder.evaluate(el=>el.getRootNode().activeElement===el));await page.keyboard.press('Enter');assert.equal(await page.locator('.breadcrumb').innerText(),'Protracker/Alice');}
   await open('Bob');await page.getByText('unbroken'.repeat(50)+' · 1 module',{exact:true}).waitFor();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   payload=nameData(new Date(Date.now()-73*3600000).toISOString());await open('Alice');await page.waitForTimeout(250);assert.equal(await page.locator('.composer-meta').innerText(),'2 modules');
   payload=nameData(new Date(Date.now()+600000).toISOString());await open('Alice');await page.waitForTimeout(250);assert.equal(await page.locator('.composer-meta').innerText(),'2 modules');
   payload={version:1,verified:new Date().toISOString(),names:{}};await open('Alice');await page.waitForTimeout(250);assert.equal(await page.locator('.composer-meta').innerText(),'2 modules');
   fail=true;await open('Alice');await page.waitForTimeout(250);assert.equal(await page.locator('.composer-meta').innerText(),'2 modules');fail=false;
   payload=nameData();delay=true;await open('Alice');await page.waitForFunction(()=>document.querySelector('.composer-head .composer-meta')?.textContent==='2 modules');await page.waitForTimeout(100);assert(release,'delayed name request did not start');await page.click('#back');assert.equal(await page.locator('.composer-name').innerText(),'one');release();await page.waitForTimeout(200);assert.equal(await page.locator('.composer-name').innerText(),'one');assert(!((await page.locator('#view').innerText()).includes('Alex <img')));assert(requests>=7);assert((await page.evaluate(()=>window.nameFetchModes)).every(mode=>mode==='no-store'));
   await page.close();
  }
  assert.deepEqual(errors,[]);console.log('Composer names: phone, desktop, keyboard, long text, expiry, failures and navigation passed.');
 }finally{await browser.close();server.closeAllConnections();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;server.closeAllConnections();server.close();});
