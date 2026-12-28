// Search the local sample database. It never downloads MODs or contacts Firestore.
import { createSampleLoader, createSampleLabelLoader } from "./sample-store.js";
export const normalizeSampleSearch = text => String(text).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase();

export function createSampleIndex(data) {
  return createSampleIndexFromShards([data], data?.coverage);
}

export function createSampleIndexFromShards(shards, coverage) {
  const rows=[], byPath=new Map();
  for(const data of shards) {
    if (!data || ![1,2].includes(data.version) || data.format !== 'shallowmod-sample-index' ||
        !Array.isArray(data.hashes) || !Array.isArray(data.songs) || !data.coverage || typeof data.coverage !== 'object') {
      throw new Error('The sample index has an unsupported format.');
    }
    const hashes=data.hashes;
    if (hashes.some(h=>typeof h!=='string'||!/^[0-9a-f]{64}$/.test(h)) || new Set(hashes).size!==hashes.length)
      throw new Error('The sample index has invalid fingerprints.');
    for (const row of data.songs) {
      if (!Array.isArray(row) || row.length!==(data.version===1?5:6) || typeof row[0]!=='string' || !row[0].startsWith('Protracker/') ||
          typeof row[3]!=='string' || !Array.isArray(row[4]) || row[4].some(n=>!Number.isSafeInteger(n)||n<0||n>=hashes.length) ||
          new Set(row[4]).size!==row[4].length || byPath.has(row[0])) throw new Error('The sample index has invalid song data.');
      let slots=null;
      if(data.version===2 && row[5]!==null) {
        const values=row[5], refs=new Set();slots=new Map();
        if(!Array.isArray(values)||values.length>93||values.length%3)throw new Error('The sample index has invalid sample slots.');
        for(let i=0;i<values.length;i+=3) {
          const [number,hash,length]=values.slice(i,i+3);
          if(!Number.isSafeInteger(number)||number<0||number>=31||slots.has(number)||!Number.isSafeInteger(hash)||
             !row[4].includes(hash)||!Number.isSafeInteger(length)||length<2||length>131070||length%2)
            throw new Error('The sample index has invalid sample slots.');
          slots.set(number,{hash,length});refs.add(hash);
        }
        if(refs.size!==row[4].length)throw new Error('The sample index has incomplete sample slots.');
      }
      const entry={path:row[0], text:normalizeSampleSearch(row[3]), hashes:row[4].map(ref=>hashes[ref]), slots};
      if(slots)for(const value of slots.values())value.hash=hashes[value.hash];
      rows.push(entry);byPath.set(entry.path,entry);
    }
    if((data.coverage.parsed||0)!==data.songs.length)throw new Error('The sample index has invalid coverage.');
  }
  if(!coverage || typeof coverage!=='object' || Array.isArray(coverage))throw new Error('The sample index has invalid coverage.');
  for(const value of Object.values(coverage))if(!Number.isSafeInteger(value)||value<0)throw new Error('The sample index has invalid coverage.');
  if((coverage.parsed||0)!==rows.length)throw new Error('The sample index has invalid coverage.');
  rows.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  return {
    coverage,
    search(query) {
      const words=normalizeSampleSearch(query).trim().split(/\s+/).filter(Boolean);
      return words.length?rows.filter(row=>words.every(w=>row.text.includes(w))).map(row=>row.path):[];
    },
    shared(path) {
      const source=byPath.get(path);
      if(!source)return {found:false,matches:[]};
      const wanted=new Set(source.hashes), matches=[];
      if(wanted.size)for(const row of rows) {
        if(row===source)continue;
        let count=0;for(const hash of row.hashes)if(wanted.has(hash))count++;
        if(count)matches.push({path:row.path,count});
      }
      matches.sort((a,b)=>b.count-a.count||a.path.localeCompare(b.path));
      return {found:true,matches};
    },
    sharedSample(path,number,length) {
      const source=byPath.get(path);
      if(!source)return {found:false,reason:'song',matches:[]};
      if(!source.slots)return {found:false,reason:'legacy',matches:[]};
      const sample=source.slots.get(number);
      if(!sample)return {found:false,reason:'sample',matches:[]};
      if(sample.length!==length)return {found:false,reason:'changed',matches:[]};
      const matches=rows.filter(row=>row!==source && row.hashes.includes(sample.hash))
        .map(row=>({path:row.path,count:1}));
      const sameSlots=[...source.slots].filter(([slot,value])=>slot!==number&&value.hash===sample.hash).map(([slot])=>slot).sort((a,b)=>a-b);
      if(sameSlots.length)matches.push({path:source.path,count:1,sameSlots});
      matches.sort((a,b)=>a.path.localeCompare(b.path));
      return {found:true,matches};
    },
  };
}


// Label searches do not need the much larger fingerprint dictionary.
export function createSampleLabelIndex(data) {
  return createSampleLabelIndexFromShards([data],data?.coverage);
}

export function createSampleLabelIndexFromShards(shards,coverage) {
  const rows=[], paths=new Set();
  for(const data of shards) {
    if(!data||data.version!==1||data.format!=='shallowmod-sample-label-index'||
        !Array.isArray(data.songs)||!data.coverage||typeof data.coverage!=='object'||Array.isArray(data.coverage)||
        Object.values(data.coverage).some(value=>!Number.isSafeInteger(value)||value<0)||
        (data.coverage.parsed||0)!==data.songs.length)
      throw new Error('The sample label index has an unsupported format.');
    for(const row of data.songs) {
      if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!row[0].startsWith('Protracker/')||
          !row[0].toLowerCase().endsWith('.mod')||row[0].split('/').length<3||
          row[0].split('/').some(part=>!part||part==='.'||part==='..')||/[\\\x00-\x1f]/.test(row[0])||
          typeof row[1]!=='string'||row[1].length>31*23||paths.has(row[0]))
        throw new Error('The sample label index has invalid song data.');
      paths.add(row[0]);rows.push([row[0],normalizeSampleSearch(row[1])]);
    }
  }
  if(!coverage||typeof coverage!=='object'||Array.isArray(coverage)||
      Object.values(coverage).some(value=>!Number.isSafeInteger(value)||value<0)||
      (coverage.parsed||0)!==rows.length)throw new Error('The sample label index has invalid coverage.');
  rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  return {coverage,search(query){
    const words=normalizeSampleSearch(query).trim().split(/\s+/).filter(Boolean);
    return words.length?rows.filter(row=>words.every(word=>row[1].includes(word))).map(row=>row[0]):[];
  }};
}

// While an index is loading, discard superseded searches before scanning it.
export function createSampleRequestHandler(load,send) {
  let latest=-1;
  return async message=>{
    const {id,type,value}=message||{};
    if(!Number.isSafeInteger(id)||id<=latest||!['search','shared','sample'].includes(type)||typeof value!=='string')return;
    latest=id;
    try {
      const index=await load(type);
      if(id!==latest)return;
      const result=type==='search'?index.search(value):type==='shared'?index.shared(value):index.sharedSample(...JSON.parse(value));
      send({id,type,result,coverage:index.coverage,stale:index.stale,storage:index.storage,nextCheck:index.nextCheck});
    } catch(error) {if(id===latest)send({id,type,error:error?.message||'Could not load the sample index.'});}
  };
}

if(typeof WorkerGlobalScope!=='undefined' && self instanceof WorkerGlobalScope) {
  const samples=createSampleLoader(createSampleIndexFromShards,createSampleIndex);
  const labels=createSampleLabelLoader(createSampleLabelIndexFromShards,createSampleLabelIndex,createSampleIndexFromShards);
  const handle=createSampleRequestHandler(type=>type==='search'?labels():samples(),message=>self.postMessage(message));
  self.addEventListener('message',event=>handle(event.data));
}
