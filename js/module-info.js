// Information stored in a classic 31-sample, four-channel MOD header.
// Sample names often contain credits or messages even when their length is zero.
import { fetchModule, MOD_HEADER_SIZE } from './archive.js';
export { MOD_HEADER_SIZE } from './archive.js';
const SIGNATURES = new Set(['M.K.', 'M!K!', 'M&K!', 'N.T.']);
const word = (bytes, offset) => (bytes[offset] << 8) | bytes[offset + 1];
const text = (bytes, offset, length) => {
  const field = bytes.subarray(offset, offset + length);
  const end = field.indexOf(0);
  return String.fromCharCode(...field.subarray(0, end < 0 ? field.length : end))
    .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
};

export function parseMODHeader(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < MOD_HEADER_SIZE) throw new Error('This file is too short to contain a 31-sample MOD header.');
  const signature = String.fromCharCode(...bytes.subarray(1080, 1084));
  if (!SIGNATURES.has(signature)) throw new Error('This file is not a supported four-channel ProTracker MOD.');
  const positions = bytes[950];
  if (positions < 1 || positions > 128) throw new Error('This MOD has an invalid song length.');
  const orders = bytes.subarray(952, 952 + positions);
  if (orders.some(n => n > 127)) throw new Error('This MOD has an invalid pattern number.');
  const samples = Array.from({length:31}, (_, i) => {
    const p = 20 + i * 30, fine = bytes[p + 24] & 15;
    return {number:i, name:text(bytes,p,22), length:word(bytes,p+22)*2,
      finetune:fine < 8 ? fine : fine - 16, volume:bytes[p+25],
      loopStart:word(bytes,p+26)*2, loopLength:word(bytes,p+28)*2};
  });
  return {title:text(bytes,0,20).trim(), signature, positions, patterns:new Set(orders).size, samples};
}

// Preserve blank rows within a message or sample list, but omit unused trailing slots.
export function visibleSamples(samples) {
  let end = samples.length;
  while (end && !samples[end-1].name.trim() && !samples[end-1].length) end--;
  return samples.slice(0, end);
}

// Modland requests only the header, even when Range is ignored. A matched
// fallback is read in full to verify its checksum, then only the header remains.
export async function fetchMODInfo(path, {signal, fetcher=fetch, size=0, modarchive=null, archiveChecksum=null, timeoutMs}={}) {
  const result = await fetchModule({path,size,modarchive,archiveChecksum}, {signal,fetcher,timeoutMs,headerOnly:true});
  return {header:parseMODHeader(new Uint8Array(result.bytes)), size:result.size};
}
