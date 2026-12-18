// Exercise repeat through the actual Now Playing button with local MOD fixtures.
const {chromium}=require('playwright-core');
const {existsSync,createReadStream}=require('node:fs');
const path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const chrome=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if(!chrome)throw Error('Set CHROME_PATH to Chrome or Chromium.');
const root=path.resolve(process.env.SHALLOWMOD_WEB_ROOT||path.join(__dirname,'..'));
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.svg':'image/svg+xml','.png':'image/png'};
const server=http.createServer((req,res)=>{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname),file=path.resolve(root,'.'+(name==='/'?'/index.html':name));if(!file.startsWith(root+path.sep))return res.writeHead(403).end();res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');const stream=createReadStream(file);stream.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});stream.pipe(res);});
function fixture(stop=false){
 const b=Buffer.alloc(1084+1024+62);b.write('M.K.',1080);b[950]=1;b[43]=31;b[45]=64;b[49]=31;
 for(let i=0;i<62;i++)b[2108+i]=i<31?100:156;
 b.set([1,0xac,0x10,0],1084);b.set([0,0,15,3],1088); // play at speed 3
 const row=1084+12*16;
 if(stop)b.set([0,0,15,0],row);else{b.set([0,0,11,0],row);b.set([0,0,13,1],row+4);}
 return b;
}
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}/`;
 const browser=await chromium.launch({executablePath:chrome,headless:true,args:['--autoplay-policy=no-user-gesture-required']});
 try{
  for(const width of [1440,390]){
   const p=await browser.newPage({viewport:{width,height:900}}),errors=[];let downloads=0,stopDownloads=0;
   p.on('pageerror',e=>errors.push(e.message));
   await p.route('https://modland.com/pub/modules/**',r=>{
    const stop=r.request().url().includes('stop.mod'),count=stop?++stopDownloads:++downloads;
    return r.fulfill({status:count===1?200:503,headers:{'Access-Control-Allow-Origin':'*'},body:count===1?fixture(stop):''});
   });
   await p.goto(base);await p.waitForSelector('.home .chips');
   await p.evaluate(()=>{const player=shallowmod.player;window.changes=0;player.addEventListener('track',()=>window.changes++);player.setQueue([{path:'Protracker/Test/loop.mod',title:'Loop',author:'Test',dir:'Protracker/Test'}],0,false);});
   await p.waitForFunction(()=>shallowmod.player.state==='paused');
   if(width<992){await p.click('#mini');await p.waitForSelector('#np-repeat:visible');}
   await p.click('#np-play');await p.waitForFunction(()=>shallowmod.player.state==='playing');
   await p.click('#np-repeat');assert.equal(await p.locator('#np-repeat').getAttribute('data-mode'),'all');
   assert.equal(await p.locator('#np-repeat').getAttribute('aria-label'),'Repeat: playlist');assert.equal(await p.locator('#np-repeat').getAttribute('title'),'Repeat: playlist');
   const start=await p.evaluate(()=>({duration:shallowmod.player.duration,id:shallowmod.player.scheduleId}));
   await p.waitForTimeout((start.duration+.5)*1000);
   const actual=await p.evaluate(()=>({state:shallowmod.player.state,message:shallowmod.player.message,position:shallowmod.player.position,stream:shallowmod.player.streamPosition,id:shallowmod.player.scheduleId,changes:window.changes,mode:shallowmod.player.repeat}));
   assert.equal(actual.state,'playing',`repeat-all must keep a single natural loop playing: ${JSON.stringify(actual)}`);
   assert(actual.stream>start.duration,'the real replay stream must pass the loop boundary');
   assert.equal(actual.id,start.id,'the loop must not restart scheduled audio');assert.equal(actual.changes,1);assert.equal(downloads,1);
   await p.locator('#np-repeat').focus();await p.keyboard.press('Space');assert.equal(await p.locator('#np-repeat').getAttribute('data-mode'),'one');
   assert.equal(await p.evaluate(()=>shallowmod.player.state),'playing','keyboard activation must not pause playback');
   assert.equal(await p.evaluate(()=>localStorage.getItem('shallowmod.repeat')),'one');
   assert.equal(await p.evaluate(()=>shallowmod.player.scheduleId),start.id,'repeat-one and repeat-all must not interrupt a single natural loop');
   assert.match(await p.locator('#np-repeat').getAttribute('aria-label'),/this (tune|track)/i);
   assert.match(await p.locator('#np-repeat').evaluate(el=>getComputedStyle(el,'::after').content),/1/);
   // F00 is a real stop, but repeating the same one-item queue must not download again.
   await p.keyboard.press('Enter');assert.equal(await p.evaluate(()=>shallowmod.player.repeat),'off');
   await p.click('#np-repeat');assert.equal(await p.evaluate(()=>shallowmod.player.repeat),'all');
   await p.evaluate(()=>{const player=shallowmod.player;window.stopEnds=0;const ended=player.ended.bind(player);player.ended=()=>{window.stopEnds++;ended();};player.setQueue([{path:'Protracker/Test/stop.mod',title:'Stop',author:'Test',dir:'Protracker/Test'}]);});
   await p.waitForFunction(()=>window.stopEnds>=2||shallowmod.player.state==='error',{timeout:10000});
   assert.equal(await p.evaluate(()=>shallowmod.player.state),'playing','F00 repeat-all must restart without downloading the same file');
   assert.equal(stopDownloads,1);assert.deepEqual(errors,[]);await p.close();
  }
  // Repeat-all on a multi-track queue advances from its last track back to its first.
  const p=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.route('https://modland.com/pub/modules/**',r=>r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*'},body:fixture(r.request().url().includes('stop'))}));
  await p.goto(base);await p.waitForSelector('.home .chips');
  await p.evaluate(()=>{const player=shallowmod.player;window.item=n=>({path:`Protracker/Test/${n}.mod`,title:n,author:'Test',dir:'Protracker/Test'});window.visited=[];player.addEventListener('track',()=>window.visited.push(player.index));player.setQueue([item('first'),item('last')],1);});
  await p.waitForFunction(()=>shallowmod.player.state==='playing');await p.click('#np-repeat');
  await p.waitForFunction(()=>shallowmod.player.index===0&&shallowmod.player.state==='playing',{timeout:10000});
  assert.deepEqual((await p.evaluate(()=>window.visited)).slice(0,2),[1,0]);assert.equal(await p.evaluate(()=>shallowmod.player.repeat),'all');
  // If repeat is pressed exactly at an F00 boundary, apply the new mode before ending the queue.
  await p.click('#np-repeat');await p.click('#np-repeat');assert.equal(await p.evaluate(()=>shallowmod.player.repeat),'off');
  await p.evaluate(()=>{window.visited=[];shallowmod.player.setQueue([item('stop-first'),item('stop-last')],1);});
  await p.waitForFunction(()=>shallowmod.player.state==='playing');
  await p.evaluate(()=>{const player=shallowmod.player;player.anchorTime=player.audio.currentTime-player.streamEnd-.01;document.querySelector('#np-repeat').click();});
  await p.waitForFunction(()=>shallowmod.player.index===0&&shallowmod.player.state==='playing',{timeout:10000});
  assert.deepEqual((await p.evaluate(()=>window.visited)).slice(0,2),[1,0]);assert.equal(await p.evaluate(()=>shallowmod.player.repeat),'all');
  // The same last-instant switch must preserve a single natural tracker stream.
  await p.click('#np-repeat');await p.click('#np-repeat');
  await p.evaluate(()=>{window.visited=[];shallowmod.player.setQueue([item('solo')]);});await p.waitForFunction(()=>shallowmod.player.state==='playing');
  await p.evaluate(()=>{const player=shallowmod.player;player.anchorTime=player.audio.currentTime-player.duration-.01;document.querySelector('#np-repeat').click();});
  await p.waitForFunction(()=>shallowmod.player.state==='playing'&&shallowmod.player.streamPosition>shallowmod.player.duration,{timeout:10000});
  assert.deepEqual(await p.evaluate(()=>window.visited),[0]);assert.equal(await p.evaluate(()=>shallowmod.player.repeat),'all');assert.deepEqual(errors,[]);
  await p.close();console.log('Repeat button: phone, desktop, single-track playback, queue wrap and end-boundary switch passed.');
 }finally{await browser.close();server.closeAllConnections();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;server.closeAllConnections();server.close();});
