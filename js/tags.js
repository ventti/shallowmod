// Read-only music tags, using ShallowSID's tag-chip navigation. Competition
// results are browsed separately as historical charts.
export function formatRanking(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return text;
  const lastTwo = Number(text.slice(-2)), last = Number(text.slice(-1));
  const suffix = lastTwo >= 11 && lastTwo <= 13 ? 'th' : ({1:'st',2:'nd',3:'rd'}[last] || 'th');
  return text + suffix;
}

export function trackTags(item) {
  const genre = item?.modarchive?.genre;
  return genre ? [{id:`genre:${genre}`, label:genre, group:'Mod Archive genres'}] : [];
}

export function createTagIndex(tracks) {
  const index = new Map();
  for (const item of tracks) for (const tag of trackTags(item)) {
    if (!index.has(tag.id)) index.set(tag.id, {...tag, items:[]});
    index.get(tag.id).items.push(item);
  }
  return index;
}
