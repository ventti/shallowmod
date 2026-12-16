import { Player } from './player.js';
import { metadata, isArchivePath } from './mod.js';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const norm = s => s.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem('shallowmod.'+key)) ?? fallback; } catch { return fallback; } };
const save = (key, val) => { try { localStorage.setItem('shallowmod.'+key, JSON.stringify(val)); } catch { notify('Could not save local data in this browser.'); } };
let favorites = read('favorites', []), playlists = read('playlists', []), recent = read('recent', []);
let tracks = [], byPath = new Map(), list = [], limit = 100, view = 'home', folder = 'Protracker', playlistId = null, query = '', history = [], loaded = false;
const player = new Player();
window.shallowmod = {player}; // useful for browser diagnostics
const desktop = matchMedia('(min-width: 992px)');
function placePlayer() { (desktop.matches ? $('side-panel') : $('np-host')).appendChild($('np')); document.body.classList.toggle('has-side-panel',desktop.matches); drawWave(); }
desktop.addEventListener('change',placePlayer);
placePlayer();
async function notify(message) { const toast = document.createElement('ion-toast'); toast.message = message; toast.duration = 2600; toast.position = 'bottom'; document.body.append(toast); await toast.present(); }
function showAction(header, buttons) { const sheet = document.createElement('ion-action-sheet'); sheet.header=header; sheet.buttons=[...buttons,{text:'Cancel',role:'cancel'}]; document.body.append(sheet); sheet.present(); }
function showInput(header, placeholder, onSave, value='') { const alert=document.createElement('ion-alert'); alert.header=header; alert.inputs=[{name:'value',type:'text',placeholder,value}]; alert.buttons=[{text:'Cancel',role:'cancel'},{text:'Save',handler:data=> { if (!data.value.trim()) return false; onSave(data.value.trim()); }}]; document.body.append(alert); alert.present(); }
function confirmAction(header, message, action) { const alert=document.createElement('ion-alert'); alert.header=header; alert.message=message; alert.buttons=[{text:'Cancel',role:'cancel'},{text:'Delete',role:'destructive',handler:action}]; document.body.append(alert); alert.present(); }
function setView(next, push=true) {
  if (push) history.push({view,folder,playlistId,query});
  view=next; limit=100; render(); $('content').scrollToTop(0);
}
function navigate(next, changes={}) { history.push({view,folder,playlistId,query}); if ('folder' in changes) folder=changes.folder; if ('playlistId' in changes) playlistId=changes.playlistId; setView(next,false); }
function back() { const prev=history.pop(); if (prev) { ({view,folder,playlistId,query}=prev); $('searchbar').value=query; limit=100; render(); } else setView('home',false); }
function title() { return ({home:'ShallowMOD',search:'Search',browse:folder === 'Protracker' ? 'Browse' : folder.split('/').at(-1), playlists:playlistId === 'favorites' ? 'Favorites' : playlists.find(p=>p.id===playlistId)?.name || 'Playlists'})[view]; }
function fav(path) { return favorites.includes(path); }
function toggleFavorite(item) { if (!item) return; favorites = fav(item.path) ? favorites.filter(p=>p!==item.path) : [...favorites,item.path]; save('favorites',favorites); render(); refreshPlayer(); }
function itemFor(path) { return byPath.get(path) || (isArchivePath(path) ? metadata(path) : null); }
function trackRow(item, index) { return `<ion-item button detail="false" class="tune-row ${player.current?.path===item.path?'is-current':''}" data-track="${index}"><div slot="start" class="thumb module-art"><ion-icon name="musical-note"></ion-icon></div><ion-label><h2>${esc(item.title)} ${fav(item.path)?'<span class="fav-mark">★</span>':''}</h2><p>${esc(item.author)}</p></ion-label><ion-button slot="end" fill="clear" data-menu="${index}" aria-label="More options for ${esc(item.title)}"><ion-icon slot="icon-only" name="ellipsis-horizontal"></ion-icon></ion-button></ion-item>`; }
function trackList(items, options={}) {
  list=items;
  if (!items.length) return `<div class="empty"><ion-icon class="empty-icon" name="musical-notes-outline"></ion-icon><p>${esc(options.empty || 'No modules found.')}</p></div>`;
  return `<p class="list-caption">${items.length.toLocaleString()} ${items.length===1?'module':'modules'}</p><ion-list lines="none">${items.slice(0,limit).map(trackRow).join('')}</ion-list>${items.length>limit?'<ion-button fill="clear" class="list-more" data-more>Show more</ion-button>':''}`;
}
function render() {
  $('title').textContent=title(); $('back').hidden=history.length===0; $('new-playlist').hidden=view!=='playlists'||!!playlistId;
  $('search-toolbar').hidden=!['home','search'].includes(view); $('tab-bar').selectedTab=view==='search'?'home':view;
  if (!loaded) return;
  if (view==='home') {
    const recently=recent.map(itemFor).filter(Boolean).slice(0,8);
    $('view').innerHTML=`<div class="mod-intro"><h1>Amiga music,<br>made easy.</h1><p>Discover classic four-channel modules from the Modland archive.</p></div><div class="mod-hero"><div class="eyebrow">The sound of the Amiga</div><h2>Press play on the past.</h2><p>${tracks.length.toLocaleString()} ProTracker modules, ready to explore.</p><ion-button fill="clear" data-browse>Browse composers <ion-icon slot="end" name="arrow-forward"></ion-icon></ion-button></div><h2 class="section-heading">Jump back in</h2><ion-list inset><ion-item button detail data-favorites><ion-icon slot="start" name="star" class="folder-icon"></ion-icon><ion-label><h2>Favorites</h2><p>${favorites.length} saved modules</p></ion-label></ion-item><ion-item button detail data-playlists><ion-icon slot="start" name="library" class="folder-icon"></ion-icon><ion-label><h2>Your playlists</h2><p>Kept on this device</p></ion-label></ion-item></ion-list>${recently.length?'<h2 class="section-heading">Recently played</h2>'+trackList(recently):'<p class="list-caption">Play a module and it will appear here.</p>'}`;
  } else if (view==='search') {
    const q=norm(query.trim());
    const words=q.split(/\s+/).filter(Boolean);
    const matches=words.length ? tracks.filter(t=>words.every(w=>t.search.includes(w))) : [];
    $('view').innerHTML=q ? trackList(matches,{empty:'No matching modules. Try another search.'}) : '<div class="empty"><ion-icon class="empty-icon" name="search-outline"></ion-icon><p>Search by title or composer.</p></div>';
  } else if (view==='browse') {
    const prefix=folder+'/'; const folders = new Map(); const items=[];
    for (const item of tracks) {
      if (!item.path.startsWith(prefix)) continue;
      const rest=item.path.slice(prefix.length), slash=rest.indexOf('/');
      if (slash>=0) { const name=rest.slice(0,slash); folders.set(name,(folders.get(name)||0)+1); } else items.push(item);
    }
    const names=[...folders.keys()].sort((a,b)=>a.localeCompare(b,undefined,{sensitivity:'base'}));
    $('view').innerHTML=`<p class="list-caption">${folder==='Protracker'?'MODLAND / PROTRACKER':esc(folder.replaceAll('/',' / '))}</p><ion-list lines="none">${names.slice(0,limit).map((name,i)=>`<ion-item button detail data-folder-index="${i}"><ion-icon slot="start" name="folder" class="folder-icon"></ion-icon><ion-label><h2>${esc(name)}</h2><p>${folders.get(name).toLocaleString()} modules</p></ion-label></ion-item>`).join('')}</ion-list>${names.length>limit?'<ion-button fill="clear" class="list-more" data-more>Show more</ion-button>':''}${items.length?trackList(items):''}${!names.length&&!items.length?'<div class="empty"><p>This folder is empty.</p></div>':''}`;
    $('view')._folders=names;
  } else if (view==='playlists') {
    if (playlistId) {
      const paths=playlistId==='favorites'?favorites:(playlists.find(p=>p.id===playlistId)?.items||[]);
      const items=paths.map(itemFor).filter(Boolean);
      $('view').innerHTML=`<div class="list-bar"><ion-button fill="clear" data-play-all ${items.length?'':'disabled'}><ion-icon slot="start" name="play"></ion-icon>Play all</ion-button>${playlistId!=='favorites'?'<ion-button fill="clear" data-playlist-menu>More</ion-button>':''}</div>${trackList(items,{empty:'No modules saved yet.'})}`;
    } else {
      $('view').innerHTML=`<p class="list-caption">Your playlists stay on this device.</p><ion-list inset><ion-item button detail data-favorites><ion-icon slot="start" name="star" class="folder-icon"></ion-icon><ion-label><h2>Favorites</h2><p>${favorites.length} modules</p></ion-label></ion-item>${playlists.map((p,i)=>`<ion-item button detail data-playlist="${i}"><ion-icon slot="start" name="albums" class="folder-icon"></ion-icon><ion-label><h2>${esc(p.name)}</h2><p>${p.items.length} modules</p></ion-label></ion-item>`).join('')}</ion-list><ion-button fill="clear" class="list-more" data-create><ion-icon slot="start" name="add"></ion-icon>New playlist</ion-button>`;
    }
  }
}
function createPlaylist(after) { showInput('New playlist','Playlist name',name=>{ const p={id:crypto.randomUUID(),name,items:[]}; playlists.push(p); save('playlists',playlists); render(); if (after) after(p); }); }
function addToPlaylist(item) {
  if (!item) return;
  showAction('Add to playlist', [ ...playlists.map(p=>({text:p.name,handler:()=>{ if (!p.items.includes(item.path)) p.items.push(item.path); save('playlists',playlists); notify(`Added to ${p.name}`); render(); }})), {text:'New playlist…',handler:()=>createPlaylist(p=>{p.items.push(item.path);save('playlists',playlists);notify(`Added to ${p.name}`);})} ]);
}
function share(item) {
  if (!item) return;
  const url=location.href.split('#')[0]+'#/track/'+item.path.split('/').map(encodeURIComponent).join('/');
  if (navigator.share) navigator.share({title:item.title+' – ShallowMOD',url}).catch(()=>{});
  else navigator.clipboard.writeText(url).then(()=>notify('Track link copied')).catch(()=>showInput('Track link','',()=>{},url));
}
function itemMenu(item) {
  const opts=[{text:fav(item.path)?'Remove from Favorites':'Add to Favorites',handler:()=>toggleFavorite(item)}, {text:'Play next',handler:()=>{ player.queue.splice(player.index+1,0,item);player.emit('queue');notify('Added to play next'); }}, {text:'Add to queue',handler:()=>{player.queue.push(item);player.emit('queue');notify('Added to queue');}}, {text:'Add to playlist',handler:()=>addToPlaylist(item)}, {text:'Share track',handler:()=>share(item)}, {text:'Open folder',handler:()=>navigate('browse',{folder:item.dir})}];
  if (view==='playlists'&&playlistId&&playlistId!=='favorites') opts.push({text:'Remove from playlist',role:'destructive',handler:()=>{const p=playlists.find(p=>p.id===playlistId);p.items=p.items.filter(path=>path!==item.path);save('playlists',playlists);render();}});
  showAction(item.title,opts);
}
$('view').addEventListener('click', e=>{
  const el=e.target.closest('[data-menu],[data-track],[data-more],[data-browse],[data-favorites],[data-playlists],[data-folder-index],[data-playlist],[data-create],[data-play-all],[data-playlist-menu]'); if(!el)return;
  if (el.hasAttribute('data-menu')) { e.stopPropagation(); itemMenu(list[+el.dataset.menu]); }
  else if (el.hasAttribute('data-track')) player.setQueue(list,+el.dataset.track);
  else if (el.hasAttribute('data-more')) {limit+=100; render();}
  else if (el.hasAttribute('data-browse')) navigate('browse',{folder:'Protracker'});
  else if (el.hasAttribute('data-favorites')) navigate('playlists',{playlistId:'favorites'});
  else if (el.hasAttribute('data-playlists')) navigate('playlists',{playlistId:null});
  else if (el.hasAttribute('data-folder-index')) navigate('browse',{folder:folder+'/'+$('view')._folders[+el.dataset.folderIndex]});
  else if (el.hasAttribute('data-playlist')) navigate('playlists',{playlistId:playlists[+el.dataset.playlist].id});
  else if (el.hasAttribute('data-create')) createPlaylist();
  else if (el.hasAttribute('data-play-all')) player.setQueue(list,0);
  else if (el.hasAttribute('data-playlist-menu')) {const p=playlists.find(x=>x.id===playlistId); showAction(p.name,[{text:'Rename',handler:()=>showInput('Rename playlist','Name',name=>{p.name=name;save('playlists',playlists);render();},p.name)},{text:'Delete playlist',role:'destructive',handler:()=>confirmAction('Delete playlist?',p.name,()=>{playlists=playlists.filter(x=>x!==p);save('playlists',playlists);playlistId=null;render();})}]);}
});
$('back').addEventListener('click',back); $('new-playlist').addEventListener('click',()=>createPlaylist());
$('tab-bar').addEventListener('ionTabsDidChange',e=>{const tab=e.detail.tab;if(!['home','browse','playlists'].includes(tab))return;history=[];folder='Protracker';playlistId=null;query='';$('searchbar').value='';setView(tab,false);});
// ion-tab-bar without ion-tabs emits clicks rather than ionTabsDidChange.
$('tab-bar').addEventListener('click',e=>{const tab=e.target.closest('ion-tab-button')?.getAttribute('tab');if(!tab)return;history=[];folder='Protracker';playlistId=null;query='';$('searchbar').value='';setView(tab,false);});
$('searchbar').addEventListener('ionInput',e=>{query=e.detail.value||''; if(query.trim()) {if(view!=='search')setView('search');else {limit=100;render();}} else if(view==='search')setView('home',false);});
function fmt(s) { s=Math.max(0,Math.floor(s||0)); return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`; }
function icon(id,name) { $(id).querySelector('ion-icon').setAttribute('name',name); }
function drawWave() {
  const canvas=$('np-wave'), rect=canvas.getBoundingClientRect(); if(!rect.width||!rect.height)return;
  const ratio=devicePixelRatio||1, w=Math.floor(rect.width*ratio), h=Math.floor(rect.height*ratio);
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
  const ctx=canvas.getContext('2d'); ctx.clearRect(0,0,w,h);
  const count=Math.max(1,Math.floor(rect.width/4)), total=Math.max(1,Math.ceil(player.duration*10));
  for(let i=0;i<count;i++) {
    const a=Math.floor(i*total/count), b=Math.max(a+1,Math.ceil((i+1)*total/count));
    let peak=0, known=false;
    for(let j=a;j<b;j++) if(player.peaks.has(j)){known=true;peak=Math.max(peak,player.peaks.get(j));}
    ctx.fillStyle=(i/count < player.position/(player.duration||1))?'#a99cff':known?'#888196':'#413b4e';
    const height=Math.max(2*ratio,Math.min(h,peak*h*2));
    ctx.fillRect(i*w/count,(h-height)/2,Math.max(1,2*ratio),height);
  }
  canvas.setAttribute('aria-valuemax',String(Math.round(player.duration||0))); canvas.setAttribute('aria-valuenow',String(Math.round(player.position||0))); canvas.setAttribute('aria-valuetext',`${fmt(player.position)} of ${fmt(player.duration)}`);
}
new ResizeObserver(drawWave).observe($('np-wave'));
function refreshPlayer() {
  const item=player.current, state=player.state;
  $('mini').hidden=!item; document.body.classList.toggle('has-track',!!item);
  $('np').classList.toggle('is-paused',state!=='playing');
  $('np-title').textContent=item?.title||'Nothing playing'; $('np-author').textContent=item?.author||'Pick a module';
  $('mini-title').textContent=item?.title||''; $('mini-author').textContent=item?.author||'';
  for(const id of ['np-play','mini-play']) {icon(id,state==='playing'?'pause':'play');$(id).setAttribute('aria-label',state==='playing'?'Pause':'Play');}
  icon('np-fav',item&&fav(item.path)?'star':'star-outline'); $('np-fav').setAttribute('aria-label',item&&fav(item.path)?'Remove from Favorites':'Add to Favorites');
  $('np-shuffle').setAttribute('aria-pressed',String(player.shuffle)); $('np-repeat').dataset.mode=player.repeat; $('np-repeat').setAttribute('aria-label',`Repeat: ${player.repeat}`);
  $('np-state').textContent=player.message||''; $('np-state').classList.toggle('error',state==='error'); $('np-retry').hidden=state!=='error';
  $('np-queue').innerHTML=item?`<ion-list-header>Up next</ion-list-header>${player.queue.slice(player.index+1,player.index+31).map((q,i)=>`<ion-item button detail="false" data-queue="${player.index+i+1}"><ion-label><h2>${esc(q.title)}</h2><p>${esc(q.author)}</p></ion-label></ion-item>`).join('')}`:'';
  drawWave();
}
player.addEventListener('track',e=>{const path=e.detail.item.path;recent=[path,...recent.filter(p=>p!==path)].slice(0,30);save('recent',recent);refreshPlayer();render();});
player.addEventListener('state',refreshPlayer); player.addEventListener('queue',refreshPlayer); player.addEventListener('peaks',drawWave);
player.addEventListener('time',()=>{$('np-pos').textContent=fmt(player.position);$('np-dur').textContent=fmt(player.duration);$('mini-bar').style.width=`${player.duration?100*player.position/player.duration:0}%`;drawWave();});
$('np-queue').addEventListener('click',e=>{const row=e.target.closest('[data-queue]');if(row){player.index=+row.dataset.queue;player.load(true);}});
for(const id of ['np-play','mini-play']) $(id).addEventListener('click',e=>{e.stopPropagation();player.toggle();});
for(const id of ['np-next','mini-next']) $(id).addEventListener('click',e=>{e.stopPropagation();player.next();});
$('np-prev').addEventListener('click',()=>player.previous()); $('np-shuffle').addEventListener('click',()=>player.setShuffle()); $('np-repeat').addEventListener('click',()=>player.setRepeat());
$('np-art').addEventListener('click',()=>player.toggle()); $('np-art').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();player.toggle();}});
$('np-fav').addEventListener('click',()=>toggleFavorite(player.current)); $('np-add').addEventListener('click',()=>addToPlaylist(player.current)); $('np-share').addEventListener('click',()=>share(player.current)); $('np-retry').addEventListener('click',()=>player.load(true));
function showFolder(item) { if(!item)return; $('np-modal').dismiss?.(); history.push({view,folder,playlistId,query});folder=item.dir;setView('browse',false); }
$('np-folder').addEventListener('click',()=>showFolder(player.current));
function openComposer() { if(player.current) showFolder({...player.current,dir:'Protracker/'+player.current.author}); }
$('np-author').addEventListener('click',openComposer); $('np-author').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openComposer();}});
$('np-close').addEventListener('click',()=> $('np-modal').dismiss());
$('mini').addEventListener('click',()=>{if(!desktop.matches&&player.current)$('np-modal').present();});
const wave=$('np-wave'); function waveSeek(e) {const rect=wave.getBoundingClientRect();player.seek(Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width))*player.duration);}
wave.addEventListener('pointerdown',e=>{wave.setPointerCapture(e.pointerId);waveSeek(e);}); wave.addEventListener('pointermove',e=>{if(e.buttons)waveSeek(e);});
wave.addEventListener('keydown',e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();player.seek(player.position+(e.key==='ArrowLeft'?-5:5));}else if(e.key==='Home'){e.preventDefault();player.seek(0);}else if(e.key==='End'){e.preventDefault();player.seek(player.duration);}});
document.addEventListener('keydown',e=>{if(e.target.matches('input,textarea,ion-searchbar')||e.target.closest('ion-alert,ion-action-sheet')||e.target===wave)return; if(e.code==='Space'){e.preventDefault();player.toggle();}else if(e.shiftKey&&e.key==='ArrowRight'){e.preventDefault();player.next();}else if(e.shiftKey&&e.key==='ArrowLeft'){e.preventDefault();player.previous();}else if(e.key.toLowerCase()==='f'&&!e.metaKey&&!e.ctrlKey)toggleFavorite(player.current);});
async function loadIndex() {
  try {
    const response=await fetch('data/index.json');if(!response.ok)throw new Error(`HTTP ${response.status}`);
    const data=await response.json();
    tracks=data.tracks.filter(([path])=>isArchivePath(path)).map(([path,size])=>{const t=metadata(path,size);t.search=norm(t.title+' '+t.author+' '+t.path);return t;});
    byPath=new Map(tracks.map(t=>[t.path,t]));loaded=true;render();
    openLink();
  } catch(e) { $('view').innerHTML=`<div class="empty"><p>Could not load the Modland index: ${esc(e.message)}</p><ion-button id="index-retry">Retry</ion-button></div>`; $('index-retry').onclick=loadIndex; }
}
function openLink() {
  if(!location.hash.startsWith('#/track/'))return;
  try { const path=location.hash.slice(8).split('/').map(decodeURIComponent).join('/');const item=itemFor(path); if(!item)throw new Error();player.setQueue([item],0,false); }
  catch {notify('Invalid track link.');}
}
window.addEventListener('hashchange',openLink);
loadIndex();
