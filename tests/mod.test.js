import {test} from 'node:test';
import assert from 'node:assert/strict';
import {archiveURL,metadata,demozooByline,displayCredit,validateMOD,songTimeline} from '../js/mod.js';
function mod() { const b = new Uint8Array(1084+1024); b.set([77,46,75,46],1080); b[950]=1; return b; }
function effect(b,row,ch,fx,arg) { const p=1084+row*16+ch*4; b[p+2]=fx; b[p+3]=arg; }
test('encodes path segments independently', () => { assert.equal(archiveURL('Protracker/4-Mat/06-11-90 crosswind.mod'), 'https://modland.com/pub/modules/Protracker/4-Mat/06-11-90%20crosswind.mod'); assert.match(archiveURL('Protracker/A #&/x%?.mod'),/A%20%23%26\/x%25%3F.mod$/); assert.throws(()=>archiveURL('Protracker/../bad.mod')); assert.equal(metadata('Protracker/4-Mat/a.mod').author,'4-Mat'); });
test('prefers Demozoo titles and uses only explicit release bylines', () => {
  const path='Protracker/Captain/broken dreams.mod';
  const item=metadata(path,123,{id:6769,title:'  Broken Dreams  ',authors:['Captain'],groups:['Frantic'],date:'1993-07-31'});
  assert.equal(item.title,'Broken Dreams');assert.equal(item.author,'Captain');assert.equal(item.dir,'Protracker/Captain');
  assert.equal(displayCredit(item),'Captain / Frantic');
  assert.equal(demozooByline({authors:['Alice','Bob'],groups:['Image','Other']}),'Alice + Bob / Image ^ Other');
  assert.equal(demozooByline({authors:['Alice'],groups:[]}), 'Alice');
  assert.equal(demozooByline({authors:[],groups:['Image']}),'');
  assert.equal(displayCredit(metadata(path,0,{id:1,title:'',authors:[],groups:['Image']})),'Captain');
  assert.equal(metadata(path,0,{id:1,title:'  ',authors:[],groups:[]}).title,'broken dreams');
  assert.equal(metadata(path,0,{id:0,title:'Ignored',authors:['Wrong'],groups:['Wrong']}).title,'broken dreams');
  assert.equal(displayCredit(metadata(path)),'Captain');
});
test('rejects unsupported and malformed modules', () => { assert.throws(()=>validateMOD(new Uint8Array(20)),/malformed/); const b=mod(); b.set([56,67,72,78],1080); assert.throws(()=>validateMOD(b),/Unsupported/); const c=mod(); c[43]=255; assert.throws(()=>validateMOD(c),/truncated/); });
test('ends at F00 and applies tempo/speed changes', () => { const b=mod(); effect(b,0,0,15,3); effect(b,1,0,15,150); effect(b,2,0,15,0); const t=songTimeline(b); assert.equal(t.reason,'F00'); assert.ok(Math.abs(t.duration-(.12+.06+.05))<1e-10); });
test('finite pattern loops complete before a repeated state', () => { const b=mod(); effect(b,0,0,14,0x60); effect(b,1,0,14,0x62); effect(b,2,0,15,0); const t=songTimeline(b); assert.equal(t.reason,'F00'); assert.equal(t.rows,6); assert.ok(Math.abs(t.duration-(.12+6*.12))<1e-10); });
test('natural song wrap stops at repeated order and row', () => { const t=songTimeline(mod()); assert.equal(t.reason,'repeat'); assert.equal(t.rows,64); });
test('records a loop after the intro and includes tempo in the repeated state', () => {
  const b=mod(); effect(b,0,0,15,3); effect(b,2,0,11,0); effect(b,2,1,13,1);
  const t=songTimeline(b); assert.equal(t.reason,'repeat'); assert.ok(Math.abs(t.loopStart-.18)<1e-10); assert.ok(Math.abs(t.duration-.30)<1e-10);
  const c=mod(); effect(c,0,0,15,3); effect(c,1,0,11,0);
  const changed=songTimeline(c); assert.equal(changed.reason,'repeat'); assert.ok(Math.abs(changed.loopStart-.18)<1e-10); assert.ok(Math.abs(changed.duration-.30)<1e-10);
});
test('pattern delay extends row without re-triggering it', () => { const b=mod(); effect(b,0,0,14,0xe2); effect(b,1,0,15,0); assert.ok(Math.abs(songTimeline(b).duration-(.12+.36))<1e-10); });

test('local M3U playlists round-trip encoded Modland paths', async () => {
  const {parsePlaylist,formatPlaylist}=await import('../js/playlist-format.js');
  const item={path:'Protracker/A #&/x%?.mod',title:'x%?'};
  const text=formatPlaylist([item]);
  assert.match(text,/A%20%23%26\/x%25%3F\.mod/);
  assert.deepEqual(parsePlaylist(text,path=>path===item.path),{paths:[item.path],skipped:0});
  const mixed=`#EXTM3U\n${item.path}\n${item.path}\nhttps://example.com/pub/modules/Protracker/A/a.mod\nProtracker/../bad.mod\n`;
  assert.deepEqual(parsePlaylist(mixed,path=>path===item.path),{paths:[item.path],skipped:2});
});
