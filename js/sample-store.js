// Public sample metadata, stored only in this browser. No Firestore or MOD requests.
const DAY = 24 * 60 * 60 * 1000, RETRY = 5 * 60 * 1000;
const BASE = new URL('../data/', import.meta.url);
const HEX = /^[0-9a-f]{64}$/;

export function sampleBucket(path) {
  let value=2166136261;
  for(const byte of new TextEncoder().encode(path))value=Math.imul(value^byte,16777619)>>>0;
  return (value&255).toString(16).padStart(2,'0');
}

// Rebuild the same independently indexed chunks from the single first download.
export function partitionSamples(data) {
  const chunks={}, maps={};
  for(const row of data.songs) {
    const key=sampleBucket(row[0]);
    if(!chunks[key]) {
      chunks[key]={version:2,format:'shallowmod-sample-index',coverage:{parsed:0},hashes:[],songs:[]};
      maps[key]=new Map();
    }
    const chunk=chunks[key], ids=maps[key];
    const refs=row[4].map(ref=>{
      const hash=data.hashes[ref];
      if(!ids.has(hash)){ids.set(hash,chunk.hashes.length);chunk.hashes.push(hash);}
      return ids.get(hash);
    });
    const slots=row.length===5||row[5]===null?null:row[5].map((value,i)=>i%3===1?ids.get(data.hashes[value]):value);
    chunk.songs.push([...row.slice(0,4),refs,slots]);chunk.coverage.parsed++;
  }
  return chunks;
}

// Labels have an independent snapshot and never include sample fingerprints.
export function partitionLabels(data) {
  const chunks={};
  for(const row of data.songs) {
    const key=sampleBucket(row[0]);
    if(!chunks[key])chunks[key]={version:1,format:'shallowmod-sample-label-index',coverage:{parsed:0},songs:[]};
    chunks[key].songs.push(row);chunks[key].coverage.parsed++;
  }
  return chunks;
}

const PROFILES={
  samples:{database:'shallowmod.samples',manifest:'sample-manifest.json',full:'sample-index.json',
    directory:'sample-chunks/',format:'shallowmod-sample-manifest',partition:partitionSamples},
  labels:{database:'shallowmod.sampleLabels',manifest:'sample-label-manifest.json',full:'sample-label-index.json',
    directory:'sample-label-chunks/',format:'shallowmod-sample-label-manifest',partition:partitionLabels},
};

function validManifest(manifest, format) {
  if(!manifest||manifest.version!==1||manifest.format!==format||!HEX.test(manifest.full)||
      !manifest.coverage||typeof manifest.coverage!=='object'||Array.isArray(manifest.coverage)||
      !manifest.shards||typeof manifest.shards!=='object'||Array.isArray(manifest.shards))return false;
  const entries=Object.entries(manifest.shards);
  return entries.length<=256 && entries.every(([key,digest])=>/^[0-9a-f]{2}$/.test(key)&&typeof digest==='string'&&HEX.test(digest)) &&
    Object.values(manifest.coverage).every(value=>Number.isSafeInteger(value)&&value>=0);
}

function openDB(name, existingOnly=false) {
  return new Promise(resolve=>{
    try {
      const request=indexedDB.open(name,1);
      let settled=false;
      const done=db=>{if(!settled){settled=true;resolve(db);}else db?.close();};
      request.onupgradeneeded=()=>{if(existingOnly)request.transaction.abort();else request.result.createObjectStore('data');};
      request.onsuccess=()=>done(request.result);
      request.onerror=request.onblocked=()=>done(null);
    } catch {resolve(null);}
  });
}

// Read the pointer and all its chunks in one transaction, never a mixed version.
function readSnapshot(db, format) {
  if(!db)return Promise.resolve(null);
  return new Promise(resolve=>{
    try {
      const tx=db.transaction('data','readonly'), store=tx.objectStore('data'), chunks={};
      let meta=null, bad=false;
      const request=store.get('meta');
      request.onsuccess=()=>{
        meta=request.result;
        if(!meta||!validManifest(meta.manifest,format)||!Number.isFinite(meta.checkedAt)||typeof meta.commit!=='string'){bad=true;return;}
        for(const [key,revision] of Object.entries(meta.manifest.shards)) {
          const item=store.get('chunk:'+key);
          item.onsuccess=()=>{if(!item.result||item.result.revision!==revision)bad=true;else chunks[key]=item.result.data;};
        }
      };
      tx.oncomplete=()=>resolve(meta?{meta,chunks,bad}:null);
      tx.onabort=tx.onerror=()=>resolve(null);
    } catch {resolve(null);}
  });
}

// Compare the original pointer under the write lock, so concurrent tabs cannot
// commit a mixture of snapshots. Failed or quota-limited writes leave it intact.
function writeSnapshot(db, old, manifest, chunks, changed, now, reset=false) {
  if(!db)return Promise.resolve(false);
  return new Promise(resolve=>{
    try {
      const tx=db.transaction('data','readwrite'), store=tx.objectStore('data');
      let conflict=false;
      const request=store.get('meta');
      request.onsuccess=()=>{
        const current=request.result;
        if((current?.commit||null)!==(old?.meta.commit||null)){conflict=true;tx.abort();return;}
        if(reset)store.clear();
        else for(const key of Object.keys(current?.manifest?.shards||{}))if(!(key in manifest.shards))store.delete('chunk:'+key);
        for(const key of changed)store.put({revision:manifest.shards[key],data:chunks[key]},'chunk:'+key);
        store.put({manifest,checkedAt:now,commit:`${now}-${Math.random()}`},'meta');
      };
      tx.oncomplete=()=>resolve(true);
      tx.onabort=tx.onerror=()=>resolve(conflict?'conflict':false);
    } catch {resolve(false);}
  });
}

async function digest(bytes) {
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return [...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
async function request(url, timeout, consume) {
  const controller=new AbortController();let timer;
  const touch=(delay=timeout)=>{clearTimeout(timer);timer=setTimeout(()=>controller.abort(),delay);};
  touch();
  try {
    const response=await fetch(url,{cache:'no-cache',signal:controller.signal});
    return await consume(response,touch);
  } catch(error) {
    if(error?.name==='AbortError')throw new Error('Sample index download timed out.');
    throw error;
  } finally {clearTimeout(timer);}
}
async function readBytes(response, touch, limit) {
  if(!response.body?.getReader) {
    // Older browsers cannot report progress; allow longer for the full index.
    touch(120000);
    const bytes=await response.arrayBuffer();
    if(bytes.byteLength>limit)throw new Error('The sample index download is too large.');
    return bytes;
  }
  const reader=response.body.getReader(), chunks=[];let size=0;
  try {
    while(true) {
      const {value,done}=await reader.read();touch();
      if(done)break;
      size+=value.byteLength;
      if(size>limit){await reader.cancel();throw new Error('The sample index download is too large.');}
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return bytes.buffer;
}
async function download(url, expected, label, timeout) {
  return request(url,timeout,async (response,touch)=>{
    if(!response.ok)throw new Error(response.status===404?'The sample index is not available in this build.':`Sample index download failed (HTTP ${response.status}).`);
    const bytes=await readBytes(response,touch,256*1024*1024);
    if(expected && await digest(bytes)!==expected)throw new Error(`The sample ${label} did not match its published version.`);
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  });
}

// On first use one full download seeds IndexedDB. Later checks transfer only
// changed content-addressed chunks, at most once per day after a successful check.
export function createSampleLoader(createIndex, createFullIndex, {clock=()=>Date.now(),timeout=20000,dataset='samples',fallback=null}={}) {
  const profile=PROFILES[dataset];
  if(!profile)throw new Error('Unsupported sample dataset.');
  let memory=null, pending=null, database;
  return function load() {
    const now=clock();
    if(memory && now<memory.nextCheck)return Promise.resolve(memory);
    if(pending)return pending;
    pending=(async()=>{
      database ??= openDB(profile.database);
      const db=await database;
      const stored=await readSnapshot(db,profile.format);
      let snapshot=stored?.bad?null:stored, cached=null;
      if(snapshot) {
        try {
          cached=createIndex(Object.values(snapshot.chunks),snapshot.meta.manifest.coverage);
          cached.storage=true;cached.stale=false;cached.nextCheck=snapshot.meta.checkedAt+DAY;
          if(snapshot.meta.checkedAt<=now && now<cached.nextCheck)return memory=cached;
        } catch {snapshot=null;cached=null;}
      }
      try {
        const manifest=await request(new URL(profile.manifest,BASE),timeout,async (response,touch)=>{
          if(response.status===404 && !snapshot)return null;
          if(!response.ok)throw new Error(`Sample index download failed (HTTP ${response.status}).`);
          return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readBytes(response,touch,1024*1024)));
        });
        // Older static sites have only the full index.
        if(manifest===null) {
          const data=await download(new URL(profile.full,BASE),null,'index',timeout);
          const index=createFullIndex(data);index.storage=false;index.stale=false;index.nextCheck=now+DAY;return memory=index;
        }
        if(!validManifest(manifest,profile.format))throw new Error('The sample index manifest has an unsupported format.');
        // WebCrypto is unavailable in some insecure or older contexts. Search
        // the full snapshot in memory rather than persisting unverifiable chunks.
        if(!globalThis.crypto?.subtle) {
          const data=await download(new URL(profile.full,BASE),null,'index',timeout);
          const index=createFullIndex(data);index.storage=false;index.stale=false;index.nextCheck=now+DAY;return memory=index;
        }
        let chunks={}, changed=[], fullIndex=null;
        if(!snapshot) {
          const data=await download(new URL(profile.full,BASE),manifest.full,'index',timeout);
          fullIndex=createFullIndex(data); // Validate before partitioning untrusted data.
          chunks=profile.partition(data);changed=Object.keys(chunks);
          if(changed.length!==Object.keys(manifest.shards).length || changed.some(key=>!(key in manifest.shards)))
            throw new Error('The sample index does not match its manifest.');
        } else {
          for(const [key,revision] of Object.entries(manifest.shards)) {
            if(snapshot.meta.manifest.shards[key]===revision)chunks[key]=snapshot.chunks[key];
            else changed.push(key);
          }
          // Bound parallel requests to avoid overwhelming hosting and browsers.
          let cursor=0;
          await Promise.all(Array.from({length:Math.min(6,changed.length)},async()=>{
            while(cursor<changed.length) {
              const key=changed[cursor++], revision=manifest.shards[key];
              chunks[key]=await download(new URL(`${profile.directory}${key}-${revision}.json`,BASE),revision,'chunk',timeout);
            }
          }));
        }
        const index=fullIndex||createIndex(Object.values(chunks),manifest.coverage);
        if(fullIndex && (Object.keys(fullIndex.coverage).length!==Object.keys(manifest.coverage).length ||
            Object.entries(fullIndex.coverage).some(([key,value])=>manifest.coverage[key]!==value)))
          throw new Error('The sample index does not match its manifest.');
        const written=await writeSnapshot(db,stored,manifest,chunks,changed,now,!!stored&&!snapshot);
        if(written==='conflict') {
          const current=await readSnapshot(db,profile.format);
          if(current && !current.bad) {
            const latest=createIndex(Object.values(current.chunks),current.meta.manifest.coverage);
            latest.storage=true;latest.stale=false;latest.nextCheck=current.meta.checkedAt+DAY;return memory=latest;
          }
        }
        index.storage=written===true;index.stale=false;index.nextCheck=now+DAY;return memory=index;
      } catch(error) {
        if(!cached && fallback)try{cached=await fallback();}catch{/* Preserve the original download error. */}
        if(!cached)throw error;
        cached.stale=true;cached.nextCheck=now+RETRY;return memory=cached;
      }
    })().finally(()=>{pending=null;});
    return pending;
  };
}

// A previous version stored labels together with fingerprints. If the new
// label download is unavailable, use that existing local copy without fetching
// the large fingerprint snapshot or creating a new database.
export function createSampleLabelLoader(createIndex,createFullIndex,createSampleIndex,options={}) {
  const fallback=async()=>{
    const db=await openDB(PROFILES.samples.database,true);
    try {
      const snapshot=await readSnapshot(db,PROFILES.samples.format);
      if(!snapshot||snapshot.bad)return null;
      const index=createSampleIndex(Object.values(snapshot.chunks),snapshot.meta.manifest.coverage);
      index.storage=true;return index;
    } finally {db?.close();}
  };
  return createSampleLoader(createIndex,createFullIndex,{...options,dataset:'labels',fallback});
}
