import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = p => readFile(new URL('../'+p,import.meta.url));
const text = async p => (await read(p)).toString();
test('install icons use the shared silhouette and expected formats', async()=>{
  const manifest=JSON.parse(await text('manifest.webmanifest'));
  assert.equal(manifest.name,'ShallowMOD');assert.equal(manifest.start_url,'./');assert.equal(manifest.scope,'./');
  assert.deepEqual(manifest.icons.map(i=>[i.src,i.sizes,i.purpose]),[
    ['icons/icon-192.png','192x192','any'],['icons/icon-512.png','512x512','any'],['icons/icon-maskable-512.png','512x512','maskable']
  ]);
  const mark=(await text('icons/shallowmod.svg')).match(/<path\b[^>]*\/>/)[0];
  for(const svg of ['icons/app-icon.svg','favicon.svg']){
    const icon=await text(svg);assert(icon.includes(mark),'icon must keep the shared logo shape');assert(icon.includes('fill="#263443"'),'icon background matches the app surface');
    for(const color of ['#f34f5e','#f59142','#f6d04d','#70c86b','#43bbc4','#5186d8','#a36fcd'])assert(icon.includes(color));
  }
  for(const [file,size] of [['icons/icon-192.png',192],['icons/icon-512.png',512],['icons/icon-maskable-512.png',512],['icons/apple-touch-icon.png',180]]){
    const png=await read(file);assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');assert.equal(png.readUInt32BE(16),size);assert.equal(png.readUInt32BE(20),size);
  }
  const ico=await read('favicon.ico');assert.equal(ico.readUInt16LE(2),1);assert.equal(ico.readUInt16LE(4),3);
});
