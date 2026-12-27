// Fetch the current Modland copy first. A catalogue-matched Mod Archive copy
// or a verified Internet Archive copy can be used independently; otherwise
// try Modland's alternate hostname.
import { archiveURL } from './mod.js';
import { md5ArrayBuffer } from './spark-md5.js';

export const MOD_HEADER_SIZE = 1084;
export const DOWNLOAD_TIMEOUT_MS = 5000; // Maximum time without response data, per source.
const MAX_PLAYBACK_BYTES = 1024 * 1024;
const MAX_INFO_MIRROR_BYTES = 5 * 1024 * 1024;
const MODLAND = 'https://modland.com/pub/modules/';
const MODLAND_ALT = 'https://ftp.modland.com/pub/modules/';

class SizeLimitError extends Error {
  constructor() { super('Unsupported MOD: file exceeds the replay engine limit.'); }
}
const abortError = () => new DOMException('Download cancelled.', 'AbortError');
function cancelBody(response) { response.body?.cancel().catch(()=>{}); }
function requireMinimum(result, source, headerOnly) {
  if (result.bytes.byteLength < MOD_HEADER_SIZE + (headerOnly ? 0 : 1024))
    throw new Error(`${source.name} returned an unsupported or malformed short MOD file.`);
  return result;
}
function sourceError(error, name) {
  const message=error?.message||'network error';
  return message.startsWith(name+' ')?message:`${name} download failed (${message}).`;
}

// The timer is reset whenever bytes arrive, so a progressing download is not
// penalized on a slow connection. A caller's cancellation never tries a mirror.
async function attempt(source, {signal, fetcher, timeoutMs, headerOnly, limit}) {
  if (signal?.aborted) throw abortError();
  const controller = new AbortController();
  let timer, timedOut = false;
  const pulse = () => {
    clearTimeout(timer);
    timer = setTimeout(()=>{ timedOut = true; controller.abort(); }, timeoutMs);
  };
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, {once:true});
  pulse();
  try {
    const options = {signal:controller.signal, cache:'no-store', credentials:'omit'};
    if (headerOnly) options.headers = {Range:`bytes=0-${MOD_HEADER_SIZE-1}`};
    const response = await fetcher(source.url, options);
    pulse(); // Response headers also show that the source is responding.
    if (!response.ok) { cancelBody(response); throw new Error(`${source.name} download failed (HTTP ${response.status}).`); }
    const range = response.headers.get('Content-Range');
    if (headerOnly && response.status===206 && range && !/^bytes\s+0-\d+\/(?:\d+|\*)$/i.test(range)) {
      cancelBody(response); throw new Error(`${source.name} returned an unexpected byte range.`);
    }
    const announced=Number(response.headers.get('Content-Length'));
    if (!headerOnly && Number.isFinite(announced) && announced>limit) { cancelBody(response); throw new SizeLimitError(); }
    const sizeFromRange = range?.match(/\/(\d+)$/)?.[1];
    const reportedSize = sizeFromRange ? Number(sizeFromRange) : response.status===200 ? Number(response.headers.get('Content-Length')) || null : null;
    const bytes = await readBody(response, headerOnly ? MOD_HEADER_SIZE : limit, headerOnly, pulse);
    return {bytes, size:reportedSize};
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (timedOut) throw new Error(`${source.name} download timed out.`);
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

async function readBody(response, limit, prefixOnly, pulse) {
  if (!response.body?.getReader) {
    if (prefixOnly) throw new Error('This browser cannot read the module header.');
    const bytes = await response.arrayBuffer();pulse();
    if (bytes.byteLength > limit) throw new SizeLimitError();
    return bytes;
  }
  const reader = response.body.getReader(), chunks = [];
  let used = 0, complete = false;
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) { complete = true; break; }
      if (value.length) pulse();
      if (prefixOnly) {
        const count = Math.min(value.length, limit-used);
        chunks.push(value.subarray(0,count));used += count;
        if (used===limit) break;
      } else {
        used += value.length;
        if (used > limit) throw new SizeLimitError();
        chunks.push(value);
      }
    }
  } finally {
    if (!complete) reader.cancel().catch(()=>{});
  }
  const bytes = new Uint8Array(used);
  let offset=0;for (const chunk of chunks) { bytes.set(chunk,offset);offset+=chunk.length; }
  return bytes.buffer;
}

function alternate(item, headerOnly) {
  const ma=item.modarchive, size=item.size, max=headerOnly?MAX_INFO_MIRROR_BYTES:MAX_PLAYBACK_BYTES;
  const checksum=typeof item.archiveChecksum==='string' && /^[0-9a-f]{32}$/.test(item.archiveChecksum)?item.archiveChecksum:null;
  const validSize=Number.isSafeInteger(size) && size>=MOD_HEADER_SIZE+(headerOnly?0:1024) && size<=max;
  if (validSize && Number.isSafeInteger(ma?.id) && ma.id>0 && typeof ma.md5==='string' && /^[0-9a-f]{32}$/.test(ma.md5) && (!checksum || checksum===ma.md5)) {
    return {name:'The Mod Archive',url:`https://api.modarchive.org/downloads.php?moduleid=${ma.id}`,md5:ma.md5,size};
  }
  if (validSize && checksum) {
    const entry=encodeURIComponent('ftp.modland.com/pub/modules/'+item.path);
    return {name:'Internet Archive',url:`https://archive.org/download/ftp.modland.com-jan2014/ftp.modland.com.zip/${entry}`,md5:checksum,size};
  }
  return {name:'Alternate Modland host',url:MODLAND_ALT+archiveURL(item.path).slice(MODLAND.length)};
}

// `headerOnly` requests just 1,084 bytes from Modland. Matched alternatives
// are downloaded in full so their catalogue checksum can be checked.
export async function fetchModule(item, {signal, fetcher=fetch, timeoutMs=DOWNLOAD_TIMEOUT_MS, headerOnly=false, onFallback}={}) {
  const primary={name:'Modland',url:archiveURL(item.path)};
  const limit=headerOnly?MAX_INFO_MIRROR_BYTES:MAX_PLAYBACK_BYTES;
  let firstError;
  try { return requireMinimum(await attempt(primary,{signal,fetcher,timeoutMs,headerOnly,limit}),primary,headerOnly); }
  catch (error) {
    if (signal?.aborted) throw abortError();
    // Both players reject files larger than 1 MiB; a mirror cannot make it playable.
    if (!headerOnly && error instanceof SizeLimitError) throw error;
    firstError=error;
  }
  const source=alternate(item,headerOnly);
  onFallback?.(source.name);
  if (signal?.aborted) throw abortError();
  try {
    const result=await attempt(source,{signal,fetcher,timeoutMs,headerOnly:headerOnly&&!source.md5,limit:source.md5?source.size:limit});
    if (source.md5) {
      if (result.bytes.byteLength!==source.size || md5ArrayBuffer(result.bytes)!==source.md5)
        throw new Error(`${source.name} copy does not match the Modland catalogue.`);
      if (signal?.aborted) throw abortError();
      return {bytes:headerOnly?result.bytes.slice(0,MOD_HEADER_SIZE):result.bytes,size:source.size};
    }
    return requireMinimum(result,source,headerOnly);
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (source.md5 && error instanceof SizeLimitError) error=new Error(`${source.name} copy does not match the Modland catalogue.`);
    throw new Error(`${sourceError(firstError,'Modland')} ${source.name} fallback failed: ${sourceError(error,source.name)}`);
  }
}
