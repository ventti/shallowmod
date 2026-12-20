import { competitionResults } from './sceneorg.js';

// Historical competition charts, built from the catalogue's recorded results.
// A chart contains only indexed modules; position is used for ordering, while
// the source's ranking text is shown without renumbering incomplete results.
export function eventYear(value) {
  if (typeof value !== 'string') return null;
  const m=/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(value);
  if (!m) return null;
  const year=Number(m[1]), month=m[2]===undefined?null:Number(m[2]), day=m[3]===undefined?null:Number(m[3]);
  if (!year || (month!==null && (month<1 || month>12))) return null;
  const leap=year%4===0 && (year%100!==0 || year%400===0);
  const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  if (day!==null && (day<1 || day>days[month-1])) return null;
  return year;
}

export function createCompetitionIndex(tracks) {
  const events = new Map(), competitions = new Map();
  for (const item of tracks) for (const result of competitionResults(item)) {
    const existing = competitions.get(result.id);
    if (existing && existing.eventId !== result.party_id) continue;
    if (!events.has(result.party_id)) events.set(result.party_id, {id:result.party_id, name:result.party, competitions:new Map(), paths:new Set(), years:new Set(), unknownDate:false});
    const event = events.get(result.party_id);
    // Missing means an older snapshot; explicit null or invalid dates mean unknown.
    if (Object.prototype.hasOwnProperty.call(result,'event_date')) {
      const year=eventYear(result.event_date);
      if (year===null) event.unknownDate=true; else event.years.add(year);
    }
    if (!competitions.has(result.id)) competitions.set(result.id, {id:result.id, name:result.name, eventId:result.party_id, event:event.name, entries:[], paths:new Set()});
    const competition = competitions.get(result.id);
    // Never combine a competition with an inconsistent event assignment.
    if (competition.eventId !== result.party_id || competition.paths.has(item.path)) continue;
    competition.paths.add(item.path);
    competition.entries.push({item, ranking:result.ranking, position:result.position});
    event.competitions.set(competition.id, competition);
    event.paths.add(item.path);
  }
  for (const competition of competitions.values()) {
    competition.entries.sort((a,b)=>{
      const x=Number.isSafeInteger(a.position)?a.position:Infinity, y=Number.isSafeInteger(b.position)?b.position:Infinity;
      return x < y ? -1 : x > y ? 1 : a.item.title.localeCompare(b.item.title) || a.item.path.localeCompare(b.item.path);
    });
    delete competition.paths;
  }
  for (const event of events.values()) {
    event.year = !event.unknownDate && event.years.size===1 ? [...event.years][0] : null;
    delete event.years; delete event.unknownDate;
  }
  const sortedEvents = [...events.values()].sort((a,b)=>(b.year||0)-(a.year||0) || b.paths.size-a.paths.size || a.name.localeCompare(b.name));
  const grouped = new Map(), unknownEvents = [];
  for (const event of sortedEvents) {
    if (event.year===null) { unknownEvents.push(event); continue; }
    const decade=Math.floor(event.year/10)*10;
    if (!grouped.has(decade)) grouped.set(decade,new Map());
    const years=grouped.get(decade);
    if (!years.has(event.year)) years.set(event.year,[]);
    years.get(event.year).push(event);
  }
  const decades=[...grouped].sort((a,b)=>b[0]-a[0]).map(([decade,years])=>({decade,years:[...years].sort((a,b)=>b[0]-a[0]).map(([year,items])=>({year,items}))}));
  return {events, competitions, sortedEvents, decades, unknownEvents};
}

// Adapted from ShallowSID's local-time weekSeed and seeded shuffle (GPL-2.0).
// This is only for choosing cards, not for security-sensitive randomness.
export function daySeed(date = new Date()) {
  const days = Math.floor((date.getTime() - date.getTimezoneOffset() * 60000) / 86400000);
  return `day-${days}`;
}

export function millisecondsToNextDay(date = new Date()) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
  return Math.max(0, next.getTime() - date.getTime());
}

function seededRandom(seed) {
  let a = 0;
  for (const ch of String(seed)) a = (Math.imul(a ^ ch.charCodeAt(0), 2654435761) + 1) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sample(list, count, rand) {
  const copy = list.slice(), n = Math.min(count, copy.length);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(rand() * (copy.length - i));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, n);
}

// Choose across eras first. Each era has a fixed pseudorandom order rotated by
// local day, so when there are more events than slots the selection changes each
// day instead of occasionally repeating the same set by chance. Undated events
// form their own group and remain eligible without guessing their year. Only
// events with at least six distinct catalogue modules are featured on Home.
export function dailyCompetitionEvents(index, date = new Date(), limit = 7) {
  if (!Number.isInteger(limit) || limit <= 0) return [];
  const day=Math.floor((date.getTime()-date.getTimezoneOffset()*60000)/86400000), byId=(a,b)=>a.id-b.id;
  const eligible=event=>event.paths.size>=6;
  const groups=index.decades.map(group=>({key:String(group.decade),items:group.years.flatMap(year=>year.items).filter(eligible)}));
  if(index.unknownEvents.length)groups.push({key:'unknown',items:index.unknownEvents.filter(eligible)});
  const ordered=sample(groups.filter(group=>group.items.length).map(group=>({
    key:group.key, items:sample(group.items.slice().sort(byId),group.items.length,seededRandom(`competition-era:${group.key}`))
  })),groups.length,seededRandom('competition-eras'));
  if(!ordered.length)return [];
  const offset=ordered.length>limit?((day%ordered.length)+ordered.length)%ordered.length:0;
  const eras=[...ordered.slice(offset),...ordered.slice(0,offset)], chosen=[];
  for(let round=0;chosen.length<limit;round++){
    let added=false;
    for(const era of eras){
      if(round>=era.items.length)continue;
      const start=((day%era.items.length)+era.items.length)%era.items.length;
      chosen.push(era.items[(start+round)%era.items.length]);added=true;
      if(chosen.length===limit)break;
    }
    if(!added)break;
  }
  return sample(chosen,chosen.length,seededRandom(daySeed(date)));
}
