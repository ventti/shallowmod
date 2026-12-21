import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.self = globalThis;
const { artworkImage, artworkStyle, playlistArtStyle, artworkPng } = await import('../js/artwork.js');
const song = (path, author = '4-Mat') => ({path:`Protracker/${author}/${path}.mod`, author});
const svg = item => decodeURIComponent(artworkImage(item).slice(5, -2));
const parts = item => svg(item).split('<defs><linearGradient id="ink"');

test('rounded song sprites and composer plasma are stable and independently seeded', () => {
  const first = song('crosswind'), second = song('1989'), other = song('crosswind', 'Virgill');
  assert.equal(artworkImage(first), artworkImage({...first}));
  assert.equal(parts(first)[0], parts(second)[0], 'songs by a composer share the background');
  assert.notEqual(parts(first)[1], parts(second)[1], 'different songs have different motifs');
  assert.notEqual(parts(first)[0], parts(other)[0], 'composer backgrounds differ');
  assert.equal(parts(first)[1], parts({...first, author:'Virgill'})[1], 'the song path alone seeds the motif');
  assert.match(svg(first), /<radialGradient/);
  assert.match(svg(first), /<path d="M[^"Q]*Q/);
  assert.match(svg(first), /fill-rule="evenodd"/);
  assert.equal((svg(first).match(/<path d=/g) || []).length, 1);
  assert.doesNotMatch(svg(first), /crispEdges|mix-blend-mode|<filter/);

  const backgrounds = new Set(Array.from({length:100}, (_, i) => parts(song('one', `Composer ${i}`))[0]));
  const motifs = new Set(Array.from({length:100}, (_, i) => parts(song(`song ${i}`))[1]));
  assert.equal(backgrounds.size, 100);
  assert.equal(motifs.size, 100);
});

test('unknown composers stay neutral and input cannot become SVG markup', () => {
  const unknown = song('unknown', '<?>');
  assert.match(parts(unknown)[0], /fill="#1b2634"/);
  assert.doesNotMatch(parts(unknown)[0], /radialGradient/);
  assert.equal(parts({...unknown, author:''})[0], parts(unknown)[0]);
  const unsafe = {path:'a|b<script>alert(1)</script>', author:'c"/><script>alert(2)</script>'};
  assert.doesNotMatch(svg(unsafe), /<script|alert/);
  assert.notEqual(artworkImage({path:'a|b',author:'c'}), artworkImage({path:'a',author:'b|c'}));
  assert.match(artworkStyle(unsafe), /^background-image: url\(&quot;data:image\/svg\+xml,/);
});

test('playlist covers retain single, empty, and four distinct tune behavior', () => {
  assert.equal(playlistArtStyle({items:[]}), null);
  const items = ['one','two','one','three'].map(path => ({path}));
  assert.equal((playlistArtStyle({items}).match(/data:image\/svg\+xml/g) || []).length, 1);
  items.push({path:'four'}, {path:'five'});
  const mosaic = playlistArtStyle({items}, path => path === 'two' ? 'Virgill' : '4-Mat');
  assert.equal((mosaic.match(/data:image\/svg\+xml/g) || []).length, 4);
  assert.match(mosaic, /background-size: 50% 50%/);
  const urls = [...mosaic.matchAll(/data:image\/svg\+xml,([^&]+)/g)].map(m => decodeURIComponent(m[1]));
  assert.equal(new Set(urls).size, 4);
  assert.equal(urls[1], svg({path:'two',author:'Virgill'}).replace(/^data:image\/svg\+xml,/, ''));
});

test('media artwork is cached by song, composer and size', async t => {
  const originals = ['Image', 'document'].map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  t.after(() => ['Image','document'].forEach((key, i) => originals[i] ? Object.defineProperty(globalThis, key, originals[i]) : delete globalThis[key]));
  const images = [], canvases = [];
  globalThis.Image = class { constructor() { images.push(this); } };
  globalThis.document = {createElement:() => {
    const canvas = {getContext:()=>({drawImage(...args){canvas.drawn = args;}}), toDataURL:()=>`data:image/png;size=${canvas.width}`};
    canvases.push(canvas); return canvas;
  }};
  const first = song('media'), next = {...first, author:'Virgill'};
  const promise = artworkPng(first, 512);
  assert.equal(artworkPng({...first}, 512), promise);
  const second = artworkPng(next, 512), small = artworkPng(first, 44);
  assert.equal(images.length, 3);
  images.forEach(img => img.onload());
  assert.equal(await promise, 'data:image/png;size=512');
  assert.equal(await second, 'data:image/png;size=512');
  assert.equal(await small, 'data:image/png;size=44');
  assert.deepEqual(canvases.map(c => [c.width,c.height]), [[512,512],[512,512],[44,44]]);
  assert.equal(canvases[0].drawn[0].src, artworkImage(first).slice(5,-2));
  assert.notEqual(images[0].src, images[1].src);
});
