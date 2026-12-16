// Adapt ShallowMOD's existing local arrays to ShallowSID's sync snapshot.
// Timestamps are stored separately so existing installations keep their data.
import { isArchivePath } from './mod.js';
import { mergePlays, mergeRecent } from './sync-merge.js';
import { sanitizeName } from './live-share-core.js';

const asItem = path => ({path, song: 1});
const validPath = path => typeof path === 'string' && path.length <= 1000 && isArchivePath(path);
const cleanPaths = items => [...new Set((Array.isArray(items) ? items : []).map(x => typeof x === 'string' ? x : x?.path).filter(validPath))];
const validId = id => typeof id === 'string' && /^[a-z0-9-]{1,80}$/i.test(id);
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
export class SyncStore extends EventTarget {
  constructor(readState, writeState, meta = {}, saveMeta = () => {}) {
    super(); this.readState=readState; this.writeState=writeState; this.saveMeta=saveMeta;
    this.meta={lists:{}, times:{}, recent:{}, playedLists:{}, ...meta};
    for (const key of ['lists','times','recent','playedLists']) this.meta[key] ||= {};
    this.known=structuredClone(readState());
  }
  persist() { this.saveMeta(this.meta); }
  localChange(key) {
    const now=Date.now(), state=this.readState(), prev=this.known;
    if(key==='favorites' && !same(state.favorites,prev.favorites)) this.meta.lists.favorites={...(this.meta.lists.favorites||{}),updated:now};
    if(key==='playlists') for(const p of state.playlists) {
      const old=prev.playlists.find(x=>x.id===p.id);
      if(!same(p,old)) this.meta.lists[p.id]={created:this.meta.lists[p.id]?.created||now,updated:now};
    }
    if(key==='plays') for(const [path,n] of Object.entries(state.plays)) if(n!==(prev.plays[path]||0)) this.meta.times[path]=now;
    if(key==='recent' && state.recent[0]) this.meta.recent[state.recent[0]]=now;
    if(key==='recentPlaylists' && state.recentPlaylists[0]) this.meta.playedLists[state.recentPlaylists[0]]=now;
    this.known[key]=structuredClone(state[key]); this.persist();
    this.dispatchEvent(new Event(['plays','recent','recentPlaylists'].includes(key)?'history':'change'));
  }
  get playlists() {
    const s=this.readState(), info=id=>this.meta.lists[id]||{};
    return [{id:'favorites',name:'Favorites',favorites:true,items:s.favorites.map(asItem),...info('favorites')},
      ...s.playlists.map(p=>({id:p.id,name:p.name,items:p.items.map(asItem),...info(p.id)}))];
  }
  get plays() { return Object.fromEntries(Object.entries(this.readState().plays).filter(([path,n])=>validPath(path)&&Number.isFinite(n)&&n>=0).map(([path,n])=>[path+'#1',[n,this.meta.times[path]||0]])); }
  get recent() { return this.readState().recent.filter(validPath).map((path,i)=>({path,song:1,at:this.meta.recent[path]||30-i})); }
  get playedLists() { return this.readState().recentPlaylists.map((id,i)=>({id,at:this.meta.playedLists[id]||30-i})); }
  replaceAll(lists) {
    const fav=(lists||[]).find(p=>p.favorites), out=[];
    for(const p of lists||[]) {
      if(!p || p.favorites || !validId(p.id) || p.id==='favorites') continue;
      out.push({id:p.id,name:sanitizeName(p.name,'Imported playlist'),items:cleanPaths(p.items)});
      this.meta.lists[p.id]={created:p.created||0,updated:p.updated||0};
    }
    if(fav) this.meta.lists.favorites={created:fav.created||0,updated:fav.updated||0};
    this.writeState({favorites:cleanPaths(fav?.items),playlists:out});
    this.known=structuredClone(this.readState()); this.persist();
  }
  applySyncedHistory(merged, base) {
    // Preserve plays that arrived while a network write was in flight.
    const plays=mergePlays(base.plays,this.plays,merged.plays);
    const recent=mergeRecent(this.recent,merged.recent), played=mergeRecent(this.playedLists,merged.playedLists,10);
    const counts={};
    for(const [key,value] of Object.entries(plays)) {
      const path=key.endsWith('#1')?key.slice(0,-2):'';
      if(validPath(path) && Array.isArray(value) && Number.isFinite(value[0]) && value[0]>=0) { counts[path]=value[0]; this.meta.times[path]=value[1]||0; }
    }
    const validRecent=recent.filter(r=>validPath(r.path));
    for(const r of validRecent) this.meta.recent[r.path]=r.at||0;
    for(const r of played) this.meta.playedLists[r.id]=r.at||0;
    this.writeState({plays:counts,recent:validRecent.map(r=>r.path),recentPlaylists:played.map(r=>r.id)});
    this.known=structuredClone(this.readState()); this.persist();
  }
}
