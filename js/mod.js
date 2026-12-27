// ProTracker file validation and a control-flow timeline. Audio is always produced by ptplay.
export function archiveURL(path) {
  if (!isArchivePath(path)) throw new Error('Invalid Modland path');
  return 'https://modland.com/pub/modules/' + path.split('/').map(encodeURIComponent).join('/');
}
export function isArchivePath(path) {
  return typeof path === 'string' && path.startsWith('Protracker/') && path.toLowerCase().endsWith('.mod') && path.split('/').length >= 3 && path.split('/').every(p => p && p !== '.' && p !== '..');
}
export function metadata(path, size = 0, dz = null, ma = null) {
  const parts = path.split('/');
  const item = { path, size, title: parts.at(-1).replace(/\.mod$/i, ''), author: parts[1], dir: parts.slice(0, -1).join('/') };
  if (ma && Number.isSafeInteger(ma.id) && ma.id > 0 && ma.size === size) {
    const clean = value => typeof value === 'string' ? value.trim().slice(0, 255) : '';
    item.modarchive = {id:ma.id, title:clean(ma.title), genre:clean(ma.genre)};
    if (typeof ma.md5==='string' && /^[0-9a-f]{32}$/i.test(ma.md5)) item.modarchive.md5=ma.md5.toLowerCase();
    if (item.modarchive.title) item.title = item.modarchive.title;
  }
  if (dz && Number.isSafeInteger(dz.id) && dz.id > 0) {
    item.demozoo = {id:dz.id, title:typeof dz.title==='string'?dz.title.trim():'',
      authors:Array.isArray(dz.authors)?dz.authors.filter(a=>typeof a==='string'):[],
      groups:Array.isArray(dz.groups)?dz.groups.filter(g=>typeof g==='string'):[],
      date:typeof dz.date==='string'?dz.date:'',
      competitions:Array.isArray(dz.competitions)?dz.competitions.filter(c=>c&&Number.isSafeInteger(c.id)&&c.id>0&&Number.isSafeInteger(c.party_id)&&c.party_id>0&&typeof c.party==='string'&&c.party.length<=255&&typeof c.name==='string'&&c.name.length<=255&&typeof c.ranking==='string'&&c.ranking.length<=32).map(c=>({id:c.id,party_id:c.party_id,party:c.party,name:c.name,ranking:c.ranking,...(typeof c.score==='string'?{score:c.score}:{}),position:Number.isSafeInteger(c.position)?c.position:null,...(Object.prototype.hasOwnProperty.call(c,'event_date')?{event_date:c.event_date}: {})})):[]};
    if (item.demozoo.title) item.title = item.demozoo.title;
  }
  return item;
}

// Archive fingerprints are published only after matching the current Modland manifest.
export function withArchiveChecksum(item, checksum) {
  if (item && typeof checksum==='string' && /^[0-9a-f]{32}$/i.test(checksum)) item.archiveChecksum=checksum.toLowerCase();
  return item;
}

// Demozoo's release byline is authors joined by + and explicit affiliations by ^.
// Do not infer historical membership from a composer's current or former groups.
export function demozooByline(dz) {
  const clean = values => Array.isArray(values) ? values.filter(v=>typeof v==='string').map(v=>v.trim()).filter(Boolean) : [];
  const authors = clean(dz?.authors), groups = clean(dz?.groups);
  if (!authors.length) return '';
  return authors.join(' + ') + (groups.length ? ` / ${groups.join(' ^ ')}` : '');
}
export function displayCredit(item) { return demozooByline(item?.demozoo) || item?.author || ''; }

export function validateMOD(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 1084) throw new Error('Unsupported or malformed file: not a 31-instrument ProTracker MOD.');
  const sig = String.fromCharCode(...bytes.slice(1080, 1084));
  if (!['M.K.', 'M!K!', 'M&K!', 'N.T.'].includes(sig)) throw new Error(`Unsupported MOD format (${sig.replace(/[^\x20-\x7e]/g, '?')}): only classic four-channel ProTracker modules are supported.`);
  const length = bytes[950];
  if (!length || length > 128) throw new Error('Malformed MOD: invalid song length.');
  // The original routine scans all 128 order slots when placing samples.
  let max = 0;
  for (let i = 0; i < 128; i++) max = Math.max(max, bytes[952 + i]);
  if (max > 127) throw new Error('Malformed MOD: invalid pattern number.');
  let size = 1084 + (max + 1) * 1024;
  for (let i = 0; i < 31; i++) {
    const p = 20 + i * 30;
    size += ((bytes[p+22] << 8) | bytes[p+23]) * 2;
    if (bytes[p+25] > 64 || bytes[p+24] > 15) throw new Error('Malformed MOD: invalid sample header.');
  }
  if (size > bytes.length) throw new Error('Malformed MOD: truncated patterns or samples.');
  if (bytes.length > 1024 * 1024) throw new Error('Unsupported MOD: file exceeds the replay engine limit.');
  return { length, patterns: max + 1 };
}

// Row transitions mirror PT-CIAPlay: E6x counters belong to channels, and
// speed/tempo changes are applied in channel order. Pattern delays repeat time,
// not the row's commands. Cap pathological non-repeating control flow.
export function songTimeline(bytes, sampleRate = 48000) {
  const { length } = validateMOD(bytes);
  let order = 0, row = 0, speed = 6, tempo = 125, seconds = 6 * 2.5 / 125;
  const starts = [0,0,0,0], counts = [0,0,0,0], seen = new Map();
  let reason = 'limit', rows = 0, loopStart = null;
  for (; rows < 200000 && seconds < 2700; rows++) {
    const key = `${order}:${row}:${speed}:${tempo}:${starts.join(',')}:${counts.join(',')}`;
    if (seen.has(key)) { reason = 'repeat'; loopStart = seen.get(key); break; }
    seen.set(key, seconds);
    const pattern = bytes[952 + order], base = 1084 + pattern * 1024 + row * 16;
    let jump = null, breakRow = 0, loopRow = null, delay = 0, end = false;
    for (let ch = 0; ch < 4; ch++) {
      const p = base + ch * 4, fx = bytes[p+2] & 15, arg = bytes[p+3];
      if (fx === 15) {
        if (arg === 0) end = true;
        else if (arg < 32) speed = arg;
        else tempo = arg;
      } else if (fx === 11) { jump = arg; breakRow = 0; }
      else if (fx === 13) { breakRow = (arg >> 4) * 10 + (arg & 15); if (breakRow > 63) breakRow = 0; if (jump === null) jump = order + 1; }
      else if (fx === 14 && (arg >> 4) === 6) {
        const n = arg & 15;
        if (!n) starts[ch] = row;
        else if (!counts[ch]) { counts[ch] = n; loopRow = starts[ch]; }
        else if (--counts[ch]) loopRow = starts[ch];
      } else if (fx === 14 && (arg >> 4) === 14) delay = arg & 15;
    }
    if (end) { reason = 'F00'; break; }
    seconds += speed * 2.5 / tempo * (1 + delay);
    if (jump !== null) { order = jump >= length ? 0 : jump; row = breakRow; }
    else if (loopRow !== null) row = loopRow;
    else if (++row === 64) { row = 0; order = (order + 1) % length; }
  }
  return { duration: seconds, frames: Math.ceil(seconds * sampleRate), reason, rows, loopStart };
}
