// Exercise timed source fallback through the real player and Song info UI.
const {chromium}=require('playwright-core');
const {createHash}=require('node:crypto');
const {existsSync,createReadStream}=require('node:fs');
const path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const executable=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if(!executable)throw Error('Set CHROME_PATH to Chrome or Chromium.');
const root=path.resolve(process.env.SHALLOWMOD_WEB_ROOT||path.join(__dirname,'..'));
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.wasm':'application/wasm'};
const server=http.createServer((req,res)=>{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname),safe=name==='/'||/^\/(js|css|assets|icons)\/[^/]+$/.test(name);if(!safe)return res.writeHead(404).end();const file=path.resolve(root,'.'+(name==='/'?'/index.html':name));if(!file.startsWith(root+path.sep))return res.writeHead(403).end();res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');const input=createReadStream(file);input.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});input.pipe(res);});
const file=Buffer.alloc(1084+1024+64);file.write('Fallback module',0);file.write('Fallback sample',20);file.write('M.K.',1080);file[950]=1;file[43]=32;file[45]=64;file[49]=32;for(let i=0;i<64;i++)file[2108+i]=i<32?100:156;file.set([1,0xac,0x10,0],1084);
const md5=createHash('md5').update(file).digest('hex'),matched='Protracker/Test/matched.mod',historic='Protracker/Test/historic #%.mod',plain='Protracker/Test/plain.mod',other='Protracker/Test/other.mod';
const index={tracks:[[matched,file.length],[historic,file.length],[plain,file.length],[other,file.length]],modarchive:{version:2,records:{[matched]:{id:101,size:file.length,title:'Matched',genre:'',md5}}},archive_checksums:{version:1,records:{[historic]:md5}}};
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}/`;
 const browser=await chromium.launch({executablePath:executable,headless:true,args:['--autoplay-policy=no-user-gesture-required']});
 try{
  for(const phone of [true,false]){
   const context=await browser.newContext({viewport:phone?{width:320,height:700}:{width:1440,height:900},hasTouch:phone,isMobile:phone,serviceWorkers:'block'}),page=await context.newPage(),errors=[],requests=[];
   page.on('pageerror',error=>errors.push(error.message));
   await context.addCookies([{name:'private-test',value:'must-not-send',domain:'api.modarchive.org',path:'/'}]);
   let primary='fail',mirror='good';
   await page.route('**/data/index.json',route=>route.fulfill({json:index}));
   await page.route('**/data/composers.json',route=>route.fulfill({status:404,body:''}));
   await page.route('https://modland.com/pub/modules/**',async route=>{
    requests.push({source:'primary',url:route.request().url(),headers:route.request().headers()});
    if(primary==='stall')await new Promise(resolve=>setTimeout(resolve,6500));
    try{if(primary==='good')await route.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*','Content-Length':String(file.length)},body:file});else await route.fulfill({status:503,headers:{'Access-Control-Allow-Origin':'*'},body:''});}catch{}
   });
   await page.route('https://api.modarchive.org/**',async route=>{
    requests.push({source:'mirror',url:route.request().url(),headers:route.request().headers()});
    const data=Buffer.from(file);if(mirror==='bad')data[0]^=1;
    await route.fulfill({status:mirror==='unavailable'?404:200,headers:{'Access-Control-Allow-Origin':'*'},body:mirror==='unavailable'?'':data});
   });
   await page.route('https://ftp.modland.com/pub/modules/**',async route=>{
    requests.push({source:'alias',url:route.request().url(),headers:route.request().headers()});
    await route.fulfill({status:mirror==='unavailable'?404:200,headers:{'Access-Control-Allow-Origin':'*'},body:mirror==='unavailable'?'':file});
   });
   await page.route('https://archive.org/download/**',async route=>{
    requests.push({source:'archive',url:route.request().url(),headers:route.request().headers()});
    await route.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*'},body:file});
   });
   try{
    // A failed range request uses a complete, checksum-verified alternate file.
    await page.goto(base+'#/track/'+matched.split('/').map(encodeURIComponent).join('/'));
    await page.getByText('Fallback sample',{exact:true}).waitFor({timeout:20000});
    assert.equal(requests[0].headers.range,'bytes=0-1083');assert.equal(requests[1].source,'mirror');
    assert.equal(requests[1].headers.range,undefined);assert(!requests[1].headers.cookie,'mirror requests must omit cookies');
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    // A changed mirror copy must fail instead of playing a different file.
    requests.length=0;mirror='bad';await page.click('[data-track-play]');
    await page.waitForFunction(()=>shallowmod.player.state==='error',{timeout:20000});
    assert.match(await page.evaluate(()=>shallowmod.player.message),/does not match/);
    assert.equal(requests[0].source,'primary');assert.equal(requests[1].source,'mirror');
    if(phone){await page.click('#mini');await page.waitForSelector('#np-retry:visible');}
    mirror='good';await page.click('#np-retry');await page.waitForFunction(()=>shallowmod.player.state==='playing',{timeout:20000});
    assert.equal(await page.evaluate(()=>shallowmod.player.moduleInfo.header.title),'Fallback module');
    await page.evaluate(()=>shallowmod.player.pause());
    if(phone){await page.locator('#np-modal').evaluate(el=>el.dismiss());await page.waitForSelector('#np-modal',{state:'hidden'});}
    // The historical snapshot is used only with a verified catalogue checksum.
    requests.length=0;await page.goto(base+'#/track/'+historic.split('/').map(encodeURIComponent).join('/'));
    await page.getByText('Fallback sample',{exact:true}).waitFor({timeout:20000});
    assert.deepEqual(requests.slice(0,2).map(x=>x.source),['primary','archive']);
    assert.match(requests[1].url,/historic%20%23%25\.mod$/);assert.equal(requests[1].headers.range,undefined);
    requests.length=0;await page.click('[data-track-play]');await page.waitForFunction(()=>shallowmod.player.state==='playing',{timeout:20000});
    assert.deepEqual(requests.slice(0,2).map(x=>x.source),['primary','archive']);
    await page.evaluate(()=>shallowmod.player.pause());
    // Without an identity match the alternate Modland hostname is used.
    requests.length=0;await page.evaluate(item=>shallowmod.player.setQueue([item]),{path:plain,title:'Plain',author:'Test',dir:'Protracker/Test'});
    await page.waitForFunction(()=>shallowmod.player.state==='playing'&&shallowmod.player.current?.title==='Plain',{timeout:20000});
    assert.deepEqual(requests.slice(0,2).map(x=>x.source),['primary','alias']);
    await page.evaluate(()=>shallowmod.player.pause());
    // Both failures remain recoverable through Retry.
    requests.length=0;mirror='unavailable';await page.evaluate(item=>shallowmod.player.setQueue([item]),{path:plain,title:'Plain',author:'Test',dir:'Protracker/Test'});
    await page.waitForFunction(()=>shallowmod.player.state==='error',{timeout:20000});assert.match(await page.evaluate(()=>shallowmod.player.message),/HTTP 503.*fallback failed.*404/);
    assert.deepEqual(requests.slice(0,2).map(x=>x.source),['primary','alias']);
    // Track changes abort a pending download without trying its mirror.
    requests.length=0;primary='stall';mirror='good';
    await page.evaluate(({matched,size,md5})=>{const p=shallowmod.player;window.testMessages=[];p.addEventListener('state',()=>window.testMessages.push(p.message));p.setQueue([{path:matched,size,title:'Slow',author:'Test',modarchive:{id:101,md5}}]);},{matched,size:file.length,md5});
    await page.waitForFunction(()=>shallowmod.player.state==='loading');await page.waitForTimeout(100);
    primary='good';await page.evaluate(item=>shallowmod.player.setQueue([item]),{path:other,title:'Next',author:'Test',dir:'Protracker/Test'});
    await page.waitForFunction(()=>shallowmod.player.state==='playing'&&shallowmod.player.current?.title==='Next',{timeout:20000});
    await page.waitForTimeout(350);assert.equal(requests.filter(x=>x.source==='mirror').length,0,'cancelled tracks must not query the mirror');
    // A genuinely stalled primary retries after the five-second inactivity timeout.
    requests.length=0;primary='stall';await page.evaluate(({matched,size,md5})=>{const p=shallowmod.player;window.testMessages=[];p.setQueue([{path:matched,size,title:'Timeout',author:'Test',modarchive:{id:101,md5}}]);},{matched,size:file.length,md5});
    const started=Date.now();await page.waitForFunction(()=>shallowmod.player.state==='playing'&&shallowmod.player.current?.title==='Timeout',{timeout:20000});
    const elapsed=Date.now()-started;assert(elapsed>=4500&&elapsed<15000,`timeout elapsed ${elapsed}ms`);
    assert.deepEqual(requests.slice(0,2).map(x=>x.source),['primary','mirror']);
    assert((await page.evaluate(()=>window.testMessages)).some(x=>x==='Trying The Mod Archive…'));
    assert.deepEqual(errors,[]);
   }finally{await context.close();}
  }
  console.log('Archive fallback: phone, desktop, timeout, cancellation, verified mirrors, Song info and retry passed.');
 }finally{await browser.close();server.closeAllConnections();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;server.closeAllConnections();server.close();});
