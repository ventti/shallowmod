// Deterministic covers: mirrored, rounded song sprites over a quiet plasma-like
// background shared by each composer's tunes. The colours still come from the
// same palette as their critter (composer-colors.js). Playlists use the same
// covers in a mosaic, and Media Session receives a PNG of the same SVG.

import "./pixelavatar.js";   // sets self.PixelAvatar, for its seeded random numbers
import { composerColors, composerName } from "./composer-colors.js";

const COLORS = ["#a99cff", "#5ee0c0", "#ec81d1", "#b8e986", "#7dd3fc", "#8ea5ff"];
// The motif occupies about the same part of the cover as the former sprites.
export const CONTENT = 0.45;
const SIZE = 100;
// Keep the original PixelAvatar grid and palette selection, including its
// song-seeded mirrored shapes; only the rendering of the cells changes.
const SPRITE = {
  cols: 8, rows: 8, mirror: "x", symmetry: "full", colors: 1, density: 0.5, pixelAspect: 1,
  size: 44, color: COLORS, slide: "auto", slideMode: "pixels", slideOpacity: 1, slideBlend: "overlay",
};
const number = (value) => +value.toFixed(2);

// A few overlapping, feathered pools suggest plasma without a filter or an
// animation. Their positions depend only on the composer, not the song, and
// their colours stay within the same dark range as the original gradient.
function background(credit) {
  const name = credit && composerName(credit);
  const { light, dark } = composerColors(name);
  if (light === dark) return `<rect width="100" height="100" fill="${dark}"/>`;
  const rand = self.PixelAvatar.rng(`cover-plasma:${name}`);
  let defs = `<linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${light}"/><stop offset="1" stop-color="${dark}"/></linearGradient>`;
  let pools = '';
  for (let i = 0; i < 3; i++) {
    const cx = number(10 + rand() * 80), cy = number(10 + rand() * 80);
    const r = number(65 + rand() * 45);
    // Alternating light and dark pools creates softly curved, overlapping bands.
    const color = i === 1 ? dark : light;
    defs += `<radialGradient id="p${i}" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${cy}" r="${r}">` +
      `<stop stop-color="${color}" stop-opacity=".65"/><stop offset=".28" stop-color="${color}" stop-opacity=".05"/>` +
      `<stop offset=".55" stop-color="${color}" stop-opacity=".38"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>`;
    pools += `<rect width="100" height="100" fill="url(#p${i})"/>`;
  }
  return `<defs>${defs}</defs><rect width="100" height="100" fill="url(#base)"/>${pools}`;
}

// Trace the original filled cells at their midpoints, then round each turn
// with a quadratic curve. Ambiguous diagonal contacts stay separate, just as
// cells touching only at a corner did in the pixel sprite. The resulting
// closed contours retain holes and the exact horizontal mirroring.
function roundedContours(cells) {
  const segments = [[], [[3,0]], [[0,1]], [[3,1]], [[1,2]], [[3,0],[1,2]], [[0,2]], [[3,2]],
    [[2,3]], [[0,2]], [[0,1],[2,3]], [[1,2]], [[3,1]], [[0,1]], [[3,0]], []];
  const links = new Map();
  const connect = (a, b) => {
    if (!links.has(a)) links.set(a, []);
    if (!links.has(b)) links.set(b, []);
    links.get(a).push(b); links.get(b).push(a);
  };
  const filled = (x, y) => cells[y]?.[x] ? 1 : 0;
  for (let y = -1; y < 8; y++) for (let x = -1; x < 8; x++) {
    const mask = filled(x,y) | filled(x+1,y) << 1 | filled(x+1,y+1) << 2 | filled(x,y+1) << 3;
    // Double the coordinates to keep edge midpoints exact integers.
    const points = [[2*x+1,2*y], [2*x+2,2*y+1], [2*x+1,2*y+2], [2*x,2*y+1]].map(p => p.join(','));
    for (const [a,b] of segments[mask]) connect(points[a], points[b]);
  }
  const cell = SIZE * CONTENT / 8, offset = (SIZE - SIZE * CONTENT) / 2;
  const point = (key) => key.split(',').map(v => offset + (+v / 2 + .5) * cell);
  const pair = (p) => `${number(p[0])} ${number(p[1])}`;
  const midpoint = (a,b) => [(a[0]+b[0])/2, (a[1]+b[1])/2];
  const seen = new Set();
  let contours = '';
  for (const start of links.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let previous = null, current = start;
    do {
      seen.add(current); loop.push(point(current));
      const next = links.get(current).find(key => key !== previous);
      previous = current; current = next;
    } while (current !== start);
    contours += `M${pair(midpoint(loop.at(-1),loop[0]))}`;
    for (let i = 0; i < loop.length; i++) contours += `Q${pair(loop[i])} ${pair(midpoint(loop[i],loop[(i+1)%loop.length]))}`;
    contours += 'Z';
  }
  return contours;
}

function motif(path) {
  const { cells, palette } = self.PixelAvatar.grid(path, SPRITE);
  const rand = self.PixelAvatar.rng(`cover-ink:${path}`);
  const first = COLORS.indexOf(palette[0]);
  const second = (first + 1 + Math.floor(rand() * (COLORS.length - 1))) % COLORS.length;
  const offset = (SIZE - SIZE * CONTENT) / 2;
  return `<defs><linearGradient id="ink" gradientUnits="userSpaceOnUse" x1="${number(offset)}" y1="${number(offset)}" x2="${number(SIZE - offset)}" y2="${number(SIZE - offset)}">` +
    `<stop stop-color="${palette[0]}"/><stop offset="1" stop-color="${COLORS[second]}"/></linearGradient></defs>` +
    `<path d="${roundedContours(cells)}" fill="url(#ink)" fill-rule="evenodd"/>`;
}

const urlCache = new Map();

// A tune's Modland composer folder determines its background.
function svgUrl(path, author) {
  const key = JSON.stringify([path, author ?? ""]);
  if (!urlCache.has(key)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">${background(author)}${motif(path)}</svg>`;
    urlCache.set(key, `data:image/svg+xml,${encodeURIComponent(svg)}`);
  }
  return urlCache.get(key);
}

const cssUrl = (path, author) => `url(&quot;${svgUrl(path, author)}&quot;)`;

// A CSS background-image value.
export const artworkImage = (item) => `url("${svgUrl(item.path, item.author)}")`;

// For a style="" attribute in markup.
export const artworkStyle = (item) => `background-image: ${cssUrl(item.path, item.author)}`;

// The first four distinct tunes' covers in a 2x2 mosaic; with fewer, the first
// cover alone. Null for an empty playlist. Playlist items keep only paths, so
// `authorOf(path)` gives each tune's credit.
export function playlistArtStyle(playlist, authorOf = () => null) {
  const paths = [...new Set(playlist.items.map((i) => i.path))];
  if (!paths.length) return null;
  const url = (path) => cssUrl(path, authorOf(path));
  if (paths.length < 4) return `background-image: ${url(paths[0])}`;
  return `background-image: ${paths.slice(0, 4).map(url).join(", ")}; ` +
    "background-position: 0 0, 100% 0, 0 100%, 100% 100%; background-size: 50% 50%";
}

// A PNG for the Media Session, which can't rely on SVG artwork.
const pngCache = new Map();

export function artworkPng(item, size) {
  const key = JSON.stringify([item.path, item.author ?? "", size]);
  if (!pngCache.has(key)) pngCache.set(key, new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const g = canvas.getContext("2d");
      g.drawImage(img, 0, 0, size, size);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = reject;
    img.src = svgUrl(item.path, item.author);
  }));
  return pngCache.get(key);
}
