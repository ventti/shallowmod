// Test real worker output and Web Audio scheduling without a network archive.
const {chromium}=require('playwright-core');
const {existsSync,createReadStream}=require('node:fs');
const path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const chrome=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if(!chrome)throw Error('Set CHROME_PATH to Chrome or Chromium.');
const root=path.resolve(process.env.SHALLOWMOD_WEB_ROOT||path.join(__dirname,'..'));
const types={'.js':'text/javascript','.wasm':'application/wasm'};
const server=http.createServer((req,res)=>{
  const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  if(name==='/test'){res.setHeader('Content-Type','text/html');return res.end('<!doctype html><title>Repeat test</title>');}
  const file=path.resolve(root,'.'+name);if(!file.startsWith(root+path.sep))return res.writeHead(403).end();
  res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');const stream=createReadStream(file);stream.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});stream.pipe(res);
});
function fixture(stop=false){
 const b=Buffer.alloc(1084+1024+62);b.write('M.K.',1080);b[950]=1;b[43]=31;b[45]=64;b[49]=31;
 for(let i=0;i<62;i++)b[2108+i]=i<31?100:156;
 b.set([1,0xac,0x10,0],1084);const row=1084+32;
 if(stop)b.set([0,0,15,0],row);else{b.set([0,0,11,0],row);b.set([0,0,13,1],row+4);}
 return b;
}
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({executablePath:chrome,headless:true,args:['--autoplay-policy=no-user-gesture-required']});
 try{
  const p=await browser.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.route('https://modland.com/pub/modules/**',r=>r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*'},body:fixture(r.request().url().includes('stop.mod'))}));
  await p.goto(`http://127.0.0.1:${server.address().port}/test`);
  await p.evaluate(async()=>{
    const {Player}=await import('/js/player.js');window.player=new Player();window.item=name=>({path:`Protracker/Test/${name}.mod`,title:name,author:'Test'});
    window.starts=[];window.stops=0;window.ends=0;const ac=player.audio,create=ac.createBufferSource.bind(ac),ended=player.ended.bind(player);
    player.ended=()=>{window.ends++;ended();};
    window.blocks=[];const probe=ac.createScriptProcessor(1024,2,2);window.probe=probe;
    probe.onaudioprocess=e=>{const left=e.inputBuffer.getChannelData(0);let sum=0;for(const x of left)sum+=Math.abs(x);window.blocks.push({time:e.playbackTime,level:sum/left.length});};
    player.mixOutput.connect(probe);probe.connect(ac.destination);
    ac.createBufferSource=()=>{const s=create(),start=s.start.bind(s),stop=s.stop.bind(s);s.start=when=>{window.starts.push({when,frames:s.buffer.length,rate:s.buffer.sampleRate,nonzero:s.buffer.getChannelData(0).some(x=>Math.abs(x)>.001)});start(when);};s.stop=(...args)=>{window.stops++;return stop(...args);};return s;};
    player.repeat='one';player.setQueue([item('loop')]);
  });
  await p.waitForFunction(()=>player.state==='playing'&&player.cache.size>=3,{timeout:30000});
  const initial=await p.evaluate(()=>({id:player.scheduleId,anchor:player.anchorTime,timeline:player.timeline}));
  assert.equal(initial.timeline.reason,'repeat');assert(Math.abs(initial.timeline.loopStart-.24)<1e-8);assert(Math.abs(initial.timeline.duration-.48)<1e-8);
  await p.waitForFunction(()=>player.streamPosition>1.4,{timeout:10000});
  const ongoing=await p.evaluate(()=>({id:player.scheduleId,anchor:player.anchorTime,position:player.position,stream:player.streamPosition,starts,stops,ends,peaks:[...player.peaks.keys()]}));
  assert.equal(ongoing.id,initial.id,'natural loops must not restart or reschedule playback');assert.equal(ongoing.anchor,initial.anchor);assert.equal(ongoing.stops,0);assert.equal(ongoing.ends,0);
  assert(ongoing.position>=.24&&ongoing.position<.48);assert(ongoing.starts.length>=4);
  for(let i=0;i<ongoing.starts.length;i++){
    assert(ongoing.starts[i].nonzero);if(i)assert(Math.abs(ongoing.starts[i].when-(ongoing.starts[i-1].when+ongoing.starts[i-1].frames/ongoing.starts[i-1].rate))<1e-8,'scheduled buffers must be adjacent');
  }
  assert(Math.max(...ongoing.peaks)<Math.ceil(initial.timeline.duration*10),'later loops must not expand waveform storage');
  const blocks=await p.evaluate(()=>window.blocks.filter(b=>b.time>=player.anchorTime+.25&&b.time<player.anchorTime+1.2));
  assert(blocks.length>20,'capture the actual Web Audio output over several loops');
  assert(blocks.every(b=>b.level>.005),'audio output must not drop to silence at loop boundaries');
  // Pause/resume retains the monotonically advancing stream position after several loops.
  const paused=await p.evaluate(()=>{player.toggle();return {state:player.state,stream:player.streamPosition,position:player.position};});
  assert.equal(paused.state,'paused');assert(paused.stream>initial.timeline.duration);await p.waitForTimeout(150);assert.equal(await p.evaluate(()=>player.streamPosition),paused.stream);
  await p.evaluate(()=>player.toggle());await p.waitForFunction(()=>player.state==='playing'&&player.streamPosition>1.7,{timeout:10000});
  assert.equal(await p.evaluate(()=>player.anchorPosition),paused.stream);
  // Model changes re-render at the actual elapsed stream position.
  const before=await p.evaluate(()=>{const at=player.streamPosition;player.setModel('A1200');return at;});
  await p.waitForFunction(at=>player.model==='A1200'&&player.state==='playing'&&player.anchorPosition>=at&&player.cache.size>0,before,{timeout:30000});
  // Turning repeat off after several loops retains the actual stream and stops at its next boundary.
  const switched=await p.evaluate(()=>{const before=player.streamPosition;player.setRepeat();return {before,at:player.streamPosition,end:player.streamEnd,duration:player.duration};});
  assert(switched.at>=switched.before);assert(switched.at>switched.duration);assert(switched.end>switched.at);
  await p.waitForFunction(()=>player.state==='paused',{timeout:10000});
  const off=await p.evaluate(()=>({mode:player.repeat,position:player.position,duration:player.duration,stream:player.streamPosition,end:player.streamEnd,next:player.nextFrame,limit:player.endFrame()}));
  assert.equal(off.mode,'off');assert.equal(off.position,off.duration);assert.equal(off.stream,off.end);assert(off.next<=off.limit);
  // Enabling repeat after a bounded partial chunk replaces it with a full streaming chunk.
  await p.evaluate(()=>{player.setQueue([item('loop')]);});await p.waitForFunction(()=>player.state==='playing'&&player.cache.has(0),{timeout:30000});
  const bounded=await p.evaluate(()=>({size:player.cache.get(0).left.length,rate:player.audio.sampleRate}));assert(bounded.size<bounded.rate);
  await p.evaluate(()=>{player.setRepeat();player.setRepeat();});
  await p.waitForFunction(()=>player.repeat==='one'&&player.cache.get(0)?.left.length===player.audio.sampleRate&&player.nextFrame>=player.audio.sampleRate,{timeout:30000});
  await p.waitForFunction(()=>player.streamPosition>1,{timeout:10000});assert.equal(await p.evaluate(()=>player.state),'playing');
  // Long streams keep only 32 seconds of PCM and do not append waveform peaks.
  const storage=await p.evaluate(async()=>{player.toggle();const at=player.streamPosition,rate=player.audio.sampleRate;for(let i=0;i<36;i++)await player.chunk(i*rate);return {at,cache:player.cache.size,peaks:[...player.peaks.keys()]};});
  assert.equal(storage.cache,32);assert(Math.max(...storage.peaks)<Math.ceil(initial.timeline.duration*10));
  await p.evaluate(()=>player.toggle());await p.waitForFunction(at=>player.state==='playing'&&player.streamPosition>at,storage.at,{timeout:30000});
  // Seek uses a fresh tracker position even after multiple loops.
  const sought=await p.evaluate(()=>{player.seek(.26);return {position:player.position,stream:player.streamPosition};});
  assert.equal(sought.position,.26);assert.equal(sought.stream,.26);
  await p.waitForFunction(()=>player.state==='playing'&&player.anchorPosition===.26&&player.cache.size>0,{timeout:30000});
  // Repeat-all still advances through the queue and wraps back to its first track.
  await p.evaluate(()=>{player.setRepeat();player.setRepeat();window.visited=[];player.addEventListener('track',()=>window.visited.push(player.index));player.setQueue([item('stop'),item('stop')]);});
  await p.waitForFunction(()=>window.visited.length>=3,{timeout:10000});
  assert.deepEqual((await p.evaluate(()=>window.visited)).slice(0,3),[0,1,0]);assert.equal(await p.evaluate(()=>player.repeat),'all');
  // F00 is a genuine stop and still restarts when repeat-one is selected.
  await p.evaluate(()=>{window.ends=0;player.setRepeat();player.setQueue([item('stop')]);});
  await p.waitForFunction(()=>window.ends>=2&&player.state==='playing',{timeout:10000});
  assert.equal(await p.evaluate(()=>player.timeline.reason),'F00');
  // A seek while AudioContext.resume is pending must cancel the old start.
  await p.evaluate(()=>{player.toggle();const ac=player.audio;window.realResume=ac.resume.bind(ac);ac.resume=()=>new Promise(resolve=>window.releaseResume=resolve);player.toggle();player.seek(.1);window.releaseResume();});
  await p.waitForTimeout(150);assert.equal(await p.evaluate(()=>player.state),'paused');assert.equal(await p.evaluate(()=>player.position),.1);
  await p.evaluate(()=>{player.audio.resume=window.realResume;});assert.deepEqual(errors,[]);
  console.log('Repeat: continuous Web Audio buffers, intro loop, pause, seek, model, mode switches and F00 passed.');
 }finally{await browser.close();server.closeAllConnections();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;server.closeAllConnections();server.close();});
