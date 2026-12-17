import test from 'node:test';
import assert from 'node:assert/strict';
import {BROWSE_ROOT, createBrowseIndex, folderGroup, groupLabel} from '../js/browse.js';

const item = path => ({path});

test('assigns names to clear alphabetical or other groups', () => {
  for (const [name,expected] of [['4-Mat','#'],['_unknown','#'],['!abc','#'],['aName','A'],[' ÁName','A'],['ßeta','S'],['Žone','Z'],['漢字','#'],['','#']]) {
    assert.equal(folderGroup(name),expected,name);
  }
  assert.equal(groupLabel('#'),'0–9 & other');
  assert.equal(groupLabel('A'),'A');
});

test('synthetic groups contain every real top-level folder exactly once', () => {
  const tracks=['Protracker/4-Mat/a.mod','Protracker/_unknown/a.mod','Protracker/A/a.mod','Protracker/Álva/a.mod','Protracker/alice/b.mod','Protracker/Zeus/a.mod'].map(item);
  const index=createBrowseIndex(tracks);
  assert.deepEqual(index.groups.map(g=>g.key),['#','A','Z']);
  assert.deepEqual(new Set(index.group('#')),new Set(['4-Mat','_unknown']));
  assert.deepEqual(new Set(index.group('A')),new Set(['A','Álva','alice']));
  assert.equal(index.group('Z')[0],'Zeus');
  assert.equal(index.group('Q').length,0);
  const all=index.groups.flatMap(g=>index.group(g.key));
  assert.equal(all.length,new Set(all).size);
  assert.deepEqual(new Set(all),new Set(tracks.map(t=>t.path.split('/')[1])));
});

test('real folder paths and nested tracks never acquire a synthetic group', () => {
  const solo=item('Protracker/Ache/solo.mod');
  const collab=item('Protracker/Ache/coop-Nrg/collab.mod');
  const collision=item('Protracker/A/song.mod');
  const index=createBrowseIndex([solo,collab,collision]);
  assert.deepEqual(index.folder(BROWSE_ROOT).folders,['A','Ache']);
  assert.deepEqual(index.folder('Protracker/Ache').folders,['coop-Nrg']);
  assert.deepEqual(index.folder('Protracker/Ache').items,[solo]);
  assert.deepEqual(index.folder('Protracker/Ache/coop-Nrg').items,[collab]);
  assert.deepEqual(index.folder('Protracker/A').items,[collision]);
  assert.deepEqual(index.folder('Protracker/A/Ache').items,[]);
  assert.deepEqual(index.folder('Protracker/missing').folders,[]);
});
