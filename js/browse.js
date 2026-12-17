// Alphabetical groups are a ShallowMOD view; they are never part of Modland paths.
export const BROWSE_ROOT = 'Protracker';
const collator = new Intl.Collator(undefined, {sensitivity: 'base'});
const EMPTY = Object.freeze({folders: Object.freeze([]), items: Object.freeze([])});

export function folderGroup(name) {
  const first = Array.from(String(name).trimStart().normalize('NFKD'))[0] || '';
  const letter = Array.from(first.toUpperCase())[0] || '';
  return /^[A-Z]$/.test(letter) ? letter : '#';
}

export function groupLabel(group) {
  return group === '#' ? '0–9 & other' : group;
}

// Index only the catalogue's real folders and keep each track in its actual parent.
export function createBrowseIndex(tracks) {
  const nodes = new Map();
  function node(path) {
    if (!nodes.has(path)) nodes.set(path, {children: new Set(), items: []});
    return nodes.get(path);
  }
  node(BROWSE_ROOT);
  for (const item of tracks) {
    const parts = item.path.split('/');
    if (parts[0] !== BROWSE_ROOT || parts.length < 3) continue;
    let parent = BROWSE_ROOT;
    for (let i = 1; i < parts.length - 1; i++) {
      node(parent).children.add(parts[i]);
      parent += '/' + parts[i];
    }
    node(parent).items.push(item);
  }
  const folders = new Map();
  for (const [path, entry] of nodes) {
    folders.set(path, {folders: [...entry.children].sort(collator.compare), items: entry.items});
  }
  const grouped = new Map();
  for (const name of folders.get(BROWSE_ROOT).folders) {
    const group = folderGroup(name);
    if (!grouped.has(group)) grouped.set(group, []);
    grouped.get(group).push(name);
  }
  const groups = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].filter(key => grouped.has(key))
    .map(key => ({key, label: groupLabel(key)}));
  return {
    groups,
    group: key => grouped.get(key) || EMPTY.folders,
    folder: path => folders.get(path) || EMPTY,
  };
}
