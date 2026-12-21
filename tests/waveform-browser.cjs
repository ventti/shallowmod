// Exercise the waveform with real worker PCM and the actual phone/desktop canvas.
const {chromium}=require('playwright-core');
const {existsSync,createReadStream}=require('node:fs');
const path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const chrome=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if(!chrome)throw Error('Set CHROME_PATH to Chrome or Chromium.');
const root=path.resolve(process.env.SHALLOWMOD_WEB_ROOT||path.join(__dirname,'..'));
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.wasm':'application/wasm','.svg':'image/svg+xml'};
const server=http.createServer((req,res)=>{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname),file=path.resolve(root,'.'+(name==='/'?'/index.html':name));if(!file.startsWith(root+path.sep))return res.writeHead(403).end();res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');const stream=createReadStream(file);stream.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});stream.pipe(res);});
function fixture(){
 const b=Buffer.alloc(1084+1024+64);b.write('Dynamics fixture',0);b.write('M.K.',1080);b[950]=1;b[43]=32;b[45]=64;b[49]=32;
 for(let i=0;i<64;i++)b[2108+i]=i<32?100:156;
 b.set([1,0xac,0x1c,0x40],1084); // Sample 1 at full volume.
 for(const [row,vol] of [[12,8],[24,48],[36,0],[48,32]])b.set([0,0,0x0c,vol],1084+row*16);
 return b;
}
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}/`;
 const browser=await chromium.launch({executablePath:chrome,headless:true,args:['--autoplay-policy=no-user-gesture-required']});
 try{
  for(const [width,dpr] of [[390,2],[1440,1]]){
   const p=await browser.newPage({viewport:{width,height:900},deviceScaleFactor:dpr,hasTouch:width<992,isMobile:width<992}),errors=[];p.on('pageerror',e=>errors.push(e.message));
   await p.addInitScript(()=>{
    const clear=CanvasRenderingContext2D.prototype.clearRect,fill=CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.clearRect=function(...args){if(this.canvas.id==='np-wave')window.waveBars=[];return clear.apply(this,args);};
    CanvasRenderingContext2D.prototype.fillRect=function(x,y,w,h){if(this.canvas.id==='np-wave')window.waveBars.push({x,y,w,h,color:this.fillStyle});return fill.call(this,x,y,w,h);};
   });
   await p.route('https://modland.com/pub/modules/**',r=>r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*'},body:fixture()}));
   await p.goto(base);await p.waitForSelector('.home .chips');
   await p.evaluate(()=>shallowmod.player.setQueue([{path:'Protracker/Test/dynamics.mod',title:'Dynamics fixture',author:'Test',dir:'Protracker/Test'}],0,false));
   await p.waitForFunction(()=>shallowmod.player.state==='paused');
   // The overview fills while paused, without populating the playback PCM cache.
   await p.waitForFunction(()=>{const player=shallowmod.player;return player.peaks.size===Math.ceil(player.totalFrames*10/player.audio.sampleRate)&&!player.waveWorker;},{timeout:30000});
   assert.equal(await p.evaluate(()=>shallowmod.player.cache.size),0);
   await p.evaluate(()=>{const player=shallowmod.player;player.peaks.clear();player.emit('peaks');});
   if(width<992){await p.click('#mini');await p.waitForSelector('#np-wave:visible');}
   const wave=p.locator('#np-wave');assert(await wave.isVisible());assert.equal(await wave.getAttribute('role'),'slider');assert.equal(await wave.getAttribute('aria-label'),'Seek');
   assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await p.waitForFunction(()=>window.waveBars?.length>10);
   const empty=await p.evaluate(()=>waveBars.map(b=>b.h));assert(empty.length>10);assert(empty.every(h=>h===2*dpr),'unrendered waveform starts as a flat line');
   // Render half of the fixture: the volume drops at 1.44 s and rises at 2.88 s.
   await p.evaluate(async()=>{const player=shallowmod.player;for(let i=0;i<4;i++)await player.chunk(i*player.audio.sampleRate);player.seek(2);});
   const actual=await p.evaluate(()=>({bars:waveBars,peaks:[...shallowmod.player.peaks],duration:shallowmod.player.duration,h:document.querySelector('#np-wave').height}));
   const levels=actual.peaks.map(([,v])=>v),loud=levels.slice(5,12).reduce((a,b)=>a+b,0)/7,quiet=levels.slice(17,24).reduce((a,b)=>a+b,0)/7,medium=levels.slice(32,38).reduce((a,b)=>a+b,0)/6;
   assert(loud>quiet*3,JSON.stringify({loud,quiet,medium}));assert(medium>quiet*2,JSON.stringify({loud,quiet,medium}));
   const barAt=t=>actual.bars[Math.floor(t/actual.duration*actual.bars.length)];
   assert(barAt(.8).h>barAt(2).h*2,'canvas must show the drop in volume');assert(barAt(3.4).h>barAt(2).h*2,'canvas must show the rise in volume');
   assert.notEqual(barAt(.8).color,barAt(3.4).color,'played and rendered bars have different colors');
   assert.notEqual(barAt(3.4).color,barAt(6).color,'rendered and pending bars have different colors');
   assert.equal(barAt(6).h,2*dpr,'unrendered bars stay flat');
   assert((await wave.getAttribute('aria-valuetext')).startsWith('0:02 of '));
   await p.screenshot({path:`/tmp/shallowmod-wave-${width}.png`});
   await p.setViewportSize({width:width-30,height:900});
   await p.waitForFunction(()=>{const c=document.querySelector('#np-wave');return c.width===Math.round(c.getBoundingClientRect().width*devicePixelRatio);});
   assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   // Keyboard and pointer seeking continue to use the same accessible control.
   await wave.focus();await p.keyboard.press('Home');assert.equal(await p.evaluate(()=>shallowmod.player.position),0);
   await p.keyboard.press('ArrowRight');assert.equal(await p.evaluate(()=>shallowmod.player.position),5);
   await p.keyboard.press('End');assert.equal(await p.evaluate(()=>shallowmod.player.position),actual.duration);
   await wave.click({position:{x:10,y:10}}); // Wait for the phone modal's opening animation to settle.
   const box=await wave.boundingBox(),y=box.y+box.height/2;
   if(width<992){
    const cdp=await p.context().newCDPSession(p);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+box.width*.25,y}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:box.x+box.width*.75,y}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();
   }else{
    await p.mouse.move(box.x+box.width*.25,y);await p.mouse.down();await p.mouse.move(box.x+box.width*.75,y);await p.mouse.up();
   }
   const pointed=await p.evaluate(()=>shallowmod.player.position);assert(Math.abs(pointed-actual.duration*.75)<.03,JSON.stringify({width,pointed,duration:actual.duration,box}));
   // One bar spans ten slices: it should represent their combined RMS, not the maximum.
   const combined=await p.evaluate(()=>{const player=shallowmod.player,c=document.querySelector('#np-wave'),count=waveBars.length;player.duration=count;player.position=0;player.peaks.clear();for(let i=0;i<10;i++)player.peaks.set(i,i===0?1:0);player.emit('peaks');return {bar:waveBars[0],height:c.height};});
   assert(Math.abs(combined.bar.h-combined.height*2.5/Math.sqrt(10))<.01,JSON.stringify(combined));
   assert.deepEqual(errors,[]);await p.close();
  }
  console.log('Waveform: real PCM dynamics, pending/played states, aggregation, touch, pointer, resize and keyboard on phone and desktop passed.');
 }finally{await browser.close();server.closeAllConnections();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;server.closeAllConnections();server.close();});
