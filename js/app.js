import { Player } from './player.js';
import { connectMediaSession } from './media-session.js';
import { BROWSE_ROOT, createBrowseIndex, groupLabel } from './browse.js';
import { metadata, isArchivePath, demozooByline, displayCredit, withArchiveChecksum } from './mod.js';
import { fetchMODInfo, visibleSamples } from './module-info.js';
import { createSampleIndex, createSampleIndexFromShards, createSampleLabelIndex, createSampleLabelIndexFromShards } from './sample-worker.js';
import { createSampleLoader, createSampleLabelLoader } from './sample-store.js';
import { createSampleStatusIndex } from './sample-status.js';
import { parsePlaylist, formatPlaylist } from './playlist-format.js';
import { artworkImage, artworkStyle, playlistArtStyle } from './artwork.js';
import { paintAvatars } from './avatars.js';
import { swipeable, preventDoubleTapZoom } from './gestures.js';
import { AppearanceSettings, DEFAULT_HUE, DEFAULT_SLIDER_HUE, accentRgb } from './appearance.js';
import { SoundSettings, DEFAULT_MODEL, DEFAULT_MIX } from './sound-settings.js';
import { HELP, ABOUT } from './help.js';
import { SyncStore } from './sync-store.js';
import { SyncService } from './sync.js';
import { SyncSheet } from './sync-sheet.js';
import { SearchHistory } from './search-history.js';
import { toBundle, parseBundle, mergeImport, fileName as dataFileName } from './user-data.js';
import { confirmDialog } from './ui.js';
import { Install, registerServiceWorker } from './install.js';
import { trackTags as sourceTags, createTagIndex, formatRanking } from './tags.js';
import { TagService } from './tag-service.js';
import { TagSheet } from './tag-sheet.js';
import { CurationUI } from './curation-ui.js';
import { enrichFromSceneOrg, competitionResults, releaseDate } from './sceneorg.js';
import { createCompetitionIndex, dailyCompetitionEvents, daySeed, millisecondsToNextDay } from './charts.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const norm = s => s.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem('shallowmod.'+key)) ?? fallback; } catch { return fallback; } };
let syncStore;
const rawSave = (key, val) => { try { localStorage.setItem('shallowmod.'+key, JSON.stringify(val)); } catch { notify('Could not save local data in this browser.'); } };
const save = (key, val) => { rawSave(key,val); syncStore?.localChange(key); };
const shuffle = items => { const out=[...items]; for(let i=out.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[out[i],out[j]]=[out[j],out[i]];} return out; };
let favorites = read('favorites', []), playlists = read('playlists', []), recent = read('recent', []), recentPlaylists = read('recentPlaylists', []), plays = read('plays', {});
let heard=0, counted=false, lastAudioTime=null, listeningPath=null, listeningDuration=0;
let tracks = [], byPath = new Map(), byComposer = new Map(), byTag = new Map(), suggestions = [], mixes = [];
let browseIndex = createBrowseIndex([]), browseGroup = null, charts = createCompetitionIndex([]);
let list = [], limit = 100, view = 'home', folder = BROWSE_ROOT, playlistId = null, composer = '', selectedTag = '', selectedEvent = null, selectedCompetition = null, eventQuery = '', generated = '', settingsPage = '', trackItem = null, query = '', history = [], loaded = false, needsMore = false;
let searchSort = 'Relevance', searchDescending = false;
let trackInfo = null, infoRequest = null, selectedSample = null;
let sampleWorker = null, sampleState = null, sampleSequence = 0, sampleTimer = null, useSampleFallback = false;
const sampleFallback = createSampleLoader(createSampleIndexFromShards,createSampleIndex);
const labelFallback = createSampleLabelLoader(createSampleLabelIndexFromShards,createSampleLabelIndex,createSampleIndexFromShards);
let slotWorker = null, slotState = null, slotSequence = 0, slotFallback = null, useSlotFallback = false;
let eventDecades = new Set(), eventYears = new Set();
let chartDay = daySeed(), chartTimer = null, chartRefreshPending = false;
const player = new Player();
connectMediaSession(player);
window.shallowmod = {player};
const appearance = new AppearanceSettings();
function applyAppearance(hue=appearance.hue) { document.body.style.setProperty('--ion-color-primary-rgb',accentRgb(hue).join(', ')); const val=$('accent-value'); if(val)val.textContent=hue===DEFAULT_HUE?'Default':`${hue}°`; const reset=$('accent-reset'); if(reset)reset.disabled=hue===DEFAULT_HUE; }
appearance.addEventListener('change',()=>applyAppearance()); applyAppearance();
const stateForSync=()=>({favorites,playlists,recent,recentPlaylists,plays});
syncStore=new SyncStore(stateForSync, patch=>{
  if('favorites' in patch) favorites=patch.favorites;
  if('playlists' in patch) playlists=patch.playlists;
  if('recent' in patch) recent=patch.recent;
  if('recentPlaylists' in patch) recentPlaylists=patch.recentPlaylists;
  if('plays' in patch) plays=patch.plays;
  for(const [key,value] of Object.entries(patch)) rawSave(key,value);
},read('syncMeta',{}),meta=>rawSave('syncMeta',meta));
const sound=new SoundSettings();
function applySound() { player.setModel(sound.model); player.setStereoMix(sound.mix); }
sound.addEventListener('change',applySound); applySound();
const searchHistory=new SearchHistory();
const tags=new TagService();
const trackTags=item=>sourceTags(item,tags);
const tagSheet=new TagSheet(tags);
const sync=new SyncService({store:syncStore,sound,appearance,curation:tags,searches:searchHistory});
const syncSheet=new SyncSheet(sync,{onOpen:()=>navigate('settings',{settingsPage:'Playlist cloud sync'}),onImportData:()=>$('user-data-input').click(),onExportData:exportUserData,onPasskeyBlocked:()=>notify('This browser cannot use passkeys. Use a sync key instead.')});
sync.addEventListener('applied',()=>{render();refreshPlayer();});
sync.addEventListener('status',()=>{const icon=$('view').querySelector('[data-settings="Playlist cloud sync"] ion-icon');if(icon)icon.name=!sync.enabled?'cloud-outline':sync.status==='error'?'cloud-offline-outline':'cloud-done-outline';});
window.shallowmod.sync=sync;
window.shallowmod.tags=tags;
let editCurator=null;
const curationUI=new CurationUI(tags,sync,{root:$('view'),isCurrent:()=>view==='curation',rerender:()=>render(),showEdits:cid=>navigate('curation',{editCurator:cid})});
// Keep invite secrets out of the address bar before any network requests.
if(location.hash.startsWith('#/curate/')){curationUI.invite(location.hash.slice(9));window.history.replaceState(null,'',location.pathname+location.search+'#/curation');}
function updateTagTab() {
  const tab=$('tab-bar').querySelector('[tab="curation"]');tab.hidden=!tags.cid;tab.querySelector('ion-label').textContent=tags.isAdmin?'Admin':'Curation';
}
tags.addEventListener('change',()=>{
  updateTagTab();
  if(!loaded)return;
  byTag=createTagIndex(tracks,tags);
  for(const t of tracks)t.search=t.searchBase+' '+norm(trackTags(t).flatMap(tag=>[tag.label,...(tag.aliases||[])]).join(' '));
  refreshPlayer();if(view!=='curation')render();
});
updateTagTab();
const install=new Install();
const INSTALL_HIDDEN_KEY='shallowmod.installHidden', INSTALL_HIDE_MS=30*86400000;
let installHiddenForSession=false;
function installCard() {
  let hidden=installHiddenForSession;
  try { hidden ||= Date.now()-Number(localStorage.getItem(INSTALL_HIDDEN_KEY))<INSTALL_HIDE_MS; } catch {}
  return !install.available||hidden?'':`<ion-list inset class="install-card"><ion-item button detail="false" lines="none" data-install>
    <img slot="start" class="thumb" src="icons/icon-192.png" alt=""><ion-label class="ion-text-wrap"><h2>Install ShallowMOD</h2><p>Opens as an app from your home screen</p></ion-label>
    <ion-button slot="end" fill="clear" color="medium" data-install-hide aria-label="Hide install suggestion"><ion-icon slot="icon-only" name="close"></ion-icon></ion-button></ion-item></ion-list>`;
}
function showInstall() { $('install-app-wrap').hidden=!install.available; }
install.addEventListener('change',()=>{showInstall();if(loaded&&(view==='home'||(view==='settings'&&!settingsPage)))render();});
$('install-app').addEventListener('click',e=>{e.preventDefault();install.install();});
showInstall();registerServiceWorker();
preventDoubleTapZoom(document);
const REPEAT_LABELS = {off:'Repeat: off', all:'Repeat: playlist', one:'Repeat: this tune'};
const desktop = matchMedia('(min-width: 992px)');
function placePlayer() { if(desktop.matches)$('np-modal').dismiss?.(); (desktop.matches ? $('side-panel') : $('np-host')).appendChild($('np')); document.body.classList.toggle('has-side-panel',desktop.matches); drawWave(); }
desktop.addEventListener('change',placePlayer);
$('np-modal').breakpoints=[0,1]; $('np-modal').initialBreakpoint=1;
placePlayer();
async function notify(message) { const toast = document.createElement('ion-toast'); toast.message = message; toast.duration = 2600; toast.position = 'top'; document.body.append(toast); await toast.present(); }
function showAction(header, buttons) { const sheet = document.createElement('ion-action-sheet'); sheet.header=header; sheet.buttons=[...buttons,{text:'Cancel',role:'cancel'}]; document.body.append(sheet); sheet.present(); }
function showInput(header, placeholder, onSave, value='') { const alert=document.createElement('ion-alert'); alert.header=header; alert.inputs=[{name:'value',type:'text',placeholder,value}]; alert.buttons=[{text:'Cancel',role:'cancel'},{text:'Save',handler:data=> { if (!data.value.trim()) return false; onSave(data.value.trim()); }}]; document.body.append(alert); alert.present(); }
function confirmAction(header, message, action) { const alert=document.createElement('ion-alert'); alert.header=header; alert.message=message; alert.buttons=[{text:'Cancel',role:'cancel'},{text:'Delete',role:'destructive',handler:action}]; document.body.append(alert); alert.present(); }
const snapshot = () => ({editCurator,view,folder,browseGroup,playlistId,composer,selectedTag,selectedEvent,selectedCompetition,eventQuery,eventDecades:[...eventDecades],eventYears:[...eventYears],generated,settingsPage,trackItem,selectedSample,query});
function restore(s) { ({editCurator,view,folder,browseGroup,playlistId,composer,selectedTag,selectedEvent,selectedCompetition,eventQuery,generated,settingsPage,trackItem,selectedSample,query}=s);eventDecades=new Set(s.eventDecades||[]);eventYears=new Set(s.eventYears||[]); }
function setView(next, push=true) { if(view==='track' && next!=='track')cancelTrackInfo(); if(push)history.push(snapshot()); view=next; limit=100; render(); $('content').scrollToTop(0); }
function navigate(next, changes={}) { history.push(snapshot()); if('editCurator' in changes)editCurator=changes.editCurator; if('folder' in changes)folder=changes.folder; if('browseGroup' in changes)browseGroup=changes.browseGroup; if('playlistId' in changes)playlistId=changes.playlistId; if('composer' in changes)composer=changes.composer; if('selectedTag' in changes)selectedTag=changes.selectedTag; if('selectedEvent' in changes)selectedEvent=changes.selectedEvent; if('selectedCompetition' in changes)selectedCompetition=changes.selectedCompetition; if('eventQuery' in changes)eventQuery=changes.eventQuery; if('eventDecades' in changes)eventDecades=new Set(changes.eventDecades); if('eventYears' in changes)eventYears=new Set(changes.eventYears); if('generated' in changes)generated=changes.generated; if('settingsPage' in changes)settingsPage=changes.settingsPage; if('trackItem' in changes)trackItem=changes.trackItem; if('selectedSample' in changes)selectedSample=changes.selectedSample; setView(next,false); }
function back() { if(view==='track')cancelTrackInfo(); const prev=history.pop(); if(prev) { restore(prev); $('searchbar').value=query; limit=100; render(); $('content').scrollToTop(0); } else setView('home',false); }
function title() { return ({home:'',search:'',shared:'Shared samples',composer:'',tag:'',tags:'Tags',events:'Competitions',event:'',competition:'',track:'',curation:editCurator?'Edits':tags.isAdmin?'Admin':'Curation',generated,settings:settingsPage || 'Settings',browse:folder===BROWSE_ROOT?(browseGroup===null?'Browse':groupLabel(browseGroup)):folder.split('/').at(-1),playlists:playlistId==='favorites'?'Favorites':playlists.find(p=>p.id===playlistId)?.name||'Playlists'})[view]; }
function cancelTrackInfo() {
  if(infoRequest){infoRequest.abort();infoRequest=null;if(trackInfo?.status==='loading')trackInfo=null;}
}
function loadTrackInfo(item, retry=false) {
  if(!item)return;
  if(!retry && player.moduleInfo?.path===item.path && trackInfo?.data!==player.moduleInfo){cancelTrackInfo();trackInfo={path:item.path,status:'ready',data:player.moduleInfo};return;}
  if(!retry && trackInfo?.path===item.path)return;
  cancelTrackInfo();
  const controller=infoRequest=new AbortController(), path=item.path;
  trackInfo={path,status:'loading'};
  fetchMODInfo(path,{signal:controller.signal,size:item.size,modarchive:item.modarchive,archiveChecksum:item.archiveChecksum}).then(data=>{
    if(infoRequest!==controller)return;infoRequest=null;trackInfo={path,status:'ready',data};
    if(view==='track' && trackItem?.path===path)render();
  }).catch(error=>{
    if(infoRequest!==controller)return;infoRequest=null;
    if(error.name==='AbortError')return;
    trackInfo={path,status:'error',error:error.message||'Could not load module information.'};
    if(view==='track' && trackItem?.path===path)render();
  });
}
// The optional sample database is loaded on demand, normally in a worker.
function currentSampleKey() {
  if(view==='shared'&&trackItem)return selectedSample?`sample\n${JSON.stringify([trackItem.path,selectedSample.number,selectedSample.length])}`:`shared\n${trackItem.path}`;
  if(view==='search'&&/^sample:/i.test(query.trim()))return `search\n${query.trim().slice(7).trim()}`;
  return null;
}
function sampleComplete(data) {
  if(!sampleState || data.id!==sampleState.id)return;
  sampleState={...sampleState,status:data.error?'error':'ready',error:data.error,result:data.result,coverage:data.coverage,stale:data.stale,storage:data.storage,nextCheck:data.nextCheck};
  clearTimeout(sampleTimer);
  if(!data.error && Number.isFinite(data.nextCheck))sampleTimer=setTimeout(()=>{sampleState=null;if(currentSampleKey())render();},Math.max(0,data.nextCheck-Date.now()));
  if(currentSampleKey()===sampleState.key)render();
}
function fallbackSampleRequest(state) {
  (state.type==='search'?labelFallback():sampleFallback()).then(index=>{if(sampleState?.id===state.id)sampleComplete({id:state.id,result:state.type==='search'?index.search(state.value):state.type==='shared'?index.shared(state.value):index.sharedSample(...JSON.parse(state.value)),coverage:index.coverage,stale:index.stale,storage:index.storage,nextCheck:index.nextCheck});})
    .catch(error=>sampleComplete({id:state.id,error:error.message||'Could not load the sample index.'}));
}
function sampleRequest(type,value) {
  const key=`${type}\n${value}`;
  if(sampleState?.key===key && (sampleState.status!=='ready'||!sampleState.nextCheck||Date.now()<sampleState.nextCheck))return sampleState;
  const id=++sampleSequence;
  sampleState={key,id,type,value,status:'loading'};
  if(useSampleFallback){fallbackSampleRequest(sampleState);return sampleState;}
  try {
    if(!sampleWorker){
      sampleWorker=new Worker(new URL('./sample-worker.js',import.meta.url),{type:'module'});
      sampleWorker.onmessage=({data})=>sampleComplete(data);
      sampleWorker.onerror=event=>{
        event.preventDefault();sampleWorker?.terminate();sampleWorker=null;useSampleFallback=true;
        if(sampleState?.status==='loading')fallbackSampleRequest(sampleState);
      };
    }
    sampleWorker.postMessage({id,type,value});
  } catch {
    sampleWorker?.terminate();sampleWorker=null;useSampleFallback=true;fallbackSampleRequest(sampleState);
  }
  return sampleState;
}
// A smaller separate summary supplies icons without downloading the full index.
function slotComplete(data) {
  if(!slotState || data.id!==slotState.id)return;
  slotState={...slotState,status:data.error?'error':'ready',error:data.error,result:data.result};
  paintSampleSlots();
}
function fallbackSlotRequest(state) {
  if(!slotFallback)slotFallback=fetch('data/sample-status.json',{cache:'no-cache'}).then(response=>{
    if(!response.ok)throw new Error(response.status===404?'Sample occurrence indicators are not available in this build.':`Sample occurrence download failed (HTTP ${response.status}).`);
    return response.json();
  }).then(createSampleStatusIndex).catch(error=>{slotFallback=null;throw error;});
  slotFallback.then(index=>slotComplete({id:state.id,result:index.get(state.path)}))
    .catch(error=>slotComplete({id:state.id,error:error.message||'Could not load sample occurrences.'}));
}
function sampleSlots(path) {
  if(slotState?.path===path)return slotState;
  const state=slotState={id:++slotSequence,path,status:'loading'};
  if(useSlotFallback){fallbackSlotRequest(state);return state;}
  try {
    if(!slotWorker){
      slotWorker=new Worker(new URL('./sample-status.js',import.meta.url),{type:'module'});
      slotWorker.onmessage=({data})=>slotComplete(data);
      slotWorker.onerror=event=>{
        event.preventDefault();slotWorker?.terminate();slotWorker=null;useSlotFallback=true;
        if(slotState?.status==='loading')fallbackSlotRequest(slotState);
      };
    }
    slotWorker.postMessage({id:state.id,path});
  } catch {
    slotWorker?.terminate();slotWorker=null;useSlotFallback=true;fallbackSlotRequest(state);
  }
  return state;
}
function sampleStatus(state) {
  if(state.status==='loading')return '<div class="empty" role="status"><ion-spinner></ion-spinner><p>Loading sample index…</p></div>';
  return `<div class="empty" role="status"><p>${esc(state.error||'Sample index is unavailable.')}</p><ion-button data-sample-retry>Retry</ion-button></div>`;
}
function sampleCoverage(coverage, state) {
  const missing=['missing','pending','io_error','checksum_mismatch'].reduce((n,k)=>n+(coverage?.[k]||0),0);
  const count=(coverage?.parsed||0).toLocaleString();
  return `Sample index: ${count} supported modules${missing?` · ${missing.toLocaleString()} awaiting indexing`:''}.${state?.stale?' Saved copy; update unavailable.':''}${state?.storage===false?' Not saved on this device.':''}`;
}
const SAMPLE_NOTICE='Sample text preserves historical data from publicly available music files; contact details may be outdated.';
const bytesText = n => `${n.toLocaleString()} bytes`;
function infoRow(label,value,mono=false) { return `<ion-item><ion-label class="ion-text-wrap"><p>${esc(label)}</p><h2${mono?' class="info-file"':''}>${esc(value)}</h2></ion-label></ion-item>`; }
function sceneSource(label, url, body, competition = null) {
  return `<ion-item><ion-label class="ion-text-wrap"><p>${esc(label)}</p><h2>${esc(body)}</h2><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Scene.org source</a></ion-label>${competition===null?'':`<ion-button fill="clear" slot="end" data-chart-competition="${competition}">Chart</ion-button>`}</ion-item>`;
}
function resultText(result) {
  const points=result.score ? `${result.score} pts` : '';
  return [result.party,result.name,formatRanking(result.ranking),points].filter(Boolean).join(' · ');
}
function sampleSlotMarkup(sample,occurrences,slots) {
  const number=String(sample.number).padStart(2,'0');
  const name=`sample ${number}${sample.name.trim()?`: ${sample.name.trim()}`:''}`;
  const indexed=slots.get(sample.number), matches=indexed?.length===sample.length?indexed:null;
  if(occurrences?.status==='loading')return '<span class="sample-find" aria-hidden="true">–</span>';
  if(!matches) {
    const label=`Occurrence unknown for ${name}: ${occurrences?.status==='error'?'index unavailable':'not indexed or changed'}`;
    return `<span class="sample-find" role="img" aria-label="${esc(label)}" title="${esc(label)}"><ion-icon name="help-circle-outline" aria-hidden="true"></ion-icon></span>`;
  }
  if(!matches.shared) {
    const label=`No other indexed songs use ${name}`;
    return `<span class="sample-find" role="img" aria-label="${esc(label)}" title="${esc(label)}">-</span>`;
  }
  const label=`Find other occurrences of ${name}`;
  return `<button type="button" class="sample-find" data-sample-find="${sample.number}" aria-label="${esc(label)}" title="${esc(label)}"><ion-icon name="search-outline" aria-hidden="true"></ion-icon></button>`;
}
function sampleSlotLegend(occurrences) {
  if(occurrences.status==='loading')return '<p class="sound-note" role="status">Checking indexed sample occurrences…</p>';
  if(occurrences.status==='error')return `<p class="sound-note" role="status">${esc(occurrences.error)} <ion-button fill="clear" size="small" data-slot-retry>Retry</ion-button></p>`;
  return '<p class="sound-note sample-key"><span><ion-icon name="search-outline" aria-hidden="true"></ion-icon> Other songs</span><span><span aria-hidden="true">-</span> No other indexed songs</span><span><ion-icon name="help-circle-outline" aria-hidden="true"></ion-icon> Unknown</span></p>';
}
// Update only the indicators as they arrive, preserving scroll and focus.
function paintSampleSlots() {
  if(view!=='track'||trackItem?.path!==slotState?.path||trackInfo?.path!==trackItem.path)return;
  const samples=trackInfo.data?.header?.samples;if(!samples)return;
  const slots=new Map((slotState.result||[]).map(slot=>[slot.number,slot]));
  for(const sample of samples) {
    if(!sample.length)continue;
    const current=$('view').querySelector(`[data-sample-row="${sample.number}"] .sample-find`);
    if(current)current.outerHTML=sampleSlotMarkup(sample,slotState,slots);
  }
  const legend=$('view').querySelector('[data-slot-legend]');
  if(legend)legend.innerHTML=sampleSlotLegend(slotState);
}
function moduleInfoView(item) {
  const state=trackInfo?.path===item.path?trackInfo:null, data=state?.data, header=data?.header;
  const size=data?.size || item.size;
  const dz=item.demozoo, scene=item.sceneorg, ma=item.modarchive, byline=demozooByline(dz);
  const rows=[infoRow('Composer (Modland folder)',item.author),infoRow('File',item.path,true),
    ...(size?[infoRow('File size',bytesText(size))]:[]),
    ...(byline?[infoRow('Credits',byline)]:dz?.groups.length?[infoRow('Affiliations',dz.groups.join(' ^ '))]:[]),
    ...(scene?.needsCuration?[infoRow('Metadata', 'Needs curation · sources differ')]:[]),
    ...(dz?.date?[infoRow(scene?.dates.length?'Released (DemoZoo)':'Released',dz.date)]:[]),
    ...(scene?.dates??[]).map(d=>sceneSource('Released (Scene.org)',d.url,d.value)),
    ...(dz?.competitions??[]).map(c=>{
      const label=scene?.results.length?'Competition (DemoZoo)':'Competition';
      const text=scene?.results.length?resultText(c):[c.party,c.name,formatRanking(c.ranking)].filter(Boolean).join(' · ');
      return charts.competitions.has(c.id)?`<ion-item button detail="true" data-chart-competition="${c.id}"><ion-label class="ion-text-wrap"><p>${esc(label)}</p><h2>${esc(text)}</h2></ion-label></ion-item>`:infoRow(label,text);
    }),
    ...(scene?.results??[]).map(c=>{
      const event=c.event_end&&c.event_end!==c.event_date?`${c.event_date} to ${c.event_end}`:c.event_date;
      const dates=event?.length>4?` · Party dates ${event}`:'';
      return sceneSource('Competition (Scene.org)',c.url,resultText(c)+dates,charts.competitions.has(c.id)?c.id:null);
    }),
    ...(dz?[`<ion-item><ion-label class="ion-text-wrap"><p>Source</p><a href="https://demozoo.org/music/${dz.id}/" target="_blank" rel="noopener noreferrer" aria-label="View song information source (opens in a new tab)">View source</a></ion-label></ion-item>`]:[]),
    ...(ma?[`<ion-item><ion-label class="ion-text-wrap"><p>Source</p><a href="https://modarchive.org/index.php?request=view_by_moduleid&amp;query=${ma.id}" target="_blank" rel="noopener noreferrer" aria-label="View on The Mod Archive (opens in a new tab)">The Mod Archive</a></ion-label></ion-item>`]:[]),
    ...(header?[infoRow('Title in module',header.title||'Untitled'),infoRow('Format',`4-channel MOD (${header.signature})`),infoRow('Song length',`${header.positions} ${header.positions===1?'position':'positions'}`),infoRow('Patterns used',header.patterns)]:[])].join('');
  let content='';
  if(state?.status==='loading') content='<div class="info-loading" role="status" aria-live="polite"><ion-spinner name="crescent"></ion-spinner><span>Loading module information…</span></div>';
  else if(state?.status==='error') content=`<div class="info-loading" role="status" aria-live="polite"><span>${esc(state.error)}</span><ion-button fill="clear" size="small" data-info-retry>Retry</ion-button></div>`;
  else if(header){
    const samples=visibleSamples(header.samples), hasAudio=samples.some(sample=>sample.length>0);
    const occurrences=hasAudio?sampleSlots(item.path):null;
    const slots=new Map((occurrences?.result||[]).map(slot=>[slot.number,slot]));
    const sampleRows=samples.map(sample=>{
      const number=String(sample.number).padStart(2,'0');
      const loop=sample.length>0 && sample.loopLength>2;
      const spoken=[`Sample ${number}`,sample.name.trim(),...(sample.length?[`volume ${sample.volume}`,`size ${sample.length} bytes`,...(loop?['loop enabled']:[])]:[])].filter(Boolean).join(', ');
      const occurrence=sample.length?sampleSlotMarkup(sample,occurrences,slots):'';
      return `<ion-item class="sample-item"><div class="sample-grid${sample.length?'':' sample-text-only'}" data-sample-row="${sample.number}" role="group" aria-label="${esc(spoken)}"><span class="sample-number">${number}</span><span class="sample-name">${esc(sample.name)}</span>${sample.length?`<span class="sample-volume">${sample.volume}</span><span class="sample-size">${sample.length.toLocaleString()}</span><span class="sample-loop">${loop?'<ion-icon name="repeat" aria-label="Loop enabled"></ion-icon>':''}</span>${occurrence}`:''}</div></ion-item>`;
    }).join('');
    const key=hasAudio?`<div data-slot-legend>${sampleSlotLegend(occurrences)}</div>`:'';
    content=`<h3 class="sound-section">Samples</h3>${samples.length?`<div class="sample-grid sample-head" aria-hidden="true"><span></span><span></span><span>Vol</span><span>Bytes</span><span></span><span>Used in</span></div><ion-list inset class="sample-list">${sampleRows}</ion-list>${key}`:'<p class="sound-note">No named or non-empty samples.</p>'}<p class="sound-note">${esc(SAMPLE_NOTICE)}</p>`;
  }
  return `<div class="settings-container sound-content track-info"><h3 class="sound-section">Song info</h3><ion-list inset>${rows}</ion-list>${content}</div>`;
}
function showTrackInfo(item) { if(item && !(view==='track' && trackItem?.path===item.path))navigate('track',{trackItem:item}); }
function fav(path) { return favorites.includes(path); }
function toggleFavorite(item) { if(!item)return; favorites=fav(item.path)?favorites.filter(p=>p!==item.path):[...favorites,item.path];save('favorites',favorites);render();refreshPlayer(); }
function itemFor(path) { return byPath.get(path) || (isArchivePath(path) ? metadata(path) : null); }
function thumb(item, cls='thumb') { return `<div class="${cls}" style="${artworkStyle(item)}" aria-hidden="true"></div>`; }
function artBox(cls,art,icon='',label='',avatar='') { return `<div class="${cls} ${art}">${icon?`<ion-icon name="${icon}"></ion-icon>`:''}${avatar?`<div class="art-avatar" data-composer="${esc(avatar)}"><ion-icon name="person"></ion-icon></div>`:''}${label?`<span class="art-label">${esc(label)}</span>`:''}</div>`; }
// Composer names are fetched without offline caching so withdrawals can take effect.
async function showComposerName(handle, target, count) {
  try {
    const response=await fetch('data/composers.json',{cache:'no-store'});if(!response.ok)return;
    const data=await response.json(), stamp=Date.parse(data.verified), age=Date.now()-stamp;
    if(data.version!==1||!Number.isFinite(stamp)||age < -300000||age > 72*3600000||!data.names||!Object.prototype.hasOwnProperty.call(data.names,handle))return;
    const entry=data.names[handle], name=Array.isArray(entry)&&entry[1];
    if(typeof name!=='string'||!name.trim()||name.length>511||/[\x00-\x1f\x7f]/.test(name))return;
    if(view==='composer'&&composer===handle&&target.isConnected)target.textContent=`${name} · ${tuneCount(count)}`;
  } catch { /* Names are optional; retain the usual composer page. */ }
}
function trackSubtitle(item) { return [displayCredit(item),releaseDate(item)].filter(Boolean).join(' · '); }
function trackRow(item,index,reorder=false,composerShortcut=false,ranking=undefined,sharedCount=undefined,sameSlots=undefined) {
  const credit=displayCredit(item), date=releaseDate(item);
  const subtitle=(composerShortcut?`<a href="#" class="track-composer-link" data-search-composer="${index}" aria-label="${esc(credit+', open Modland composer directory '+item.author)}">${esc(credit)}</a>${date?` · ${esc(date)}`:''}`:esc(trackSubtitle(item)))+(sharedCount===undefined?'':` · ${sharedCount} shared ${sharedCount===1?'sample':'samples'}`)+(sameSlots?.length?` · Also in this song: ${sameSlots.length===1?'sample':'samples'} ${sameSlots.map(n=>String(n).padStart(2,'0')).join(', ')}`:'');
  const tags=trackTags(item), sub=tags.length?`<p class="row-sub"><span class="row-subtitle">${subtitle}</span><span class="row-tags">${tags.map(t=>`<span class="row-tag">${esc(t.label)}</span>`).join('')}</span></p>`:`<p>${subtitle}</p>`;
  const rank=ranking===undefined?'':`<ion-note slot="start" class="chart-rank" title="${esc(ranking?formatRanking(ranking):'No recorded placing')}" aria-label="${esc(ranking?`Placing ${formatRanking(ranking)}`:'No recorded placing')}">${esc(ranking?formatRanking(ranking):'—')}</ion-note>`;
  return `<ion-item button detail="false" class="tune-row ${player.current?.path===item.path?'is-current':''} ${fav(item.path)?'is-favorite':''}" data-track="${index}" lines="full">${rank}<div slot="start">${thumb(item)}</div><ion-label><h2>${esc(item.title)}</h2>${sub}</ion-label><ion-icon slot="end" name="star" class="fav-mark" aria-label="Favorite"></ion-icon><ion-button slot="end" fill="clear" data-menu="${index}" aria-label="More"><ion-icon slot="icon-only" name="ellipsis-horizontal"></ion-icon></ion-button>${reorder?'<ion-reorder slot="end"></ion-reorder>':''}</ion-item>`;
}
const tuneCount = n => `${n.toLocaleString()} ${n===1?'module':'modules'}`;
function trackList(items, options={}) {
  list=items; needsMore ||= items.length>limit;
  if(!items.length)return options.empty?`<div class="empty"><p>${esc(options.empty)}</p></div>`:'<ion-list class="tune-list"></ion-list>';
  const rows=items.slice(0,limit).map((item,i)=>trackRow(item,i,options.reorder,options.composerShortcut,options.rankings?.[i],options.sharedCounts?.[i],options.sameSlots?.[i])).join('');
  return `<ion-list class="tune-list">${options.reorder?`<ion-reorder-group id="playlist-reorder">${rows}</ion-reorder-group>`:rows}</ion-list>`;
}
const tagChip = (tag, count=null) => `<ion-chip data-open-tag="${esc(tag.id)}" role="button" tabindex="0" class="tag-chip">${esc(tag.label)}${count===null?'':`<span class="tag-count">${count}</span>`}</ion-chip>`;
function tagChips() { const top=[...byTag.values()].filter(t=>t.items.length).sort((a,b)=>b.items.length-a.items.length||a.label.localeCompare(b.label)).slice(0,12);return top.length?`<h2 class="section-title">Tags</h2><div class="chips">${top.map(t=>tagChip(t,t.items.length)).join('')}<ion-chip data-all-tags role="button" tabindex="0" outline>All tags</ion-chip></div>`:''; }
function chartCards(events) {
  return events.map((event,i)=>{
    const competitions=`${event.competitions.size.toLocaleString()} ${event.competitions.size===1?'competition':'competitions'}`, modules=tuneCount(event.paths.size);
    return `<a class="shelf-card" href="#" data-chart-event="${event.id}" aria-label="${esc(event.name+', '+competitions+', '+modules)}">${artBox('shelf-art',`mix-art mix-art-${i%6}`,'trophy-outline',event.name)}<span class="shelf-title">${esc(event.name)}</span><span class="shelf-sub">${esc(competitions)}</span><span class="shelf-sub">${esc(modules)}</span></a>`;
  }).join('');
}
function chartShelf() {
  const now=new Date(), events=dailyCompetitionEvents(charts,now);chartDay=daySeed(now);chartRefreshPending=false;
  if(!charts.events.size)return '';
  return `<div class="chart-heading"><h2 class="section-title">Competitions</h2><ion-button fill="clear" size="small" data-all-events>All events</ion-button></div>${events.length?`<div class="shelf chart-shelf">${chartCards(events)}</div>`:''}`;
}
function refreshChartShelf() {
  const shelf=view==='home'&&loaded?$('view').querySelector('.chart-shelf'):null;
  if(!shelf){chartRefreshPending=false;return;}
  if(shelf.contains(document.activeElement)){chartRefreshPending=true;return;}
  chartRefreshPending=false;const left=shelf.scrollLeft;shelf.innerHTML=chartCards(dailyCompetitionEvents(charts));shelf.scrollLeft=left;
}
function scheduleChartRefresh(now=new Date()) {
  if(chartTimer!==null)clearTimeout(chartTimer);
  chartTimer=setTimeout(checkChartDay,Math.max(1000,millisecondsToNextDay(now)+50));
}
function checkChartDay() {
  const now=new Date(), today=daySeed(now);
  if(today!==chartDay){chartDay=today;refreshChartShelf();}
  scheduleChartRefresh(now);
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkChartDay();});
$('view').addEventListener('focusout',e=>{if(chartRefreshPending&&e.target.closest('.chart-shelf'))requestAnimationFrame(()=>{if(chartRefreshPending)refreshChartShelf();});});
scheduleChartRefresh();
function eventRows(events) {
  return `<ion-list>${events.map(event=>`<ion-item button detail="true" data-chart-event="${event.id}" lines="full"><ion-icon slot="start" name="trophy-outline" color="primary"></ion-icon><ion-label><h2>${esc(event.name)}</h2><p>${event.competitions.size.toLocaleString()} ${event.competitions.size===1?'competition':'competitions'} · ${tuneCount(event.paths.size)}</p></ion-label></ion-item>`).join('')}</ion-list>`;
}
function eventGroupButton(kind, key, label, count, expanded) {
  const id=`event-${kind}-${key}`;
  return `<ion-item lines="full"><button type="button" class="event-group-button" data-event-${kind}="${esc(key)}" aria-expanded="${expanded}" aria-controls="${id}"><ion-icon name="${expanded?'chevron-down':'chevron-forward'}" aria-hidden="true"></ion-icon><span class="event-group-copy"><span>${esc(label)}</span><span class="event-group-count">${esc(count)}</span></span></button></ion-item>`;
}
function paintEventResults(focus=null) {
  if(view!=='events')return;
  const q=norm(eventQuery.trim()), words=q.split(/\s+/).filter(Boolean), matches=charts.sortedEvents.filter(event=>{const text=norm([event.name,event.year].filter(v=>v!==null).join(' '));return words.every(word=>text.includes(word));});
  let used=0, more=false;
  const rows=events=>{const part=events.slice(0,Math.max(0,limit-used));used+=part.length;if(part.length<events.length)more=true;return eventRows(part);};
  if (!matches.length) {
    $('event-results').innerHTML=`<div class="empty"><p>${q?'No events match “'+esc(eventQuery)+'”.':'No competition results are available.'}</p></div>`;
  } else if (q) {
    $('event-results').innerHTML=`<p class="result-count">${matches.length.toLocaleString()} ${matches.length===1?'event':'events'}</p>${rows(matches)}`;
  } else {
    const decades=charts.decades.map(group=>{
      const key=String(group.decade), open=eventDecades.has(key), total=group.years.reduce((n,y)=>n+y.items.length,0);
      const count=`${total.toLocaleString()} ${total===1?'event':'events'} · ${group.years.length} ${group.years.length===1?'year':'years'}`;
      const years=open?group.years.map(y=>{const year=String(y.year),expanded=eventYears.has(year),label=`${y.items.length.toLocaleString()} ${y.items.length===1?'event':'events'}`;return `${eventGroupButton('year',year,year,label,expanded)}<div id="event-year-${year}" class="event-entries" ${expanded?'':'hidden'}>${expanded?rows(y.items):''}</div>`;}).join(''):'';
      return `${eventGroupButton('decade',key,`${key}s`,count,open)}<div id="event-decade-${key}" class="event-years" ${open?'':'hidden'}>${years}</div>`;
    }).join('');
    const unknown=charts.unknownEvents, open=eventDecades.has('unknown');
    const other=unknown.length?`${eventGroupButton('decade','unknown','Year unknown',`${unknown.length.toLocaleString()} ${unknown.length===1?'event':'events'}`,open)}<div id="event-decade-unknown" class="event-years" ${open?'':'hidden'}>${open?rows(unknown):''}</div>`:'';
    $('event-results').innerHTML=`<p class="result-count">${matches.length.toLocaleString()} ${matches.length===1?'event':'events'}</p><ion-list>${decades}${other}</ion-list>`;
  }
  needsMore=more;setMore();
  if(focus){
    const attr=focus.kind==='decade'?'eventDecade':'eventYear', target=[...$('event-results').querySelectorAll('.event-group-button')].find(el=>el.dataset[attr]===focus.key);
    const restore=()=>{if(view==='events'&&target?.isConnected&&document.activeElement===document.body){try{target.focus({preventScroll:true});}catch{target.focus();}}};
    const ready=target?.closest('ion-item')?.componentOnReady?.();if(ready?.then)ready.then(()=>requestAnimationFrame(restore)).catch(()=>{});else requestAnimationFrame(restore);
  }
}

function shelf(cards) { return `<div class="shelf">${cards.map((c,i)=>`<a class="shelf-card" href="#" data-shelf="${i}">${artBox('shelf-art',c.art,c.icon,c.label,c.avatar)}<span class="shelf-title">${esc(c.name)}</span><span class="shelf-sub">${esc(c.sub||tuneCount(c.count))}</span></a>`).join('')}</div>`; }
function homeCards() {
  const cards=[];
  const mostPlayed=Object.keys(plays).filter(path=>itemFor(path));
  if(mostPlayed.length)cards.push({name:'Your most played',count:Math.min(50,mostPlayed.length),art:'most-played-art',icon:'trending-up',kind:'mostPlayed'});
  if(favorites.length)cards.push({name:'Favorites',count:favorites.length,art:'favorites-thumb',icon:'star',kind:'favorites'});
  if(recent.length)cards.push({name:'Recently played',count:recent.length,art:'recent-art',icon:'time-outline',kind:'recent'});
  for(const id of recentPlaylists){const p=playlists.find(x=>x.id===id);if(p)cards.push({name:p.name,count:p.items.length,art:'playlist-art',icon:'musical-notes',kind:'playlist',id});}
  return cards.slice(0,10);
}
function playButtons(extra='') {return `<div class="playlist-head"><ion-button data-play-all ${list.length?'':'disabled'}><ion-icon slot="start" name="play"></ion-icon>Play</ion-button><ion-button fill="outline" data-shuffle-all ${list.length?'':'disabled'}><ion-icon slot="start" name="shuffle"></ion-icon>Shuffle</ion-button>${extra}</div>`;}
function setMore() { $('infinite').disabled=!needsMore; }
function render() {
  const syncPage=view==='settings'&&settingsPage==='Playlist cloud sync'; $('view').hidden=syncPage; $('sync-sheet').hidden=!syncPage;
  $('title').textContent=title(); $('title-toolbar').hidden=['home','search'].includes(view);
  $('back').hidden=history.length===0&&view!=='track'; $('new-playlist').hidden=view!=='playlists'||!!playlistId;
  $('playlist-more').hidden=view!=='playlists'||!playlistId;
  $('import-playlist').hidden=view!=='playlists'||!!playlistId;
  $('browse-play-all').hidden=view!=='browse'||folder===BROWSE_ROOT;
  $('search-toolbar').hidden=!['home','search'].includes(view); $('credits').hidden=view!=='browse';
  $('tab-bar').selectedTab=['home','search','shared','composer','generated','track','tag','tags','events','event','competition'].includes(view)?'home':view;
  if(!loaded)return;
  needsMore=false;
  if(view==='home') {
    const cards=homeCards(), authors=new Map();
    for(const [path,count] of Object.entries(plays)){const name=itemFor(path)?.author;if(name)authors.set(name,(authors.get(name)||0)+count);}
    const names=[...authors].sort((a,b)=>b[1]-a[1]).slice(0,10).map(([name])=>name);
    const chips=items=>`<div class="chips">${items.map(name=>`<ion-chip data-composer-chip="${esc(name)}">${esc(name)}</ion-chip>`).join('')}</div>`;
    $('view').innerHTML=`<section class="home">${installCard()}<h2 class="section-title">Composers</h2>${chips(suggestions)}${names.length?`<h2 class="section-title">Your favorite composers</h2>${chips(names)}`:''}${cards.length?`<h2 class="section-title">Jump back in</h2>${shelf(cards)}`:''}<h2 class="section-title">Mixes for you</h2>${shelf(mixes)}${chartShelf()}${tagChips()}</section>`;
    $('view')._shelves=[cards,mixes];
    // Both shelves use their own indices.
    $('view').querySelectorAll('.shelf:not(.chart-shelf)').forEach((el,i)=>el.dataset.shelfGroup=cards.length?String(i):'1');
    paintAvatars($('view'));
  } else if(view==='search'&&query.trim().startsWith('#')) {
    const q=norm(query.trim().slice(1)), found=[...byTag.values()].filter(t=>!q||norm(t.label).includes(q)||[...(t.aliases||[])].some(alias=>norm(alias).includes(q))).sort((a,b)=>b.items.length-a.items.length||a.label.localeCompare(b.label));
    const matched=q?[...new Map(found.flatMap(t=>t.items).map(t=>[t.path,t])).values()]:[];
    const rows=q?trackList(matched):''; if(!q)list=[];
    $('view').innerHTML=found.length?`<p class="result-count">Tags</p><div class="chips">${found.map(t=>tagChip(t,t.items.length)).join('')}</div>${q&&matched.length?`<p class="result-count">${tuneCount(matched.length)}</p>${rows}`:''}`:`<div class="empty"><p>No tag matches “${esc(query.slice(1))}”.</p></div>`;
  } else if(view==='search'&&/^sample:/i.test(query.trim())) {
    const text=query.trim().slice(7).trim();
    if(!text){list=[];$('view').innerHTML='<div class="empty"><p>Enter sample text after sample: to search.</p><p>First use downloads the sample text index and stores it on this device.</p></div>';}
    else {
      const state=sampleRequest('search',text);
      if(state.status!=='ready'){list=[];$('view').innerHTML=sampleStatus(state);}
      else {
        let matches=state.result.map(path=>byPath.get(path)).filter(Boolean);
        if(searchSort==='Name')matches.sort((a,b)=>a.title.localeCompare(b.title));
        else if(searchSort==='Folder')matches.sort((a,b)=>a.path.localeCompare(b.path));
        if(searchDescending)matches.reverse();
        const rows=trackList(matches,{empty:`No sample text matches “${text}”.`,composerShortcut:true});
        $('view').innerHTML=`<div class="list-bar"><p class="result-count">${tuneCount(matches.length)}</p><ion-button data-sort class="sort-button" fill="clear" size="small" aria-label="Sort by ${esc(searchSort)}">${esc(searchSort)}</ion-button><ion-button data-search-menu class="sort-button" fill="clear" size="small" aria-label="Search actions"><ion-icon slot="icon-only" name="ellipsis-vertical"></ion-icon></ion-button></div><p class="result-count">${esc(sampleCoverage(state.coverage,state))} ${esc(SAMPLE_NOTICE)}</p>${rows}`;
      }
    }
  } else if(view==='shared') {
    if(!trackItem){list=[];$('view').innerHTML='<div class="empty"><p>That song is not in the catalogue.</p></div>';}
    else {
      const type=selectedSample?'sample':'shared';
      const value=selectedSample?JSON.stringify([trackItem.path,selectedSample.number,selectedSample.length]):trackItem.path;
      const state=sampleRequest(type,value);
      if(state.status!=='ready'){list=[];$('view').innerHTML=sampleStatus(state);}
      else if(!state.result.found){
        list=[];
        const message=({song:'This song is not in the sample index.',legacy:'This song’s index entry does not yet identify individual samples.',sample:'This sample is not present in the indexed copy.',changed:'This sample’s size has changed since the index was built.'})[state.result.reason]||'This song is not in the sample index.';
        $('view').innerHTML=`<div class="empty"><p>${esc(message)}</p><p>${esc(sampleCoverage(state.coverage,state))}</p></div>`;
      } else {
        const matched=state.result.matches.map(m=>({item:byPath.get(m.path),count:m.count,sameSlots:m.sameSlots})).filter(m=>m.item);
        const rows=trackList(matched.map(m=>m.item),{sharedCounts:selectedSample?undefined:matched.map(m=>m.count),sameSlots:selectedSample?matched.map(m=>m.sameSlots):undefined,empty:selectedSample?'No other indexed occurrences of this sample.':'No other indexed songs share exact sample bytes.'});
        const description=selectedSample?`Sample ${String(selectedSample.number).padStart(2,'0')}${selectedSample.name.trim()?` · ${selectedSample.name.trim()}`:''} · byte-identical sample data`:'Songs with byte-identical samples';
        $('view').innerHTML=`<section class="composer-head"><h1 class="composer-name">${esc(trackItem.title)}</h1><p class="composer-meta">${esc(description)}</p></section><p class="result-count">${tuneCount(matched.length)} · ${esc(sampleCoverage(state.coverage,state))}</p>${rows}`;
      }
    }
  } else if(view==='search') {
    const words=norm(query.trim()).split(/\s+/).filter(Boolean);
    let matches=words.length?tracks.filter(t=>words.every(w=>t.search.includes(w))):[];
    if(searchSort==='Name')matches.sort((a,b)=>a.title.localeCompare(b.title));
    else if(searchSort==='Folder')matches.sort((a,b)=>a.path.localeCompare(b.path));
    else {const q=norm(query.trim());const ranks=new Map(matches.map(t=>{const name=norm(t.title),author=norm(t.author),byline=norm(demozooByline(t.demozoo)),compact=byline.replace(/\s*([/+^])\s*/g,'$1'),credits=(t.demozoo?.authors||[]).map(norm);return [t.path,name===q?0:author===q||byline===q||compact===q||credits.includes(q)?1:name.startsWith(q)?2:3];}));matches.sort((a,b)=>ranks.get(a.path)-ranks.get(b.path));}
    if(searchDescending)matches.reverse();
    const rows=trackList(matches,{empty:`No modules match “${query}”.`,composerShortcut:true});
    $('view').innerHTML=`<div class="list-bar"><p class="result-count">${tuneCount(matches.length)}</p><ion-button data-sort class="sort-button" fill="clear" size="small" aria-label="Sort by ${esc(searchSort)}">${esc(searchSort)}</ion-button><ion-button data-search-menu class="sort-button" fill="clear" size="small" aria-label="Search actions"><ion-icon slot="icon-only" name="ellipsis-vertical"></ion-icon></ion-button></div>${rows}`;
  } else if(view==='browse') {
    const root=folder===BROWSE_ROOT, showingGroups=root&&browseGroup===null;
    const real=root?{folders:browseGroup===null?[]:browseIndex.group(browseGroup),items:[]}:browseIndex.folder(folder);
    const entries=showingGroups?browseIndex.groups.map(g=>({name:g.label,group:g.key})):real.folders.map(name=>({name,folder:folder+'/'+name}));
    needsMore=entries.length>limit;
    const rows=trackList(real.items);
    const crumb=root?(showingGroups?'Composer folders grouped by first letter':`Browse / ${groupLabel(browseGroup)}`):folder;
    $('view').innerHTML=`<p class="breadcrumb">${esc(crumb)}</p><ion-list class="dir-list">${entries.slice(0,limit).map((entry,i)=>`<ion-item button detail="true" data-folder-index="${i}" lines="full"><ion-icon slot="start" name="folder-outline" color="primary"></ion-icon><ion-label>${esc(entry.name)}</ion-label></ion-item>`).join('')}</ion-list>${real.items.length>1?`<div class="list-bar"><p class="result-count">${tuneCount(real.items.length)}</p></div>`:''}${rows}`;
    $('view')._folders=entries;
  } else if(view==='playlists') {
    if(playlistId) {
      const paths=playlistId==='favorites'?favorites:(playlists.find(p=>p.id===playlistId)?.items||[]);
      const items=paths.map(itemFor).filter(Boolean), rows=trackList(items,{empty:'Empty. Add modules with ⋯ on any song.',reorder:true});
      $('view').innerHTML=playButtons()+rows;
      const reorder=$('playlist-reorder');if(reorder){reorder.disabled=false;reorder.addEventListener('ionItemReorder',e=>{const paths=playlistId==='favorites'?favorites:playlists.find(p=>p.id===playlistId).items;paths.splice(e.detail.to,0,paths.splice(e.detail.from,1)[0]);save(playlistId==='favorites'?'favorites':'playlists',playlistId==='favorites'?favorites:playlists);e.detail.complete(false);render();});}
    } else {
      const rows=[];
      if(favorites.length)rows.push(`<ion-item button detail="true" data-favorites lines="full"><div slot="start" class="thumb favorites-thumb"><ion-icon name="star"></ion-icon></div><ion-label><h2>Favorites</h2><p>${tuneCount(favorites.length)}</p></ion-label></ion-item>`);
      playlists.forEach((p,i)=>{const style=playlistArtStyle({items:p.items.map(path=>({path}))},path=>itemFor(path)?.author);rows.push(`<ion-item button detail="true" data-playlist="${i}" lines="full"><div slot="start" class="thumb playlist-art" ${style?`style="${style}"`:''}>${style?'':'<ion-icon name="musical-notes"></ion-icon>'}</div><ion-label><h2>${esc(p.name)}</h2><p>${tuneCount(p.items.length)}</p></ion-label></ion-item>`);});
      $('view').innerHTML=rows.length?`<ion-list>${rows.join('')}</ion-list>`:`<div class="empty"><ion-icon name="list" class="empty-icon"></ion-icon><p>No playlists yet. Star a module to start your Favorites, add modules with <strong>⋯</strong>, or import an <code>.m3u8</code>.</p><ion-button data-create>New playlist</ion-button></div>`;
    }
  } else if(view==='tags') {
    const groups=new Map(tags.vocab.groups.map(group=>[group.name,[]]));for(const tag of byTag.values()){if(!groups.has(tag.group))groups.set(tag.group,[]);groups.get(tag.group).push(tag);}
    $('view').innerHTML=[...groups].filter(([,items])=>items.length).map(([group,items])=>`<h2 class="sound-section">${esc(group)}</h2><div class="chips tag-chips">${items.sort((a,b)=>a.label.localeCompare(b.label)).map(t=>tagChip(t,t.items.length)).join('')}</div>`).join('')||'<div class="empty"><p>No tags available.</p></div>';
  } else if(view==='curation') {
    if(editCurator)curationUI.edits(editCurator,edits=>{const items=edits.map(e=>byPath.get(e.path)).filter(Boolean);$('view').innerHTML=`<p class="result-count">${editCurator===tags.cid?'Your':'Their'} latest edits</p>${trackList(items,{empty:'No edits yet.'})}`;setMore();});
    else curationUI.render();
  } else if(view==='events') {
    $('view').innerHTML=`<ion-searchbar id="event-search" aria-label="Search events" placeholder="Search events" value="${esc(eventQuery)}"></ion-searchbar><div id="event-results"></div>`;
    $('event-search').addEventListener('ionInput',e=>{eventQuery=e.detail.value||'';limit=100;paintEventResults();});paintEventResults();
  } else if(view==='event') {
    const event=charts.events.get(selectedEvent), competitions=event?[...event.competitions.values()].sort((a,b)=>a.name.localeCompare(b.name)):[];
    needsMore=competitions.length>limit;
    $('view').innerHTML=event?`<section class="composer-head"><div class="tag-avatar"><ion-icon name="trophy-outline"></ion-icon></div><h1 class="composer-name">${esc(event.name)}</h1><p class="composer-meta">${competitions.length.toLocaleString()} ${competitions.length===1?'competition':'competitions'} · ${tuneCount(event.paths.size)}</p></section><ion-list>${competitions.slice(0,limit).map(c=>`<ion-item button detail="true" data-chart-competition="${c.id}" lines="full"><ion-icon slot="start" name="list-outline" color="primary"></ion-icon><ion-label><h2>${esc(c.name)}</h2><p>${tuneCount(c.entries.length)}</p></ion-label></ion-item>`).join('')}</ion-list>`:'<div class="empty"><p>That event is no longer available.</p></div>';
  } else if(view==='competition') {
    const chart=charts.competitions.get(selectedCompetition), entries=chart?.entries||[], items=entries.map(e=>e.item), rows=trackList(items,{rankings:entries.map(e=>e.ranking),empty:'No modules are available in this competition.'});
    $('view').innerHTML=chart?`<section class="composer-head"><div class="tag-avatar"><ion-icon name="trophy-outline"></ion-icon></div><h1 class="composer-name">${esc(chart.name)}</h1><p class="composer-meta">${esc(chart.event)} · ${tuneCount(items.length)}</p>${playButtons(`<ion-button fill="clear" data-chart-event="${chart.eventId}"><ion-icon slot="start" name="calendar-outline"></ion-icon>Event</ion-button>`)}</section><p class="result-count">Only modules in this catalogue are shown; placings are not renumbered.</p>${rows}`:'<div class="empty"><p>That competition is no longer available.</p></div>';
  } else if(view==='tag') {
    const tag=byTag.get(selectedTag), items=tag?.items||[], rows=trackList(items,{empty:'No modules have this tag.'});
    $('view').innerHTML=tag?`<section class="composer-head"><div class="tag-avatar"><ion-icon name="pricetag"></ion-icon></div><h1 class="composer-name">${esc(tag.label)}</h1><p class="composer-meta">${esc(tag.group)} · ${tuneCount(items.length)}</p>${playButtons()}</section>${tag.description?`<p class="result-count">${esc(tag.description)}</p>`:''}${rows}`:'<div class="empty"><p>That tag is no longer available.</p></div>';
  } else if(view==='composer') {
    const items=byComposer.get(composer)||[], rows=trackList(items);
    $('view').innerHTML=`<section class="composer-head"><div class="composer-avatar" data-composer="${esc(composer)}" data-animate><ion-icon name="person"></ion-icon></div><h1 class="composer-name">${esc(composer)}</h1><p class="composer-meta">${tuneCount(items.length)}</p>${playButtons('<ion-button fill="clear" data-composer-folder><ion-icon slot="start" name="folder-outline"></ion-icon>Folder</ion-button>')}</section><ion-list-header><ion-label>Modules</ion-label></ion-list-header>${rows}`;
    paintAvatars($('view'));
    showComposerName(composer,$('view').querySelector('.composer-head .composer-meta'),items.length);
  } else if(view==='generated') {
    const mix=mixes.find(m=>m.name===generated), items=generated==='Recently played'?recent.map(itemFor).filter(Boolean):generated==='Your most played'?Object.entries(plays).sort((a,b)=>b[1]-a[1]).slice(0,50).map(([path])=>itemFor(path)).filter(Boolean):(mix?.items||[]), rows=trackList(items);
    $('view').innerHTML=playButtons('<ion-button fill="clear" data-save-list>Save as Playlist</ion-button>')+`<p class="result-count">${esc(generated==='Recently played'?'The modules you played last on this device':generated==='Your most played'?'Your 50 most played modules on this device':mix?.sub||'')}</p>`+rows;
  } else if(view==='track') {
    if(!trackItem) $('view').innerHTML='<div class="empty"><p>This module is not in the Modland index.</p></div>';
    else {loadTrackInfo(trackItem);$('view').innerHTML=`<section class="composer-head">${thumb(trackItem,'thumb tune-cover')}<h1 class="composer-name">${esc(trackItem.title)}</h1><p class="composer-meta"><a href="#" data-track-author aria-label="${esc(displayCredit(trackItem)+', open Modland composer folder '+trackItem.author)}">${esc(displayCredit(trackItem))}</a>${releaseDate(trackItem)?` · ${esc(releaseDate(trackItem))}`:''}</p><div class="playlist-head composer-actions"><ion-button data-track-play><ion-icon slot="start" name="play"></ion-icon>Play</ion-button><ion-button data-track-folder fill="clear"><ion-icon slot="start" name="folder-outline"></ion-icon>Folder</ion-button><ion-button data-track-share fill="clear"><ion-icon slot="start" name="share-outline"></ion-icon>Share</ion-button></div><div class="np-tags">${trackTags(trackItem).map(t=>tagChip(t)).join('')}</div></section>${moduleInfoView(trackItem)}`;}
  } else if(view==='settings') {
    if(settingsPage==='Sound') {
      $('view').innerHTML=`<div class="settings-container sound-content"><h3 class="sound-section">Amiga model</h3><ion-list inset><ion-item lines="none"><ion-segment id="sound-model" data-setting="engine" value="${sound.model}" aria-label="Amiga sound model"><ion-segment-button value="A500"><ion-label>A500</ion-label></ion-segment-button><ion-segment-button value="A1200"><ion-label>A1200</ion-label></ion-segment-button></ion-segment></ion-item></ion-list><p class="sound-note">A500 adds the fixed output filter. Both models follow the module’s LED filter commands.</p><h3 class="sound-section">Post-stereo mix</h3><ion-list inset><ion-item lines="none"><ion-range id="sound-mix" min="0" max="100" step="1" value="${sound.mix}" aria-label="Post-stereo mix"><div slot="label">Mix <span class="range-value" id="sound-mix-value">${sound.mix}%</span></div></ion-range></ion-item></ion-list><p class="sound-note">0% is original stereo; 100% mixes both channels to mono.</p><ion-list inset><ion-item button detail="false" id="sound-reset" lines="none" ${sound.model===DEFAULT_MODEL&&sound.mix===DEFAULT_MIX?'disabled':''}><ion-label color="primary">Reset to Default</ion-label></ion-item></ion-list></div>`;
      const updateReset=()=>{$('sound-reset').disabled=sound.model===DEFAULT_MODEL&&sound.mix===DEFAULT_MIX;};
      $('sound-model').addEventListener('ionChange',e=>{sound.setModel(e.detail.value);updateReset();});
      $('sound-mix').addEventListener('ionInput',e=>{const mix=Number(e.detail.value);player.setStereoMix(mix);$('sound-mix-value').textContent=`${mix}%`;});
      $('sound-mix').addEventListener('ionChange',e=>{sound.setMix(Number(e.detail.value));updateReset();});
      $('sound-reset').addEventListener('click',()=>{sound.reset();$('sound-model').value=sound.model;$('sound-mix').value=sound.mix;$('sound-mix-value').textContent=`${sound.mix}%`;updateReset();});
    } else if(settingsPage==='Appearance') {
      $('view').innerHTML=`<div class="settings-container sound-content"><h3 class="sound-section">Accent color</h3><ion-list inset><ion-item><ion-range id="accent-hue" class="appearance-hue" min="0" max="360" step="1" value="${appearance.hue===DEFAULT_HUE?DEFAULT_SLIDER_HUE:appearance.hue}" aria-label="Accent hue"><div slot="label">Hue <span class="range-value" id="accent-value">${appearance.hue===DEFAULT_HUE?'Default':`${appearance.hue}°`}</span></div></ion-range></ion-item><ion-item button detail="false" id="accent-reset" lines="none" ${appearance.hue===DEFAULT_HUE?'disabled':''}><ion-label color="primary">Reset to Default</ion-label></ion-item></ion-list></div>`;
      $('accent-hue').addEventListener('ionInput',e=>applyAppearance(Number(e.detail.value)));$('accent-hue').addEventListener('ionChange',e=>appearance.setHue(Number(e.detail.value)));$('accent-reset').addEventListener('click',()=>appearance.setHue(DEFAULT_HUE));
    } else if(settingsPage==='Playlist cloud sync') { syncSheet.render();
    } else if(settingsPage==='Help') {
      $('view').innerHTML=`<div class="settings-container sound-content"><ion-list inset class="settings-menu">${HELP.map((h,i)=>`<ion-item button detail="true" data-settings="Help/${h.id}" lines="${i===HELP.length-1?'none':'full'}"><ion-icon slot="start" name="${h.icon}"></ion-icon><ion-label>${h.title}</ion-label></ion-item>`).join('')}</ion-list></div>`;
    } else if(settingsPage.startsWith('Help/')) {
      const section=HELP.find(h=>h.id===settingsPage.slice(5)); $('view').innerHTML=`<div class="settings-container sound-content"><article class="help-content">${section?.html||''}</article></div>`; $('title').textContent=section?.title||'Help';
    } else if(settingsPage==='About') $('view').innerHTML=`<div class="settings-container sound-content"><article class="help-content">${ABOUT.html}</article></div>`;
    else if(settingsPage==='Privacy') {
      $('view').innerHTML='<div class="settings-container sound-content"><article class="help-content"><div class="empty"><ion-spinner></ion-spinner></div></article></div>';
      const article=$('view').querySelector('article'); fetch('privacy.html').then(r=>{if(!r.ok)throw Error();return r.text();}).then(html=>{const main=new DOMParser().parseFromString(html,'text/html').querySelector('main');main.querySelector('h1')?.remove();main.querySelector('a[href="./"]')?.parentElement.remove();if(article.isConnected)article.innerHTML=main.innerHTML;}).catch(()=>{if(article.isConnected)article.textContent='Could not load Privacy. Please try again.';});
    } else $('view').innerHTML=`<div class="settings-container sound-content">${install.available?`<ion-list inset class="settings-menu"><ion-item button detail="false" id="install-open" lines="none"><ion-icon slot="start" name="download-outline" color="primary"></ion-icon><ion-label color="primary">Install App</ion-label></ion-item></ion-list>`:''}<ion-list inset class="settings-menu">
      <ion-item button detail="true" data-settings="Playlist cloud sync" lines="full" ${sync.configured?'':'class="unconfigured"'}><ion-icon slot="start" name="${!sync.enabled?'cloud-outline':sync.status==='error'?'cloud-offline-outline':'cloud-done-outline'}"></ion-icon><ion-label>Playlist cloud sync${sync.configured?'':'<p>Not configured</p>'}</ion-label></ion-item>
      <ion-item button detail="true" data-settings="Sound" lines="full"><ion-icon slot="start" name="volume-high-outline"></ion-icon><ion-label>Sound</ion-label></ion-item>
      <ion-item button detail="true" data-settings="Appearance" lines="none"><ion-icon slot="start" name="color-palette-outline"></ion-icon><ion-label>Appearance</ion-label></ion-item></ion-list>
      <ion-list inset class="settings-menu"><ion-item button detail="true" data-settings="Help" lines="full"><ion-icon slot="start" name="help-circle-outline"></ion-icon><ion-label>Help</ion-label></ion-item>
      <ion-item button detail="true" data-settings="Privacy" lines="full"><ion-icon slot="start" name="shield-checkmark-outline"></ion-icon><ion-label>Privacy</ion-label></ion-item>
      <ion-item button detail="true" data-settings="About" lines="none"><ion-icon slot="start" name="information-circle-outline"></ion-icon><ion-label>About</ion-label></ion-item></ion-list></div>`;
  }
  setMore();
}
function createPlaylist(after) { showInput('New playlist','Name',name=>{const p={id:crypto.randomUUID(),name,items:[]};playlists.push(p);if(after)after(p);save('playlists',playlists);render();}); }
function addToPlaylist(item) {
  if(!item)return;
  showAction('Add to playlist',[...playlists.map(p=>({text:p.name,handler:()=>{if(!p.items.includes(item.path))p.items.push(item.path);save('playlists',playlists);notify(`Added to ${p.name}`);render();}})),{text:'New playlist…',handler:()=>createPlaylist(p=>{p.items.push(item.path);save('playlists',playlists);notify(`Added to ${p.name}`);})}]);
}
function share(item) {
  if(!item)return;
  const url=location.href.split('#')[0]+'#/track/'+item.path.split('/').map(encodeURIComponent).join('/');
  if(navigator.share)navigator.share({title:item.title+' – ShallowMOD',url}).catch(()=>{});
  else navigator.clipboard.writeText(url).then(()=>notify('Track link copied')).catch(()=>showInput('Track link','',()=>{},url));
}
function itemMenu(item) {
  const opts=[{text:fav(item.path)?'Remove from Favorites':'Add to Favorites',handler:()=>toggleFavorite(item)},{text:'Play next',handler:()=>{player.queue.splice(player.index+1,0,item);player.emit('queue');notify('Added to play next');}},{text:'Add to queue',handler:()=>{player.queue.push(item);player.emit('queue');notify('Added to queue');}},{text:'Add to playlist',handler:()=>addToPlaylist(item)},{text:'Song info',icon:'information-circle-outline',handler:()=>showTrackInfo(item)},{text:'Find songs with shared samples',handler:()=>navigate('shared',{trackItem:item,selectedSample:null})},{text:'Share track',handler:()=>share(item)},{text:'Open folder',handler:()=>navigate('browse',{folder:item.dir})}];
  if(tags.canTag)opts.push({text:'Edit Tags',icon:'pricetags-outline',handler:()=>tagSheet.open(item)});
  if(view==='playlists'&&playlistId&&playlistId!=='favorites')opts.push({text:'Remove from playlist',role:'destructive',handler:()=>{const p=playlists.find(p=>p.id===playlistId);p.items=p.items.filter(path=>path!==item.path);save('playlists',playlists);render();}});
  showAction(item.title,opts);
}
function playlistMenu() {
  const p=playlistId==='favorites'?{name:'Favorites',items:favorites}:playlists.find(x=>x.id===playlistId);if(!p)return;
  const buttons=[{text:'Save as file',icon:'download-outline',handler:()=>{const items=p.items.map(itemFor).filter(Boolean),blob=new Blob([formatPlaylist(items)],{type:'audio/x-mpegurl'});const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`ShallowMOD - ${p.name.replace(/[\\/:*?"<>|]/g,'_')}.m3u8`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}}];
  if(playlistId!=='favorites')buttons.push({text:'Rename',handler:()=>showInput('Rename playlist','Name',name=>{p.name=name;save('playlists',playlists);render();},p.name)},{text:'Delete playlist',role:'destructive',handler:()=>confirmAction('Delete playlist?',p.name,()=>{playlists=playlists.filter(x=>x!==p);save('playlists',playlists);playlistId=null;render();})});
  showAction(p.name,buttons);
}
function markPlaylistPlayed() {if(view==='playlists'&&playlistId&&playlistId!=='favorites'){recentPlaylists=[playlistId,...recentPlaylists.filter(x=>x!==playlistId)].slice(0,10);save('recentPlaylists',recentPlaylists);}}
function playList(shuffled=false) {if(!list.length)return;markPlaylistPlayed();player.setQueue(shuffled?shuffle(list):list,0);}
$('view').addEventListener('click',e=>{
  if(e.target.closest('[data-install-hide]')){e.stopPropagation();installHiddenForSession=true;try{localStorage.setItem(INSTALL_HIDDEN_KEY,String(Date.now()));}catch{}e.target.closest('.install-card').remove();return;}
  if(e.target.closest('[data-install],#install-open')){install.install();return;}
  const link=e.target.closest('a[href="#/settings/sync"]'); if(link){e.preventDefault();navigate('settings',{settingsPage:'Playlist cloud sync'});return;}
  const group=e.target.closest('[data-event-decade],[data-event-year]');if(group){const kind=group.hasAttribute('data-event-decade')?'decade':'year',key=kind==='decade'?group.dataset.eventDecade:group.dataset.eventYear,set=kind==='decade'?eventDecades:eventYears;if(set.has(key))set.delete(key);else set.add(key);limit=100;paintEventResults({kind,key});return;}
  const chartEvent=e.target.closest('[data-chart-event]');if(chartEvent){e.preventDefault();e.stopPropagation();navigate('event',{selectedEvent:Number(chartEvent.dataset.chartEvent)});return;}
  const chartCompetition=e.target.closest('[data-chart-competition]');if(chartCompetition){e.preventDefault();e.stopPropagation();navigate('competition',{selectedCompetition:Number(chartCompetition.dataset.chartCompetition)});return;}
  if(e.target.closest('[data-all-events]')){navigate('events',{eventQuery:'',eventDecades:[],eventYears:[]});return;}
  const tag=e.target.closest('[data-open-tag]');if(tag){e.preventDefault();e.stopPropagation();navigate('tag',{selectedTag:tag.dataset.openTag});return;}
  if(e.target.closest('[data-all-tags]')){navigate('tags');return;}
  const composerLink=e.target.closest('[data-search-composer]');
  if(composerLink){e.preventDefault();e.stopPropagation();const item=list[+composerLink.dataset.searchComposer];if(item)navigate('browse',{folder:'Protracker/'+item.author});return;}
  const el=e.target.closest('[data-sample-retry],[data-sample-find],[data-slot-retry],[data-info-retry],[data-menu],[data-track],[data-track-play],[data-track-folder],[data-track-share],[data-track-author],[data-folder-index],[data-favorites],[data-playlist],[data-create],[data-play-all],[data-shuffle-all],[data-save-list],[data-shelf],[data-composer-chip],[data-composer-folder],[data-sort],[data-search-menu],[data-settings]');if(!el)return;
  if(el.hasAttribute('data-sample-retry')){sampleState=null;render();}
  else if(el.hasAttribute('data-slot-retry')){slotState=null;if(trackItem)sampleSlots(trackItem.path);paintSampleSlots();}
  else if(el.hasAttribute('data-sample-find')){const sample=trackInfo?.path===trackItem?.path&&trackInfo.data?.header?.samples.find(s=>s.number===Number(el.dataset.sampleFind));if(sample?.length)navigate('shared',{selectedSample:{number:sample.number,name:sample.name,length:sample.length}});}
  else if(el.hasAttribute('data-info-retry')){loadTrackInfo(trackItem,true);render();}
  else if(el.hasAttribute('data-menu')){e.stopPropagation();itemMenu(list[+el.dataset.menu]);}
  else if(el.hasAttribute('data-track')){markPlaylistPlayed();player.setQueue(list,+el.dataset.track);}
  else if(el.hasAttribute('data-track-play'))player.setQueue([trackItem],0);
  else if(el.hasAttribute('data-track-folder'))navigate('browse',{folder:trackItem.dir});
  else if(el.hasAttribute('data-track-share'))share(trackItem);
  else if(el.hasAttribute('data-track-author')){e.preventDefault();navigate('composer',{composer:trackItem.author});}
  else if(el.hasAttribute('data-folder-index')){const entry=$('view')._folders[+el.dataset.folderIndex];if(entry.group)navigate('browse',{browseGroup:entry.group});else navigate('browse',{folder:entry.folder});}
  else if(el.hasAttribute('data-favorites'))navigate('playlists',{playlistId:'favorites'});
  else if(el.hasAttribute('data-playlist'))navigate('playlists',{playlistId:playlists[+el.dataset.playlist].id});
  else if(el.hasAttribute('data-create'))createPlaylist();
  else if(el.hasAttribute('data-play-all'))playList();
  else if(el.hasAttribute('data-shuffle-all'))playList(true);
  else if(el.hasAttribute('data-save-list')){const paths=list.map(t=>t.path);createPlaylist(p=>{p.items=paths;save('playlists',playlists);notify(`Saved to ${p.name}`);});}
  else if(el.hasAttribute('data-composer-chip'))navigate('composer',{composer:el.dataset.composerChip});
  else if(el.hasAttribute('data-composer-folder'))navigate('browse',{folder:'Protracker/'+composer});
  else if(el.hasAttribute('data-shelf')){e.preventDefault();const group=+el.closest('.shelf').dataset.shelfGroup,card=$('view')._shelves[group][+el.dataset.shelf];if(card.kind==='favorites')navigate('playlists',{playlistId:'favorites'});else if(card.kind==='playlist')navigate('playlists',{playlistId:card.id});else navigate('generated',{generated:card.name});}
  else if(el.hasAttribute('data-sort'))showAction('Sort by',['Relevance','Name','Folder'].map(name=>({text:name===searchSort?`${name}${searchDescending?' (Z–A)':' (A–Z)'}`:name,icon:name===searchSort?'checkmark':undefined,handler:()=>{searchDescending=name===searchSort?!searchDescending:false;searchSort=name;render();}})));
  else if(el.hasAttribute('data-search-menu'))showAction('Search results',[{text:'Save as Playlist',handler:()=>{const paths=list.map(t=>t.path);createPlaylist(p=>{p.items=paths;save('playlists',playlists);notify(`Saved to ${p.name}`);});}}]);
  else if(el.hasAttribute('data-settings'))navigate('settings',{settingsPage:el.dataset.settings});
});
async function exportUserData() {
  const blob=new Blob([JSON.stringify(toBundle(sync.snapshot(),searchHistory.items))],{type:'application/json'});
  const url=URL.createObjectURL(blob), a=document.createElement('a');a.href=url;a.download=dataFileName();a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
$('user-data-input').addEventListener('change',async e=>{
  const file=e.target.files[0];e.target.value='';if(!file)return;
  try {
    if(file.size>10*1024*1024)throw new Error('User data file is too large.');
    const imported=parseBundle(await file.text());
    if(!await confirmDialog('Import data?','Merges playlists, favorites and play history with the ones here. Appearance may change to match the file.','Import',{destructive:false}))return;
    const local=sync.snapshot(); imported.data.searches=imported.searches; sync.applyData(mergeImport(local,imported.data),local); notify('User data imported');
  } catch(err){notify(err.message||'Could not import user data.');}
});
$('import-playlist').addEventListener('click',()=>$('import-input').click());
$('import-input').addEventListener('change',async e=>{const file=e.target.files[0];e.target.value='';if(!file)return;try{if(file.size>5*1024*1024)throw new Error('Playlist is too large.');const result=parsePlaylist(await file.text(),path=>byPath.has(path));if(!result.paths.length){notify('No matching Modland modules found.');return;}showInput('Import playlist','Name',name=>{playlists.push({id:crypto.randomUUID(),name,items:result.paths});save('playlists',playlists);render();notify(`Imported ${tuneCount(result.paths.length)}${result.skipped?` · ${result.skipped} skipped`:''}`);},file.name.replace(/\.m3u8?$/i,''));}catch(err){notify(err.message||'Could not import playlist.');}});
$('browse-play-all').addEventListener('click',()=>{if(view==='browse'&&list.length)player.setQueue(list,0);});
$('back').addEventListener('click',back);$('new-playlist').addEventListener('click',()=>createPlaylist());$('playlist-more').addEventListener('click',playlistMenu);
$('infinite').addEventListener('ionInfinite',e=>{limit+=100;render();e.target.complete();});
$('tab-bar').addEventListener('click',e=>{const tab=e.target.closest('ion-tab-button')?.getAttribute('tab');if(!['home','browse','playlists','settings','curation'].includes(tab))return;editCurator=null;history=[];folder=BROWSE_ROOT;browseGroup=null;playlistId=null;settingsPage='';query='';$('searchbar').value='';setView(tab,false);});
$('searchbar').addEventListener('keydown',e=>{if(e.key==='Enter'&&query.trim())searchHistory.add(query);});
$('searchbar').addEventListener('ionInput',e=>{query=e.detail.value||'';if(query.trim()){if(view!=='search')setView('search');else{limit=100;render();}}else if(view==='search')setView('home',false);});
function fmt(s) { s=Math.max(0,Math.floor(s||0)); return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`; }
function icon(id,name) { $(id).querySelector('ion-icon').setAttribute('name',name); }
function drawWave() {
  const canvas=$('np-wave'), rect=canvas.getBoundingClientRect(); if(!rect.width||!rect.height)return;
  const ratio=devicePixelRatio||1, w=Math.round(rect.width*ratio), h=Math.round(rect.height*ratio);
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
  const ctx=canvas.getContext('2d'), style=getComputedStyle(canvas); ctx.clearRect(0,0,w,h);
  const colors={played:style.getPropertyValue('--wave-played').trim()||'#f3f4f6',rendered:style.getPropertyValue('--wave-rendered').trim()||'#989aa2',pending:style.getPropertyValue('--wave-pending').trim()||'rgba(255,255,255,.1)'};
  const barW=Math.max(2,Math.round(3*ratio)), gap=Math.max(1,Math.round(ratio)), count=Math.floor(w/(barW+gap)), total=Math.max(1,Math.ceil(player.duration*10));
  for(let i=0;i<count;i++) {
    const a=Math.floor(i*total/count), b=Math.max(a+1,Math.ceil((i+1)*total/count));let energy=0,known=0;
    for(let j=a;j<b;j++)if(player.peaks.has(j)){const level=player.peaks.get(j);energy+=level*level;known++;}
    ctx.fillStyle=i/count<player.position/(player.duration||1)?colors.played:known?colors.rendered:colors.pending;
    // Average bucket energy when a bar spans several slices, retaining the
    // overall dynamics of long tracks instead of emphasizing their loudest hit.
    const height=known?Math.max(2*ratio,Math.min(1,Math.sqrt(energy/known)*2.5)*h):2*ratio;
    ctx.fillRect(i*(barW+gap),(h-height)/2,barW,height);
  }
  canvas.setAttribute('aria-valuemax',String(Math.round(player.duration||0)));canvas.setAttribute('aria-valuenow',String(Math.round(player.position||0)));canvas.setAttribute('aria-valuetext',`${fmt(player.position)} of ${fmt(player.duration)}`);
}
new ResizeObserver(drawWave).observe($('np-wave'));
function refreshPlayer() {
  const item=player.current, state=player.state;
  $('mini').hidden=!item; document.body.classList.toggle('has-track',!!item);
  $('np').classList.toggle('is-paused',state!=='playing');
  $('np-title').textContent=item?.title||'Nothing playing'; $('np-author').textContent=item?displayCredit(item):'Pick a module';
  $('np-author').setAttribute('aria-label',item?`${displayCredit(item)}, open Modland composer folder ${item.author}`:'Open composer folder');
  $('np-fav').hidden=$('np-share').hidden=$('np-details').hidden=!item;
  $('np-tags').innerHTML=trackTags(item).map(t=>tagChip(t)).join('')+(item&&tags.canTag?'<ion-chip data-edit-tags role="button" tabindex="0" class="tag-chip"><ion-icon name="add"></ion-icon>Tag</ion-chip>':'');
  $('np-art').style.backgroundImage=item?artworkImage(item):''; $('np-art').querySelector('ion-icon').hidden=!!item;
  $('mini-art').style.backgroundImage=item?artworkImage(item):'';
  $('mini-title').textContent=item?.title||''; $('mini-author').textContent=item?displayCredit(item):'';
  for(const id of ['np-play','mini-play']) {icon(id,state==='playing'?'pause':'play');$(id).setAttribute('aria-label',state==='playing'?'Pause':'Play');}
  icon('np-fav',item&&fav(item.path)?'star':'star-outline'); $('np-fav').setAttribute('aria-label',item&&fav(item.path)?'Remove from Favorites':'Add to Favorites');
  $('np-shuffle').setAttribute('aria-pressed',String(player.shuffle)); $('np-repeat').dataset.mode=player.repeat; $('np-repeat').setAttribute('aria-label',REPEAT_LABELS[player.repeat]); $('np-repeat').title=REPEAT_LABELS[player.repeat];
  $('np-state').textContent=player.message||''; $('np-state').classList.toggle('error',state==='error'); $('np-retry').hidden=state!=='error';
  const order=player.queue.map((_,i)=>i).slice(player.index+1); if(player.repeat==='all')order.push(...player.queue.map((_,i)=>i).slice(0,player.index+1));
  const upcoming=order.slice(0,50);
  $('np-queue').innerHTML=upcoming.length?`<ion-list-header><ion-label>Up next</ion-label></ion-list-header>${upcoming.map(i=>`<ion-item button detail="false" lines="none" data-queue="${i}"><div slot="start">${thumb(player.queue[i],'thumb thumb-sm')}</div><ion-label><h3>${esc(player.queue[i].title)}</h3><p>${esc(trackSubtitle(player.queue[i]))}</p></ion-label></ion-item>`).join('')}`:'';
  drawWave();
}
function countListening() {
  if(lastAudioTime!==null&&player.context) {const now=player.context.currentTime;heard+=Math.max(0,now-lastAudioTime);lastAudioTime=now;}
  if(!counted&&listeningPath&&listeningDuration>0&&heard>=Math.min(30,listeningDuration/2)) {
    counted=true;plays[listeningPath]=(plays[listeningPath]||0)+1;recent=[listeningPath,...recent.filter(p=>p!==listeningPath)].slice(0,30);
    save('plays',plays);save('recent',recent);if(view==='home')render();
  }
}
player.addEventListener('track',e=>{if(tags.canTag)tags.refresh(e.detail.item).catch(err=>console.error('tags:',err));countListening();heard=0;counted=false;lastAudioTime=null;listeningPath=e.detail.item.path;listeningDuration=0;refreshPlayer();render();});
player.addEventListener('state',()=>{countListening();if(player.duration>0)listeningDuration=player.duration;lastAudioTime=player.state==='playing'?player.audio.currentTime:null;refreshPlayer();});
player.addEventListener('info',e=>{if(view==='track' && trackItem?.path===e.detail.path){cancelTrackInfo();trackInfo={path:e.detail.path,status:'ready',data:e.detail};render();}});
player.addEventListener('queue',refreshPlayer);player.addEventListener('peaks',drawWave);
player.addEventListener('time',()=>{countListening();$('np-pos').textContent=fmt(player.position);$('np-dur').textContent=fmt(player.duration);$('mini-bar').style.width=`${player.duration?100*player.position/player.duration:0}%`;drawWave();});
$('np-queue').addEventListener('click',e=>{const row=e.target.closest('[data-queue]');if(row){player.index=+row.dataset.queue;player.load(true);}});
for(const id of ['np-play','mini-play']) $(id).addEventListener('click',e=>{e.stopPropagation();player.toggle();});
for(const id of ['np-next','mini-next']) $(id).addEventListener('click',e=>{e.stopPropagation();player.next();});
$('np-prev').addEventListener('click',()=>player.previous()); $('np-shuffle').addEventListener('click',()=>player.setShuffle()); $('np-repeat').addEventListener('click',()=>player.setRepeat());
swipeable($('np-art'),{follow:true,onTap:()=>player.toggle(),onLeft:()=>player.next(),onRight:()=>player.previous()}); $('np-art').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();player.toggle();}});
$('np-fav').addEventListener('click',()=>toggleFavorite(player.current)); $('np-add').addEventListener('click',()=>addToPlaylist(player.current)); $('np-share').addEventListener('click',()=>share(player.current)); $('np-retry').addEventListener('click',()=>player.load(true));
function showFolder(item) { if(!item)return; $('np-modal').dismiss?.(); navigate('browse',{folder:item.dir}); }
$('np-tags').addEventListener('click',async e=>{if(e.target.closest('[data-edit-tags]')){e.stopPropagation();tagSheet.open(player.current);return;}const tag=e.target.closest('[data-open-tag]');if(tag){e.stopPropagation();await $('np-modal').dismiss?.();navigate('tag',{selectedTag:tag.dataset.openTag});}});
$('np-folder').addEventListener('click',()=>showFolder(player.current));
$('np-details').addEventListener('click',async()=>{const item=player.current;if(!item)return;await $('np-modal').dismiss?.();showTrackInfo(item);});
function openComposer() { if(player.current) { $('np-modal').dismiss?.(); navigate('composer',{composer:player.current.author}); } }
$('np-author').addEventListener('click',openComposer); $('np-author').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openComposer();}});
swipeable($('mini'),{onTap:()=>{if(!desktop.matches&&player.current)$('np-modal').present();},onUp:()=>{if(!desktop.matches&&player.current)$('np-modal').present();},onDown:()=>player.toggle(),onLeft:()=>player.next(),onRight:()=>player.previous()});
const wave=$('np-wave'); function waveSeek(e) {const rect=wave.getBoundingClientRect();player.seek(Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width))*player.duration);}
wave.addEventListener('pointerdown',e=>{wave.setPointerCapture(e.pointerId);waveSeek(e);}); wave.addEventListener('pointermove',e=>{if(e.buttons)waveSeek(e);});
wave.addEventListener('keydown',e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();player.seek(player.position+(e.key==='ArrowLeft'?-5:5));}else if(e.key==='Home'){e.preventDefault();player.seek(0);}else if(e.key==='End'){e.preventDefault();player.seek(player.duration);}});
document.addEventListener('keydown',e=>{const chip=e.target.closest?.('[data-open-tag],[data-all-tags],[data-edit-tags]');if(chip&&(e.key==='Enter'||e.key===' ')){e.preventDefault();chip.click();}});
document.addEventListener('keydown',e=>{if(e.defaultPrevented||e.target.matches('input,textarea,ion-searchbar')||e.target.closest('ion-alert,ion-action-sheet')||e.target===wave)return; if(e.code==='Space'){if(e.target.closest('button,a[href],ion-button,ion-tab-button,ion-item[button],[role=button],[role=link]'))return;e.preventDefault();player.toggle();}else if(e.shiftKey&&e.key==='ArrowRight'){e.preventDefault();player.next();}else if(e.shiftKey&&e.key==='ArrowLeft'){e.preventDefault();player.previous();}else if(e.key.toLowerCase()==='f'&&!e.metaKey&&!e.ctrlKey)toggleFavorite(player.current);else if(e.key.toLowerCase()==='t'&&!e.metaKey&&!e.ctrlKey&&tags.canTag&&player.current)tagSheet.open(player.current);});
async function loadIndex() {
  try {
    const response=await fetch('data/index.json');if(!response.ok)throw new Error(`HTTP ${response.status}`);
    const data=await response.json();
    const checksums=data.archive_checksums?.version===1?data.archive_checksums.records:null;
    tracks=data.tracks.filter(([path])=>isArchivePath(path)).map(([path,size,dz])=>withArchiveChecksum(metadata(path,size,dz,data.modarchive?.records?.[path]),checksums?.[path]));
    enrichFromSceneOrg(tracks,data.sceneorg);
    for(const t of tracks){
      const byline=demozooByline(t.demozoo);
      t.searchBase=norm([t.title,t.author,t.path,byline,byline.replace(/\s*([/+^])\s*/g,'$1'),...(t.demozoo?.authors||[]),...(t.demozoo?.groups||[]),releaseDate(t),...competitionResults(t).flatMap(c=>[c.party,c.name,formatRanking(c.ranking)])].filter(Boolean).join(' '));t.search=t.searchBase+' '+norm(trackTags(t).flatMap(tag=>[tag.label,...(tag.aliases||[])]).join(' '));
    }
    browseIndex=createBrowseIndex(tracks);
    byTag=createTagIndex(tracks,tags);
    charts=createCompetitionIndex(tracks);
    byPath=new Map(tracks.map(t=>[t.path,t]));
    byComposer=new Map();for(const t of tracks){if(!byComposer.has(t.author))byComposer.set(t.author,[]);byComposer.get(t.author).push(t);}
    const pool=shuffle([...byComposer].filter(([name,items])=>name!=='_unknown'&&items.length>=50).sort((a,b)=>b[1].length-a[1].length).slice(0,100));
    suggestions=pool.slice(0,10).map(([name])=>name);
    mixes=pool.slice(10,17).map(([name,items],i)=>({name:`${name} mix`,label:name,sub:`Modules by ${name}`,art:`mix-art mix-art-${i%6}`,avatar:name,items:shuffle(items).slice(0,50)}));
    $('searchbar').placeholder='Search modules, composers or sample:text';
    loaded=true;render();
    openLink();
  } catch(e) { $('view').innerHTML=`<div class="empty"><p>Could not load the Modland index: ${esc(e.message)}</p><ion-button id="index-retry">Retry</ion-button></div>`; $('index-retry').onclick=loadIndex; }
}
function openLink() {
  if(!loaded)return;
  if(location.hash.startsWith('#/curate/')){curationUI.invite(location.hash.slice(9));window.history.replaceState(null,'',location.pathname+location.search+'#/curation');editCurator=null;history=[];setView('curation',false);return;}
  if(location.hash==='#/curation'){editCurator=null;history=[];setView('curation',false);return;}
  if(location.hash.startsWith('#/sync/')){const key=location.hash.slice(7);window.history.replaceState(null,'',location.pathname+location.search);if(sync.configured)syncSheet.joinFromLink(key);else navigate('settings',{settingsPage:'Playlist cloud sync'});return;}
  const routes={'#/settings/sync':'Playlist cloud sync','#/settings/appearance':'Appearance','#/settings/help':'Help','#/help/search':'Help/search','#/help/sync':'Help/sync','#/help/about':'About','#/help/privacy':'Privacy'};
  if(routes[location.hash]){const page=routes[location.hash];history=[{...snapshot(),view:'settings',settingsPage:page.startsWith('Help/')?'Help':''}];settingsPage=page;setView('settings',false);return;}
  if(!location.hash.startsWith('#/track/'))return;
  try { const path=location.hash.slice(8).split('/').map(decodeURIComponent).join('/');trackItem=byPath.get(path)||null;history=[];setView('track',false); }
  catch {trackItem=null;history=[];setView('track',false);}
}
window.addEventListener('hashchange',openLink);
tags.init().then(loadIndex);
