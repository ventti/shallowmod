// Explicit equivalents for Mod Archive categories. Specific categories without
// a ShallowSID equivalent get their own editable tag; unrelated uses are not
// inferred (for example, Demo Style does not imply a Demo Soundtrack).
const GENRES = new Map(Object.entries({
  'Chiptune':'chiptune', 'Funk':'funk', 'Ballad':'ballad',
  'Electronic - Techno':'techno', 'Electronic - Ambient':'ambient',
  'Electronic - Drum & Bass':'drum-and-bass', 'Electronic - House':'house',
  'Electronic - Hardcore':'hardcore', 'Electronic - Industrial':'industrial',
  'Electronic - Jungle':'jungle', 'Electronic - Gabber':'gabber',
  'Electronic - Minimal':'minimalistic', 'Electronic - Dance':'dance',
  'Electronic - Rave':'rave', 'Electronic - Breakbeat':'breakbeat',
  'Electronic - Progressive':'progressive-electronic', 'Electronic - IDM':'idm',
  'Electronic (general)':'electronic', 'Electronic - Other':'electronic',
  'Pop (general)':'pop', 'Pop - Synth':'synthpop', 'Pop - Soft':'soft-pop',
  'Rock (general)':'rock', 'Rock - Soft':'soft-rock', 'Rock - Hard':'hard-rock',
  'Metal (general)':'metal', 'Metal - Extreme':'extreme-metal',
  'Trance (general)':'trance', 'Trance - Acid':'acid-trance',
  'Trance - Dream':'dream-trance', 'Trance - Hard':'hard-trance',
  'Trance - Goa':'goa-trance', 'Trance - Tribal':'tribal-trance',
  'Trance - Progressive':'progressive-trance',
  'Jazz (general)':'jazz', 'Jazz - Acid':'acid-jazz', 'Jazz - Modern':'modern-jazz',
  'Experimental':'experimental', 'Alternative':'alternative', 'Disco':'disco',
  'Folk':'folk', 'Reggae':'reggae', 'Classical':'classical', 'Blues':'blues',
  'Country':'country', 'Christmas':'christmas', 'Hip-Hop':'hip-hop',
  'Fusion':'fusion', 'World - Latin':'latin', 'R & B':'rnb', 'Soul':'soul',
  'One Hour Compo':'compotune',
  'Demo Style':'demo-style', 'Video Game':'video-game', 'Comedy':'comedy',
  'Easy Listening':'easy-listening', 'Piano':'piano', 'Chillout':'chillout',
  'Fantasy':'fantasy', 'Soundtrack':'soundtrack', 'Orchestral':'orchestral',
  'World':'world', 'New Age':'new-age', 'Vocal Montage':'vocal-montage',
  'Grunge':'grunge', 'Swing':'swing', 'Halloween':'halloween', 'Gothic':'gothic',
  'Medieval':'medieval', 'Spiritual':'spiritual', 'Big Band':'big-band',
  'Bluegrass':'bluegrass', 'Ska':'ska'
}));

// A newly published, uniquely named tag also matches an identical archive
// category. Ambiguous labels and unknown future categories retain their names.
const labelsByVocab = new WeakMap();
function labelKey(label) { return String(label ?? '').trim().replace(/\s+/g,' ').toLowerCase(); }
function labels(vocab) {
  if (!labelsByVocab.has(vocab)) {
    const out = new Map();
    for (const tag of vocab.byId.values()) {
      const key = labelKey(tag.label);
      out.set(key, out.has(key) ? null : tag.id);
    }
    labelsByVocab.set(vocab, out);
  }
  return labelsByVocab.get(vocab);
}
export function importedTagIds(item, vocab = null) {
  const genre = item?.modarchive?.genre;
  if (!genre) return [];
  const explicit = GENRES.get(genre);
  const id = explicit && (!vocab || vocab.byId.has(explicit)) ? explicit : vocab && labels(vocab).get(labelKey(genre));
  return id ? [id] : [];
}

// Legacy edits are whole-set overrides. New edits have separate additions and
// removals, allowing later archive updates without undoing curator decisions.
export function effectiveTagIds(item, service) {
  const source = importedTagIds(item, service.vocab);
  const edit = service.songEdit(item?.path, 0);
  if (!edit) return source;
  if (edit.removed === null) return edit.tags;
  const removed = new Set(edit.removed);
  return [...new Set([...edit.tags, ...source.filter(id => !removed.has(id))])];
}

// Convert a draft into additions and explicit removals without copying an
// unchanged source tag into curation. Preserve legacy edits on first change.
export function curatedTagEdit(item, service, saved, draft) {
  const source = importedTagIds(item, service.vocab);
  const edit = service.songEdit(item.path, 0);
  const added = new Set(edit?.tags ?? []);
  const removed = new Set(edit?.removed ?? []);
  if (edit && edit.removed === null) for (const id of source) if (!saved.has(id)) removed.add(id);
  for (const id of new Set([...saved, ...draft])) {
    if (saved.has(id) === draft.has(id)) continue;
    if (draft.has(id)) {
      removed.delete(id);
      if (!source.includes(id)) added.add(id);
    } else {
      added.delete(id);
      if (source.includes(id)) removed.add(id);
    }
  }
  return {tags:[...added], removed:[...removed]};
}
export function formatRanking(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return text;
  const lastTwo = Number(text.slice(-2)), last = Number(text.slice(-1));
  const suffix = lastTwo >= 11 && lastTwo <= 13 ? 'th' : ({1:'st',2:'nd',3:'rd'}[last] || 'th');
  return text + suffix;
}

export function trackTags(item, service = null) {
  const genre = item?.modarchive?.genre, tags = [];
  const mapped = service ? importedTagIds(item, service.vocab) : [];
  if (service) {
    for (const id of effectiveTagIds(item, service)) {
      const tag = service.vocab.byId.get(id);
      if (tag) tags.push({...tag, id:`tag:${id}`, ...(mapped.includes(id) && genre !== tag.label ? {aliases:[genre]} : {})});
    }
  }
  // Unmatched source labels remain browseable with the other styles, without
  // inventing a vocabulary ID or an editable tag.
  if (genre && !mapped.length) tags.push({id:`genre:${genre}`, label:genre, group:'Style'});
  if (Number.isSafeInteger(item?.size) && item.size > 350 * 1024) tags.push({id:'size:over-350kb', label:'>350kB', group:'File size', description:'These modules may be too large to play on an A500 with a 512kB RAM expansion.'});
  return tags;
}

export function createTagIndex(tracks, service = null) {
  const index = new Map();
  for (const item of tracks) for (const tag of trackTags(item, service)) {
    if (!index.has(tag.id)) index.set(tag.id, {...tag, aliases:new Set(), items:[]});
    const entry = index.get(tag.id);
    for (const alias of tag.aliases ?? []) entry.aliases.add(alias);
    entry.items.push(item);
  }
  if (service) for (const tag of service.vocab.byId.values()) {
    const id = `tag:${tag.id}`;
    if (!index.has(id)) index.set(id, {...tag, id, items:[]});
  }
  return index;
}
