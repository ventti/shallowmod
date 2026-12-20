// Exercise persistent sound controls and the actual Web Audio graph with a local MOD fixture.
const {chromium}=require('playwright-core');
const {existsSync,createReadStream}=require('node:fs');
const path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const chrome=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if(!chrome)throw Error('Set CHROME_PATH to Chrome or Chromium.');
const root=path.resolve(process.env.SHALLOWMOD_WEB_ROOT||path.join(__dirname,'..'));
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.wasm':'application/wasm','.svg':'image/svg+xml'};
const server=http.createServer((req,res)=>{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname),file=path.resolve(root,'.'+(name==='/'?'/index.html':name));if(!file.startsWith(root+path.sep))return res.writeHead(403).end();res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');const stream=createReadStream(file);stream.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});stream.pipe(res);});
const fixture=Buffer.alloc(1084+1024+64);fixture.write('Sound fixture',0);fixture.write('M.K.',1080);fixture[950]=1;fixture[43]=32;fixture[45]=64;fixture[49]=32;for(let i=0;i<64;i++)fixture[2108+i]=i<32?100:156;fixture.set([1,0xac,0x10,0],1084);fixture[1090]=14;fixture[1091]=1; // E01: LED off
const item={path:'Protracker/Test/sound.mod',title:'Sound fixture',author:'Test'};
const difference=(a,b)=>a.reduce((sum,x,i)=>sum+Math.abs(x-b[i]),0)/a.length;
async function checkMediaSession(browser,url,item,fixture,useStream,errors){
 const page=await browser.newPage();
 page.on('pageerror',error=>errors.push(error.message));
 try {
  await page.addInitScript(stream=>{
   Object.defineProperty(navigator,'audioSession',{value:stream?{}:undefined,configurable:true});
   const session=navigator.mediaSession, register=session.setActionHandler.bind(session);
   window.mediaActions={};
   session.setActionHandler=(action,handler)=>{
    register(action,handler);
    window.mediaActions[action]=handler;
   };
  },useStream);
  await page.route('https://modland.com/pub/modules/**',route=>route.fulfill({
   status:200,headers:{'Access-Control-Allow-Origin':'*'},body:fixture,
  }));
  await page.goto(url);
  await page.evaluate(item=>shallowmod.player.setQueue([item,{...item,path:'Protracker/Test/next.mod',title:'Next module'}]),item);
  await page.waitForFunction(()=>shallowmod.player.state==='playing'&&navigator.mediaSession.metadata?.artwork.length);
  assert.equal(await page.evaluate(()=>navigator.mediaSession.metadata.title),item.title);
  assert.equal(await page.evaluate(()=>navigator.mediaSession.metadata.artist),item.author);
  await page.waitForFunction(()=>!shallowmod.player.sessionAudio.paused);
  assert.equal(await page.evaluate(()=>Boolean(shallowmod.player.sessionAudio.srcObject)),useStream);
  assert.equal(await page.evaluate(()=>navigator.audioSession?.type),useStream?'playback':undefined);

  await page.evaluate(()=>{mediaActions.pause();mediaActions.pause();});
  assert.equal(await page.evaluate(()=>shallowmod.player.state),'paused');
  assert.equal(await page.evaluate(()=>navigator.mediaSession.playbackState),'paused');
  assert(await page.evaluate(()=>shallowmod.player.sessionAudio.paused));
  await page.evaluate(()=>mediaActions.seekto({seekTime:1}));
  assert.equal(await page.evaluate(()=>shallowmod.player.position),1);
  await page.evaluate(()=>{mediaActions.play();mediaActions.play();});
  await page.waitForFunction(()=>shallowmod.player.state==='playing');
  await page.evaluate(()=>shallowmod.player.sessionAudio.pause());
  await page.waitForFunction(()=>shallowmod.player.state==='paused');
  await page.evaluate(()=>shallowmod.player.sessionAudio.play());
  await page.waitForFunction(()=>shallowmod.player.state==='playing');

  await page.evaluate(()=>mediaActions.nexttrack());
  await page.waitForFunction(()=>shallowmod.player.state==='playing'&&navigator.mediaSession.metadata?.title==='Next module');
  await page.evaluate(()=>mediaActions.previoustrack());
  await page.waitForFunction(title=>shallowmod.player.state==='playing'&&navigator.mediaSession.metadata?.title===title,item.title);
 } finally {
  await page.close();
 }
}
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`;
 const browser=await chromium.launch({executablePath:chrome,headless:true,args:['--autoplay-policy=no-user-gesture-required']}),errors=[];let downloads=0;
 async function pageFor(width=390){const p=await browser.newPage({viewport:{width,height:844}});p.on('pageerror',e=>errors.push(e.message));await p.route('https://modland.com/pub/modules/**',r=>{downloads++;return r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*'},body:fixture});});await p.goto(url);await p.waitForSelector('.home .chips');return p;}
 const sound=async p=>{await p.click('ion-tab-button[tab=settings]');await p.click('[data-settings="Sound"]');};
 const model=(p,value)=>p.locator(`#sound-model ion-segment-button[value="${value}"]`).click();
 const mix=(p,event,value)=>p.locator('#sound-mix').evaluate((el,{event,value})=>el.dispatchEvent(new CustomEvent(event,{detail:{value}})),{event,value});
 const pcm=p=>p.evaluate(async()=>Array.from((await shallowmod.player.chunk(0)).left.slice(2048,8192)));
 const samples=p=>p.evaluate(()=>window.soundLevels);
 try{
  const p=await pageFor(320);await sound(p);
  assert.equal(await p.locator('#sound-model').getAttribute('value'),'A500');assert.equal(await p.locator('#sound-mix-value').textContent(),'0%');assert(await p.locator('#sound-reset').evaluate(el=>el.disabled));assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  // Use the real Ionic slider, including keyboard input, not just synthetic events.
  const knob=p.locator('#sound-mix [role="slider"]');await knob.waitFor({state:'visible'});await knob.focus();await p.keyboard.press('ArrowRight');await p.waitForFunction(()=>shallowmod.player.stereoMix===1);assert.equal(await p.locator('#sound-mix-value').textContent(),'1%');await p.locator('#sound-reset').click();
  await p.evaluate(item=>shallowmod.player.setQueue([item]),item);await p.waitForFunction(()=>shallowmod.player.state==='playing'&&shallowmod.player.cache.size>0,{timeout:30000});
  const a500=await pcm(p);assert(a500.some(x=>Math.abs(x)>0.001));assert.equal(downloads,1);
  // Read both channels from the same Web Audio callback, avoiding analyser timing skew.
  await p.evaluate(()=>{const player=shallowmod.player,ac=player.audio,probe=ac.createScriptProcessor(2048,2,2);window.soundProbe=probe;probe.onaudioprocess=e=>{const a=e.inputBuffer.getChannelData(0),b=e.inputBuffer.getChannelData(1);let left=0,right=0,diff=0;for(let i=0;i<a.length;i++){left+=Math.abs(a[i]);right+=Math.abs(b[i]);diff+=Math.abs(a[i]-b[i]);}window.soundLevels={left:left/a.length,right:right/a.length,diff:diff/a.length};};player.mixOutput.connect(probe);probe.connect(ac.destination);});
  await p.waitForFunction(()=>window.soundLevels?.left>0.01);let audio=await samples(p);assert(audio.left>0.01,JSON.stringify(audio));assert(audio.right<audio.left*.01,JSON.stringify(audio));
  // Input previews immediately without saving or touching the renderer cache.
  await p.evaluate(()=>{window.cachedSoundChunk=shallowmod.player.cache.get(0);});await mix(p,'ionInput',100);assert.equal(await p.locator('#sound-mix-value').textContent(),'100%');assert.equal(await p.evaluate(()=>shallowmod.player.stereoMix),100);assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.sound')).stereoMix),0);assert(await p.evaluate(()=>shallowmod.player.cache.get(0)===window.cachedSoundChunk));
  await p.waitForFunction(()=>window.soundLevels?.left>0.005&&window.soundLevels?.diff<0.00001,{},{timeout:5000});audio=await samples(p);assert(audio.diff<0.00001,JSON.stringify(audio));
  await mix(p,'ionChange',100);assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.sound'))),{machineModel:'A500',stereoMix:100});
  const pos=await p.evaluate(()=>shallowmod.player.position);await model(p,'A1200');await p.waitForFunction(()=>shallowmod.player.model==='A1200'&&shallowmod.player.state==='playing'&&shallowmod.player.cache.size>0,{timeout:30000});assert((await p.evaluate(()=>shallowmod.player.position))>=pos-.2);const a1200=await pcm(p);assert(difference(a500,a1200)>0.0001,'model change must generate different PCM');assert.equal(downloads,1);
  await p.evaluate(()=>{shallowmod.player.toggle();shallowmod.player.seek(3);});assert.equal(await p.evaluate(()=>shallowmod.player.state),'paused');await model(p,'A500');assert.equal(await p.evaluate(()=>shallowmod.player.cache.size),0);assert.equal(await p.evaluate(()=>shallowmod.player.position),3);const back=await pcm(p);assert(difference(a500,back)<1e-7,'switching back must regenerate A500 samples');
  await p.evaluate(()=>shallowmod.player.toggle());await p.waitForFunction(()=>shallowmod.player.state==='playing'&&shallowmod.player.position>3,{timeout:30000});assert.equal(downloads,1);
  await model(p,'A1200');await mix(p,'ionInput',43);await mix(p,'ionChange',43);await p.reload();await p.waitForSelector('.home .chips');await sound(p);assert.equal(await p.locator('#sound-model').getAttribute('value'),'A1200');assert.equal(await p.locator('#sound-mix-value').textContent(),'43%');assert.equal(await p.evaluate(()=>shallowmod.player.model),'A1200');assert.equal(await p.evaluate(()=>shallowmod.player.stereoMix),43);
  await p.locator('#sound-mix [role=slider]').waitFor({state:'visible'});await p.screenshot({path:'/tmp/shallowmod-sound-phone.png'});await p.locator('#sound-reset').click();assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.sound'))),{machineModel:'A500',stereoMix:0});assert.equal(await p.locator('#sound-mix-value').textContent(),'0%');assert(await p.locator('#sound-reset').evaluate(el=>el.disabled));await p.close();
  // Switch models while the worker is still initializing; the latest choice must win.
  const slow=await pageFor();let release,started;const pending=new Promise(r=>release=r), requested=new Promise(r=>started=r);
  await slow.route('**/assets/ust.wasm',async route=>{started();await pending;try{await route.continue();}catch{}});await sound(slow);await slow.evaluate(item=>shallowmod.player.setQueue([item]),item);await requested;await model(slow,'A1200');release();await slow.waitForFunction(()=>shallowmod.player.state==='playing'&&shallowmod.player.cache.size>0,{timeout:30000});assert(difference(a1200,await pcm(slow))<1e-7,'latest choice must be used after initialization');await slow.close();
  // A previously chosen ShallowSID-like accent remains intact; reset uses ShallowMOD's new default.
  const palette=await pageFor();await palette.evaluate(()=>localStorage.setItem('shallowmod.appearance',JSON.stringify({accentHue:200})));await palette.reload();await palette.waitForSelector('.home .chips');
  const colors=()=>palette.evaluate(()=>({background:getComputedStyle(document.body).getPropertyValue('--app-bg').trim(),surface:getComputedStyle(document.body).getPropertyValue('--app-surface').trim(),accent:getComputedStyle(document.body).getPropertyValue('--ion-color-primary-rgb').trim()}));
  assert.deepEqual(await colors(),{background:'#141b25',surface:'#1b2634',accent:'153, 214, 245'});await palette.click('ion-tab-button[tab=settings]');await palette.click('[data-settings="Appearance"]');assert.equal(await palette.locator('#accent-value').textContent(),'200°');await palette.click('#accent-reset');assert.equal((await colors()).accent,'243, 244, 246');assert.equal(await palette.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.appearance')).accentHue),-1);assert.equal(await palette.locator('#accent-value').textContent(),'Default');assert(await palette.locator('#accent-reset').evaluate(el=>el.disabled));await palette.reload();await palette.waitForSelector('.home .chips');assert.equal((await colors()).accent,'243, 244, 246');await palette.click('ion-tab-button[tab=settings]');await palette.click('[data-settings="Appearance"]');await palette.waitForTimeout(300);assert.equal((await colors()).accent,'243, 244, 246');assert.equal(await palette.locator('#accent-value').textContent(),'Default');await palette.close();
  await checkMediaSession(browser,url,item,fixture,false,errors);
  await checkMediaSession(browser,url,item,fixture,true,errors);
  assert.deepEqual(errors,[]);console.log('Sound and palette: browser audio, model changes, seek, persistence, loading race and phone layout passed.');
 }finally{await browser.close();server.closeAllConnections();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;server.closeAllConnections();server.close();});
