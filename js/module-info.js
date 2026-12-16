// Information stored in a classic 31-sample, four-channel MOD header.
// Sample names often contain credits or messages even when their length is zero.
import { archiveURL } from './mod.js';
export const MOD_HEADER_SIZE = 1084;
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

// Request only the header. A server may ignore Range, so stop reading after
// 1084 bytes even for a 200 response; never keep a complete song in storage.
export async function fetchMODInfo(path, {signal, fetcher=fetch}={}) {
  const response = await fetcher(archiveURL(path), {signal, cache:'no-store', headers:{Range:`bytes=0-${MOD_HEADER_SIZE-1}`}});
  if (!response.ok) throw new Error(`Modland download failed (HTTP ${response.status}).`);
  const range = response.headers.get('Content-Range');
  if (response.status === 206 && range && !/^bytes\s+0-\d+\/(?:\d+|\*)$/i.test(range)) throw new Error('Modland returned an unexpected byte range.');
  const sizeFromRange = range?.match(/\/(\d+)$/)?.[1];
  const size = sizeFromRange ? Number(sizeFromRange) : response.status === 200 ? Number(response.headers.get('Content-Length')) || null : null;
  if (!response.body) throw new Error('This browser cannot read the module header.');
  const reader = response.body.getReader(), header = new Uint8Array(MOD_HEADER_SIZE);
  let used = 0;
  try {
    while (used < header.length) {
      const {done, value} = await reader.read();
      if (done) break;
      const count = Math.min(value.length, header.length-used);
      header.set(value.subarray(0,count),used); used += count;
    }
  } finally { await reader.cancel().catch(()=>{}); }
  return {header:parseMODHeader(header.subarray(0,used)), size};
}
