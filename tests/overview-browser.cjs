// Exercise the independent overview worker, including cancellation and fallback.
const {chromium}=require('playwright-core');
const {existsSync,createReadStream}=require('node:fs');
const path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const chrome=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if(!chrome)throw Error('Set CHROME_PATH to Chrome or Chromium.');
const root=path.resolve(process.env.SHALLOWMOD_WEB_ROOT||path.join(__dirname,'..'));
const types={'.js':'text/javascript','.wasm':'application/wasm'};
const server=http.createServer((req,res)=>{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname);if(name==='/test'){res.setHeader('Content-Type','text/html');return res.end('<!doctype html><title>Overview test</title>');}const file=path.resolve(root,'.'+name);if(!file.startsWith(root+path.sep))return res.writeHead(403).end();res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');const stream=createReadStream(file);stream.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});stream.pipe(res);});
function fixture(orders){
 const b=Buffer.alloc(1084+1024+64);b.write('M.K.',1080);b[950]=orders;b[43]=32;b[45]=64;b[49]=32;
 for(let i=0;i<64;i++)b[2108+i]=i<32?100:156;
 b.set([1,0xac,0x10,0],1084);return b;
}
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({executablePath:chrome,headless:true,args:['--autoplay-policy=no-user-gesture-required']});
 try{
  const p=await browser.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.route('https://modland.com/pub/modules/**',r=>r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*'},body:fixture(r.request().url().includes('short.mod')?1:32)}));
  await p.goto(`http://127.0.0.1:${server.address().port}/test`);
  await p.evaluate(async()=>{const {Player}=await import('/js/player.js');window.player=new Player();window.item=name=>({path:`Protracker/Test/${name}.mod`,title:name,author:'Test'});player.setQueue([item('long')],0,false);});
  await p.waitForFunction(()=>player.state==='paused'&&player.waveWorker&&player.peaks.size>0,{timeout:30000});
  assert((await p.evaluate(()=>player.duration))>200);
  assert.equal(await p.evaluate(()=>player.cache.size),0,'overview must not fill the PCM cache');
  // Seeking and starting audio should not cancel the independent renderer.
  await p.evaluate(()=>player.play());await p.waitForFunction(()=>player.state==='playing');
  const seek=await p.evaluate(()=>{window.beforeSeekWave=player.waveWorker;player.seek(25);return player.position;});assert.equal(seek,25);
  await p.waitForFunction(()=>player.state==='playing'&&player.position>25.1,{timeout:30000});
  assert(await p.evaluate(()=>player.waveWorker===beforeSeekWave||player.waveWorker===null));
  // Switching the sound model cancels the old overview and rebuilds it.
  const switched=await p.evaluate(()=>{window.oldWave=player.waveWorker;player.setModel('A1200');return {old:!!oldWave,changed:player.waveWorker!==oldWave,cleared:player.peaks.size};});
  assert(switched.old&&switched.changed,JSON.stringify(switched));assert.equal(switched.cleared,0);
  await p.waitForFunction(()=>player.model==='A1200'&&player.waveWorker&&player.peaks.size>0,{timeout:30000});
  // Changing tracks must discard the old model's in-flight results.
  await p.evaluate(()=>{window.oldWave=player.waveWorker;player.setQueue([item('short')],0,false);});
  await p.waitForFunction(()=>player.current?.title==='short'&&player.state==='paused'&&player.peaks.size===Math.ceil(player.totalFrames*10/player.audio.sampleRate)&&!player.waveWorker,{timeout:30000});
  const short=await p.evaluate(()=>({duration:player.duration,keys:[...player.peaks.keys()],cache:player.cache.size}));
  assert(short.duration<10);assert(short.keys.every(key=>key<Math.ceil(short.duration*10)));assert.equal(short.cache,0);
  // Full long-track overview is generated while paused, without retaining PCM.
  await p.evaluate(()=>player.setQueue([item('long')],0,false));
  await p.waitForFunction(()=>player.state==='paused'&&player.peaks.size===Math.ceil(player.totalFrames*10/player.audio.sampleRate)&&!player.waveWorker,{timeout:60000});
  assert.equal(await p.evaluate(()=>player.cache.size),0);
  const comparison=await p.evaluate(async()=>{
    const {waveformLevels}=await import('/js/waveform-levels.js'),p=player,rate=p.audio.sampleRate,results=[];
    for(const seconds of [0,8]){
      const start=seconds*rate,first=seconds*10,before=Array.from({length:10},(_,i)=>p.peaks.get(first+i));
      const chunk=await p.chunk(start),expected=waveformLevels(start,chunk,rate,p.totalFrames).levels;
      results.push(...before.map((x,i)=>Math.abs(x-expected[i])));
    }
    return {max:Math.max(...results),model:p.model};
  });
  assert.equal(comparison.model,'A1200');assert(comparison.max<1e-7,JSON.stringify(comparison));
  // An unavailable overview worker must not stop playback or live peak generation.
  await p.evaluate(()=>{window.NativeWorker=Worker;window.Worker=function(_url,options){return new NativeWorker('/missing-worker.js',options);};player.startWave();window.Worker=NativeWorker;});
  await p.waitForFunction(()=>!player.waveWorker,{timeout:10000});
  await p.evaluate(async()=>{player.cache.clear();player.peaks.clear();await player.chunk(0);});
  assert((await p.evaluate(()=>player.peaks.size))>0);assert.equal(await p.evaluate(()=>player.state),'paused');assert(await p.evaluate(()=>player.workerReady));
  assert.deepEqual(errors,[]);await p.close();
  console.log('Overview: paused prerender, bounded cache, seek, model/track cancellation, PCM equivalence and fallback passed.');
 }finally{await browser.close();server.closeAllConnections();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;server.closeAllConnections();server.close();});
