// Render real covers, playlists and media-session PNGs on phone and desktop.
const {chromium} = require('playwright-core');
const {existsSync,createReadStream} = require('node:fs');
const path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const chrome = [process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
if (!chrome) throw Error('Set CHROME_PATH to Chrome or Chromium.');
const root = path.resolve(process.env.SHALLOWMOD_WEB_ROOT || path.join(__dirname,'..'));
const types = {'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.wasm':'application/wasm','.svg':'image/svg+xml'};
const server = http.createServer((req,res) => {
  const name = decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  if (name === '/__artwork_preview__') return res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><html><head></head><body></body></html>');
  const file = path.resolve(root,'.'+(name==='/'?'/index.html':name));
  if (!file.startsWith(root+path.sep)) return res.writeHead(403).end();
  res.setHeader('Content-Type',types[path.extname(file)] || 'application/octet-stream');
  const stream=createReadStream(file);stream.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end();});stream.pipe(res);
});
const paths = ['Protracker/4-Mat/06-11-90 crosswind.mod','Protracker/4-Mat/1989.mod','Protracker/Virgill/That Meme Again.mod','Protracker/Moby/aurora.mod'];
const index = {tracks:paths.map(path=>[path,2108])};
const mod=Buffer.alloc(2108);mod.write('M.K.',1080);mod[950]=1;

async function rasterChecks(page) {
  const result = await page.evaluate(async () => {
    const {artworkImage,artworkPng,playlistArtStyle} = await import('/js/artwork.js');
    const first={path:'Protracker/4-Mat/06-11-90 crosswind.mod',author:'4-Mat'};
    const second={...first,path:'Protracker/4-Mat/1989.mod'};
    const other={...first,author:'Virgill'};
    const draw = async (url,size) => {
      const img=new Image();img.src=url;await img.decode();
      const canvas=document.createElement('canvas');canvas.width=canvas.height=size;
      const g=canvas.getContext('2d');g.drawImage(img,0,0,size,size);
      return [...g.getImageData(0,0,size,size).data];
    };
    const image = item => artworkImage(item).slice(5,-2);
    const a=await draw(image(first),100), b=await draw(image(second),100), c=await draw(image(other),100);
    let sameBackground=true, differentBackground=false, maxBackground=0, brightPixels=0, opaque=true;
    for(let y=0;y<100;y++)for(let x=0;x<100;x++){
      const i=(y*100+x)*4;
      if(a[i+3]!==255)opaque=false;
      if(x<25||x>=75||y<25||y>=75){
        for(let j=0;j<3;j++){if(a[i+j]!==b[i+j])sameBackground=false;if(a[i+j]!==c[i+j])differentBackground=true;maxBackground=Math.max(maxBackground,a[i+j]);}
      } else if(Math.max(a[i],a[i+1],a[i+2])>110)brightPixels++;
    }
    const thumb=await draw(image(first),44);let thumbBright=0;
    for(let i=0;i<thumb.length;i+=4)if(Math.max(thumb[i],thumb[i+1],thumb[i+2])>110)thumbBright++;
    // Each smoothed silhouette keeps the original mirrored grid's filled and
    // empty cell centers, including small holes and isolated features.
    const options={cols:8,rows:8,mirror:'x',symmetry:'full',colors:1,density:.5,pixelAspect:1,size:44,
      color:['#a99cff','#5ee0c0','#ec81d1','#b8e986','#7dd3fc','#8ea5ff'],slide:'auto',slideMode:'pixels',slideOpacity:1,slideBlend:'overlay'};
    let gridMismatches=0;
    for(let n=0;n<20;n++){
      const item={path:`Protracker/Test/song-${n}.mod`,author:'4-Mat'},grid=PixelAvatar.grid(item.path,options).cells;
      const pixels=await draw(image(item),400);
      for(let y=0;y<8;y++)for(let x=0;x<8;x++){
        const px=Math.floor((27.5+(x+.5)*5.625)*4),py=Math.floor((27.5+(y+.5)*5.625)*4),i=(py*400+px)*4;
        const filled=Math.max(pixels[i],pixels[i+1],pixels[i+2])>110;
        if(filled!==!!grid[y][x] || filled!==!!grid[y][7-x])gridMismatches++;
      }
    }
    const png=await artworkPng(first,512), svg512=await draw(image(first),512), png512=await draw(png,512);
    let pngDiff=0;for(let i=0;i<png512.length;i++)pngDiff=Math.max(pngDiff,Math.abs(png512[i]-svg512[i]));
    const mosaic=playlistArtStyle({items:[first,second,{...other,path:'third'}, {...other,path:'fourth'}]},p=>p.includes('4-Mat')?'4-Mat':'Virgill');
    return {sameBackground,differentBackground,maxBackground,brightPixels,thumbBright,opaque,gridMismatches,png:png.slice(0,22),pngDiff,mosaic};
  });
  assert(result.sameBackground);assert(result.differentBackground);assert(result.opaque);
  assert.equal(result.gridMismatches,0,'rounded contours must preserve the original mirrored sprite cells');
  assert(result.maxBackground<=96, `background must remain subdued: ${result.maxBackground}`);
  assert(result.brightPixels>60 && result.thumbBright>10,'sprites must render at cover and thumbnail size');
  assert.equal(result.png,'data:image/png;base64,');assert(result.pngDiff<=1,'media PNG must match the vector cover');
  assert.match(result.mosaic,/background-size: 50% 50%/);
}

async function appChecks(browser,url,phone,errors) {
  const page=await browser.newPage({viewport:phone?{width:320,height:700}:{width:1440,height:900},hasTouch:phone,isMobile:phone});
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(paths=>localStorage.setItem('shallowmod.playlists',JSON.stringify([
    {id:'four',name:'Four covers',items:paths},{id:'one',name:'One cover',items:[paths[0]]},{id:'empty',name:'Empty',items:[]}
  ])),paths);
  await page.route('**/data/index.json',r=>r.fulfill({json:index}));
  await page.route('**/data/composers.json',r=>r.fulfill({status:404}));
  await page.route('https://modland.com/pub/modules/**',r=>r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*'},body:mod}));
  try {
    await page.goto(url+'#/track/'+paths[0].split('/').map(encodeURIComponent).join('/'));
    await page.locator('[data-track-play]').waitFor();
    assert.equal(await page.locator('.tune-cover').getAttribute('aria-hidden'),'true');
    const expected=await page.evaluate(async p=>(await import('/js/artwork.js')).artworkImage({path:p,author:'4-Mat'}),paths[0]);
    assert.equal(await page.locator('.tune-cover').evaluate(el=>el.style.backgroundImage),expected);
    assert.notEqual(await page.locator('.tune-cover').evaluate(el=>getComputedStyle(el).imageRendering),'pixelated');
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await rasterChecks(page);
    // Setting a paused queue exercises the same art in the mini-player, player and Media Session.
    await page.evaluate(path=>shallowmod.player.setQueue([{path,author:'4-Mat',title:'Crosswind',dir:'Protracker/4-Mat'}],0,false),paths[0]);
    await page.waitForFunction(()=>navigator.mediaSession?.metadata?.artwork?.length);
    assert.equal(await page.locator('#mini-art').evaluate(el=>el.style.backgroundImage),expected);
    assert.equal(await page.locator('#np-art').evaluate(el=>el.style.backgroundImage),expected);
    assert.equal(await page.evaluate(()=>navigator.mediaSession.metadata.artwork[0].type),'image/png');
    if(phone){await page.locator('#mini').tap();await page.locator('#np-art:visible').waitFor();}
    else {assert(await page.locator('#np-art').isVisible());await page.locator('#np-art').focus();assert.equal(await page.locator('#np-art').getAttribute('role'),'button');}
    await page.screenshot({path:phone?'/tmp/shallowmod-artwork-phone.png':'/tmp/shallowmod-artwork-desktop.png'});
    if(phone)await page.locator('#np-modal').evaluate(modal=>modal.dismiss());
    await page.locator('ion-tab-button[tab="playlists"]').click();
    const covers=page.locator('#view .playlist-art');assert.equal(await covers.count(),3);
    const styles=await covers.evaluateAll(els=>els.map(el=>({image:el.style.backgroundImage,size:el.style.backgroundSize,rendering:getComputedStyle(el).imageRendering})));
    assert.equal((styles[0].image.match(/data:image\/svg\+xml/g)||[]).length,4);
    assert.equal(styles[0].size,'50% 50%');assert.equal((styles[1].image.match(/data:image\/svg\+xml/g)||[]).length,1);
    assert.equal(styles[2].image,'');assert(styles.every(s=>s.rendering!=='pixelated'));
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.locator('[data-playlist="0"]').click();await page.locator('#view [data-track]').first().waitFor();
    assert.equal(await page.locator('#view [data-track] .thumb').first().getAttribute('aria-hidden'),'true');
    assert.equal(await page.locator('#view [data-track] .thumb').first().evaluate(el=>el.style.backgroundImage),expected);
  } finally {await page.close();}
}

async function preview(browser,url) {
  if (!process.env.SHALLOWMOD_ARTWORK_PREVIEW) return;
  const page=await browser.newPage({viewport:{width:1000,height:960}});
  try {
    await page.goto(url+'__artwork_preview__');
    await page.evaluate(async()=>{
      const {artworkImage}=await import('/js/artwork.js');
      const rows=[['4-Mat','06-11-90 crosswind'],['4-Mat','1989'],['4-Mat','beyond music'],['4-Mat','amphetamine'],['Virgill','That Meme Again'],['Virgill','alien'],['Purple Motion','space debris'],['Jogeir Liljedahl','guitar slinger'],['Lizardking','enigma'],['Moby','aurora'],['Mantronix','king of rock'],['Unknown','untitled']];
      document.body.innerHTML='<main><header><h1>Song artwork preview</h1><p>Different songs, shared composer backgrounds · large covers and list-size thumbnails</p></header><section></section></main>';
      const style=document.createElement('style');style.textContent=`html,body{margin:0;background:#141b25;color:#f3f4f6;font:14px -apple-system,BlinkMacSystemFont,sans-serif}main{padding:32px}h1{font-size:25px;margin:0 0 8px}p{color:#aeb9c7;margin:0 0 24px}section{display:grid;grid-template-columns:repeat(4,1fr);gap:25px 20px}.cover{width:100%;aspect-ratio:1;border-radius:12px;background-size:cover}.caption{display:flex;align-items:center;gap:10px;margin-top:10px}.preview-thumb{width:44px;height:44px;border-radius:6px;background-size:cover;flex:none}.composer{font-weight:600;font-size:13px}.song{font-size:12px;color:#aeb9c7;margin-top:4px}`;document.head.appendChild(style);
      const section=document.querySelector('section');
      for(const [author,title] of rows){
        const item={author,path:`Protracker/${author}/${title}.mod`},tile=document.createElement('div'),cover=document.createElement('div');
        cover.className='cover';cover.style.backgroundImage=artworkImage(item);
        const caption=document.createElement('div');caption.className='caption';const mini=cover.cloneNode();mini.className='preview-thumb';
        const text=document.createElement('div'),label=document.createElement('div'),song=document.createElement('div');
        label.className='composer';label.textContent=author;song.className='song';song.textContent=title;text.append(label,song);caption.append(mini,text);tile.append(cover,caption);section.append(tile);
      }
      await Promise.all([...document.querySelectorAll('.cover')].map(el=>new Promise(resolve=>{const img=new Image();img.onload=img.onerror=resolve;img.src=getComputedStyle(el).backgroundImage.slice(5,-2);})));
    });
    await page.screenshot({path:process.env.SHALLOWMOD_ARTWORK_PREVIEW,fullPage:true});
  } finally {await page.close();}
}

async function main(){
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`;
  const browser=await chromium.launch({executablePath:chrome,headless:true,args:['--autoplay-policy=no-user-gesture-required']}), errors=[];
  try {await preview(browser,url);for(const phone of [true,false])await appChecks(browser,url,phone,errors);assert.deepEqual(errors,[]);console.log('Artwork: rounded mirrored sprites, subdued composer backgrounds, PNG, playlists, phone and desktop passed.');}
  finally {await browser.close();server.closeAllConnections();server.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;server.closeAllConnections();server.close();});
