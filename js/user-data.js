// Unencrypted local backup; sync keys and passkey secrets are never exported.
import { isArchivePath } from './mod.js';
import { sanitizeName } from './live-share-core.js';
import { EMPTY_CURATION, mergePlays, mergeSnapshots } from './sync-merge.js';
export const FORMAT='shallowmod-user-data', VERSION=1;
const obj=x=>x && typeof x==='object' && !Array.isArray(x);
const list=x=>Array.isArray(x)?x:[];
const validPath=p=>typeof p==='string' && p.length<=1000 && isArchivePath(p);
const validId=id=>typeof id==='string' && /^[a-z0-9-]{1,80}$/i.test(id);
export function toBundle({passkey,searches:_searches,devices:_devices,curation:_curation,...data},searches=[],now=new Date()) {
  return {format:FORMAT,version:VERSION,exported:now.toISOString(),data,searches};
}
export function parseBundle(text) {
  let b; try { b=JSON.parse(text); } catch { throw new Error("That file isn't ShallowMOD data"); }
  if(!obj(b)||b.format!==FORMAT||!obj(b.data)||!Number.isInteger(b.version)||b.version<1) throw new Error("That file isn't ShallowMOD data");
  if(b.version>VERSION)throw new Error('That file is from a newer ShallowMOD: update this one first');
  const d=b.data;
  const playlists=list(d.playlists).filter(p=>obj(p)&&validId(p.id)).map(p=>({id:p.id,name:sanitizeName(p.name,p.favorites?'Favorites':'Imported playlist'),...(p.favorites?{favorites:true}:{}),created:Number.isFinite(p.created)?p.created:0,updated:Number.isFinite(p.updated)?p.updated:0,items:list(p.items).filter(i=>validPath(i?.path)).map(i=>({path:i.path,song:1}))}));
  const plays=Object.fromEntries(Object.entries(obj(d.plays)?d.plays:{}).filter(([k,v])=>k.endsWith('#1')&&validPath(k.slice(0,-2))&&Array.isArray(v)&&Number.isFinite(v[0])&&v[0]>=0&&Number.isFinite(v[1])));
  const recent=list(d.recent).filter(r=>obj(r)&&validPath(r.path)).map(r=>({path:r.path,song:1,at:Number.isFinite(r.at)?r.at:0}));
  const playedLists=list(d.playedLists).filter(r=>obj(r)&&validId(r.id)).map(r=>({id:r.id,at:Number.isFinite(r.at)?r.at:0}));
  return {data:{devices:[],playlists,soundPresets:[],prefs:obj(d.prefs)?d.prefs:{},plays,recent,playedLists,searches:[],curation:EMPTY_CURATION},searches:list(b.searches)};
}
export function mergeImport(local, imported) {
  const merged=mergeSnapshots(null,local,imported);
  return {...merged,devices:local.devices,plays:mergePlays(imported.plays,local.plays,imported.plays)};
}
export const fileName=(now=new Date())=>`shallowmod-data-${now.toISOString().slice(0,10)}.json`;
