// Optional end-to-end checks against the static server and the real Modland URL.
const {chromium} = require('playwright-core');
const {execFileSync} = require('node:child_process');
const {existsSync, createReadStream, readFileSync} = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert/strict');
let url;
const song = '#/track/Protracker/4-Mat/06-11-90%20crosswind.mod';
const candidates = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].filter(Boolean);
const browserPath = candidates.find(existsSync);
if (!browserPath) { console.error('Set CHROME_PATH to a Chrome or Chromium executable.'); process.exit(1); }
const root = path.resolve(process.env.SHALLOWMOD_WEB_ROOT || path.resolve(__dirname,'..'));
const types = {'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.wasm':'application/wasm','.webmanifest':'application/manifest+json','.png':'image/png','.ico':'image/x-icon'};
const server = http.createServer((req,res)=>{
  const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  const file=path.resolve(root,'.'+(name==='/'?'/index.html':name));
  if (!file.startsWith(root+path.sep)) {res.writeHead(403).end();return;}
  res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');
  const input=createReadStream(file);input.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});input.pipe(res);
});
async function main() {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  url=`http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({executablePath:browserPath, headless:true, args:['--autoplay-policy=no-user-gesture-required']});
  try {
    const phone = await browser.newPage({viewport:{width:390,height:844}});
    phone.on('pageerror',e=>console.error('Phone page error:',e));
    await phone.goto(url);
    await phone.waitForSelector('.home .chips ion-chip');
    const manifest=await (await phone.context().newCDPSession(phone)).send('Page.getAppManifest');assert.deepEqual(manifest.errors,[]);assert.equal(JSON.parse(manifest.data).name,'ShallowMOD');
    const icons=await phone.evaluate(async()=>{
      const link=document.querySelector('link[rel="manifest"]'),apple=document.querySelector('link[rel="apple-touch-icon"]');
      const manifest=await (await fetch(link.href)).json();const images=[];
      for(const entry of [...manifest.icons,{src:apple.href}]){
        const image=await createImageBitmap(await (await fetch(entry.src)).blob()),canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;const g=canvas.getContext('2d');g.drawImage(image,0,0);const pixels=g.getImageData(0,0,image.width,image.height).data;
        let outside=0;if(entry.purpose==='maskable')for(let y=0;y<image.height;y++)for(let x=0;x<image.width;x++){if(Math.hypot(x+.5-image.width/2,y+.5-image.height/2)>image.width*.405){const i=(y*image.width+x)*4;if(Math.abs(pixels[i]-27)>4||Math.abs(pixels[i+1]-38)>4||Math.abs(pixels[i+2]-52)>4)outside++;}}
        images.push({width:image.width,height:image.height,cornerAlpha:pixels[3],outside});
      }
      return {display:manifest.display,images};
    });
    assert.equal(icons.display,'standalone');assert.deepEqual(icons.images.map(i=>[i.width,i.height]),[[192,192],[512,512],[512,512],[180,180]]);assert.equal(icons.images[0].cornerAlpha,0);assert.equal(icons.images[2].cornerAlpha,255);assert.equal(icons.images[2].outside,0,'maskable artwork must remain in the safe zone');
    const svgIcon=await phone.evaluate(async()=>{const img=new Image();img.src='favicon.svg';await img.decode();const c=document.createElement('canvas');c.width=c.height=128;const g=c.getContext('2d');g.drawImage(img,0,0,128,128);const px=g.getImageData(0,0,128,128).data;let colorful=0;for(let i=0;i<px.length;i+=4)if(Math.max(px[i],px[i+1],px[i+2])-Math.min(px[i],px[i+1],px[i+2])>40&&px[i+3]>240)colorful++;return {cornerAlpha:px[3],colorful};});assert.equal(svgIcon.cornerAlpha,0);assert(svgIcon.colorful>500,'SVG favicon must render the rainbow');
    assert(await phone.locator('#title-toolbar').isHidden());
    assert.equal(await phone.locator('.home [data-composer-chip]').count(),10);
    assert.equal(await phone.locator('.home .shelf:not(.chart-shelf) .shelf-card').count(),7);
    assert(!((await phone.locator('#view').innerText()).includes('Press play on the past')));
    await phone.locator('[data-composer-chip]').first().click(); await phone.waitForSelector('.composer-head'); assert(await phone.locator('[data-composer-folder]').isVisible()); await phone.click('#back');
    await phone.locator('.shelf-card').first().click(); await phone.waitForSelector('[data-save-list]'); assert(await phone.locator('[data-play-all]').isEnabled()); await phone.click('#back');
    await phone.click('ion-tab-button[tab="playlists"]'); assert.match(await phone.locator('#view').innerText(),/No playlists yet/);
    await phone.click('ion-tab-button[tab="browse"]'); assert.equal(await phone.locator('[data-folder-index="0"] ion-label').count(),1);
    await phone.click('ion-tab-button[tab="settings"]'); await phone.locator('[data-settings="Appearance"]').click(); await phone.waitForSelector('#accent-hue'); await phone.locator('#accent-hue').evaluate(el=>el.dispatchEvent(new CustomEvent('ionChange',{detail:{value:200}})));
    assert.equal(await phone.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.appearance')).accentHue),200);
    await phone.click('ion-tab-button[tab="home"]'); await phone.locator('ion-searchbar input').fill('crosswind'); await phone.waitForSelector('[data-track]'); assert.match(await phone.locator('[data-track]').first().innerText(),/crosswind/i);
    await phone.goto(url+'?track-test'+song);
    await phone.waitForSelector('[data-track-play]'); assert.equal(await phone.evaluate(()=>shallowmod.player.current),null);
    await phone.click('[data-track-play]'); await phone.waitForFunction(()=>shallowmod.player.state==='playing',{timeout:30000});
    await phone.click('#mini'); await phone.waitForSelector('#np-fav:visible');
    await phone.click('#np-fav');
    assert.equal(await phone.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.favorites')).length),1);
    await phone.click('#np-add'); await phone.getByText('New playlist…',{exact:true}).click();
    await phone.locator('ion-alert input').fill('Test list'); await phone.getByText('Save',{exact:true}).click();
    await phone.waitForFunction(()=>JSON.parse(localStorage.getItem('shallowmod.playlists')||'[]')[0]?.items.length===1);
    await phone.locator('#np-modal').evaluate(modal=>modal.dismiss()); await phone.waitForSelector('#np-fav', {state:'hidden'});
    await phone.reload(); await phone.waitForSelector('[data-track-play]'); assert.equal(await phone.evaluate(()=>shallowmod.player.current),null);
    await phone.click('[data-track-play]'); await phone.waitForFunction(()=>shallowmod.player.state==='playing',{timeout:30000}); await phone.evaluate(()=>{shallowmod.player.toggle();document.activeElement.blur();});
    assert.equal(await phone.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.favorites')).length),1);
    assert.equal(await phone.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.playlists'))[0].items[0]),'Protracker/4-Mat/06-11-90 crosswind.mod');
    await phone.keyboard.press('Space'); await phone.waitForFunction(()=>shallowmod.player.position>0.4);
    const mini=await phone.locator('#mini').boundingBox();
    async function swipeDown(){await phone.mouse.move(mini.x+mini.width/3,mini.y+10);await phone.mouse.down();await phone.mouse.move(mini.x+mini.width/3,mini.y+80,{steps:5});await phone.mouse.up();}
    await swipeDown(); assert.equal(await phone.evaluate(()=>shallowmod.player.state),'paused');
    await swipeDown(); await phone.waitForFunction(()=>shallowmod.player.state==='playing');
    await phone.keyboard.press('Space'); assert.equal(await phone.evaluate(()=>shallowmod.player.state),'paused');
    await phone.keyboard.press('f'); assert.equal(await phone.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.favorites')).length),0);
    await phone.click('ion-tab-button[tab="browse"]'); await phone.locator('[data-folder-index="0"]').click(); await phone.click('#back'); assert.equal(await phone.locator('#title').innerText(),'Browse');
    await phone.click('ion-tab-button[tab="playlists"]'); await phone.locator('[data-playlist="0"]').click(); assert.equal(await phone.locator('#title').innerText(),'Test list'); await phone.click('#back'); assert.equal(await phone.locator('#title').innerText(),'Playlists');
    const firstPath='Protracker/4-Mat/06-11-90 crosswind.mod',secondPath='Protracker/4-Mat/1978.mod';
    await phone.setInputFiles('#import-input',{name:'Import.m3u8',mimeType:'audio/x-mpegurl',buffer:Buffer.from(`#EXTM3U\n${firstPath}\n${secondPath}\n`)});
    await phone.waitForSelector('ion-alert input'); await phone.getByText('Save',{exact:true}).click();
    await phone.waitForFunction(()=>JSON.parse(localStorage.getItem('shallowmod.playlists')||'[]').length===2);
    await phone.locator('[data-playlist="1"]').click(); await phone.waitForSelector('#playlist-reorder');
    await phone.locator('#playlist-reorder').evaluate(el=>el.dispatchEvent(new CustomEvent('ionItemReorder',{detail:{from:0,to:1,complete(){}}})));
    assert.deepEqual(await phone.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.playlists'))[1].items),[secondPath,firstPath]);
    await phone.click('#playlist-more'); const downloaded=phone.waitForEvent('download'); await phone.getByText('Save as file',{exact:true}).click();
    const exported=readFileSync(await (await downloaded).path(),'utf8');assert(exported.includes('Protracker/4-Mat/1978.mod'));assert(exported.includes('06-11-90%20crosswind.mod'));

    console.log('Phone: Home, composer, mixes, search, appearance, modal, persistence, import/export, reordering and navigation passed.');
    await phone.close();
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    page.on('pageerror',e=>console.error('Desktop page error:',e));
    await page.goto(url+song); await page.waitForSelector('[data-track-play]'); assert.equal(await page.evaluate(()=>shallowmod.player.current),null);
    assert(await page.locator('#side-panel #np').isVisible());
    await page.click('[data-track-play]'); await page.waitForFunction(()=>shallowmod.player.state==='playing',{timeout:30000}); await page.waitForFunction(()=>shallowmod.player.cache.has(0));
    const first=await page.evaluate(()=>Array.from(shallowmod.player.cache.get(0).left.slice(30000,30050)));
    assert(first.some(x=>x!==0));
    await page.evaluate(()=>{shallowmod.player.cache.clear();shallowmod.player.seek(34)});
    await page.waitForFunction(()=>shallowmod.player.cache.has(34*shallowmod.player.audio.sampleRate),{timeout:60000});
    await page.evaluate(()=>{shallowmod.player.cache.clear();shallowmod.player.seek(0)});
    await page.waitForFunction(()=>shallowmod.player.cache.has(0),{timeout:30000});
    assert.deepEqual(await page.evaluate(()=>Array.from(shallowmod.player.cache.get(0).left.slice(30000,30050))),first);
    // Reuse real song bytes in memory to control response timing and failure modes.
    const file=execFileSync('curl',['-fsSL','https://modland.com/pub/modules/Protracker/4-Mat/06-11-90%20crosswind.mod']);
    let failCount=0, slowCount=0;
    for(const pattern of ['https://ftp.modland.com/**','https://api.modarchive.org/**','https://archive.org/**']) await page.route(pattern,route=>route.fulfill({status:503,headers:{'Access-Control-Allow-Origin':'*'},body:''}));
    const short=Buffer.alloc(1084+1024); short.write('M.K.',1080); short[950]=1; short[1084+16+2]=15; // F00 on row 1
    await page.route('https://modland.com/pub/modules/Protracker/**',async route=>{
      const u=route.request().url(), headers={'Access-Control-Allow-Origin':'*'};
      if(u.includes('slow.mod')) { slowCount++; await new Promise(r=>setTimeout(r,4000)); try { await route.fulfill({status:200,body:file,headers}); } catch {} }
      else if(u.includes('bad.mod')) await route.fulfill({status:200,body:Buffer.from('bad'),headers});
      else if(u.includes('fail.mod') && failCount++===0) await route.fulfill({status:503,body:'',headers});
      else if(u.includes('short.mod')) await route.fulfill({status:200,body:short,headers});
      else await route.fulfill({status:200,body:file,headers});
    });
    await page.evaluate(()=>{const x=n=>({path:`Protracker/Test/${n}.mod`,title:n,author:'Test',dir:'Protracker/Test'});window.testItem=x;shallowmod.player.setQueue([x('slow'),x('fast')],0);setTimeout(()=>shallowmod.player.setQueue([x('fast')],0),100);});
    await page.waitForFunction(()=>shallowmod.player.current?.title==='fast'&&shallowmod.player.state==='playing',{timeout:30000}); await page.waitForTimeout(4200); assert.equal(await page.evaluate(()=>shallowmod.player.current.title),'fast'); assert.equal(slowCount,1);
    await page.evaluate(()=>shallowmod.player.setQueue([testItem('bad')],0)); await page.waitForFunction(()=>shallowmod.player.state==='error'); assert.match(await page.evaluate(()=>shallowmod.player.message),/malformed|Unsupported/);
    await page.evaluate(()=>shallowmod.player.setQueue([testItem('fail')],0)); await page.waitForFunction(()=>shallowmod.player.state==='error'); assert.match(await page.evaluate(()=>shallowmod.player.message),/503/); assert(await page.locator('#np-retry').isVisible()); await page.click('#np-retry'); await page.waitForFunction(()=>shallowmod.player.state==='playing');
    await page.evaluate(()=>{shallowmod.player.repeat='off';shallowmod.player.setQueue([testItem('short'),testItem('fast')],0)}); await page.waitForFunction(()=>shallowmod.player.current?.title==='fast'&&shallowmod.player.state==='playing',{timeout:20000});
    assert((await page.evaluate(()=>JSON.parse(localStorage.getItem('shallowmod.plays')||'{}')['Protracker/Test/short.mod']))>=1);
    await page.evaluate(()=>{let p=shallowmod.player; window.endCount=0;const ended=p.ended.bind(p);p.ended=()=>{window.endCount++;ended()};p.repeat='one';p.setQueue([testItem('short')],0)}); await page.waitForFunction(()=>window.endCount>=2&&shallowmod.player.state==='playing',{timeout:20000});
    console.log('Desktop: direct download, PCM, cache-miss seek, repeat, download race, errors and retry passed.');
  } finally { await browser.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{server.closeAllConnections();server.close();});
