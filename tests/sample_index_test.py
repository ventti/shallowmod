import copy
import gzip
import importlib.util
import json
import sqlite3
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
import sample_index
import mod_metadata
import build_site


class SampleIndexTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name);self.root=self.base/'source';self.root.mkdir()
        for name in build_site.FILES:
            p=self.root/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(b'asset')
        for name,ext in build_site.DIRECTORIES.items():
            p=self.root/name;p.mkdir(exist_ok=True);(p/('asset'+ext)).write_text('asset')
        self.a='Protracker/A/a.mod';self.b='Protracker/B/b.mod'
        self.index=self.base/'index.json';self.index.write_text(json.dumps({'source':build_site.SOURCE,'tracks':[[self.a,100],[self.b,200]]}))
        self.sums=self.base/'sums.zip'
        with zipfile.ZipFile(self.sums,'w') as z:z.writestr('allmods_md5.txt',f'{"a"*32} {self.a}\n{"b"*32} {self.b}\n')
        self.sample=self.base/'samples.json.gz'
        self.output=self.base/'site'
        self.data={'version':1,'format':sample_index.FORMAT,'coverage':{'parsed':1,'missing':1},'hashes':['f'*64],
                   'songs':[[self.a,100,'a'*32,'historic message',[0]]],'skipped':[]}
        sample_index.write_index(self.data,self.sample)

    def stage(self,**kwargs):
        return build_site.build_site(self.root,self.output,self.index,sample_index=self.sample,sample_checksums=self.sums,**kwargs)

    def test_partial_requires_opt_in_and_staging_is_explicit(self):
        self.output.mkdir();(self.output/'old').write_text('keep')
        with self.assertRaisesRegex(ValueError,'incomplete'):self.stage()
        self.assertEqual((self.output/'old').read_text(),'keep')
        self.stage(allow_partial_samples=True)
        self.assertEqual(json.loads((self.output/'data/sample-index.json').read_text()),self.data)
        self.assertEqual(json.loads((self.output/'data/index.json').read_text())['sample_index'],{'version':1})
        self.assertNotIn('sample_index',json.loads(self.index.read_text()))
        self.assertNotIn('./data/sample-index.json',Path('service-worker.js').read_text())
        labels=json.loads((self.output/'data/sample-label-index.json').read_text())
        self.assertEqual(labels['songs'],[[self.a,'historic message']])
        self.assertNotIn('hashes',labels)
        self.assertEqual(labels['coverage'],self.data['coverage'])
        self.assertNotIn('./data/sample-label-index.json',Path('service-worker.js').read_text())
        build_site.build_site(self.root,self.output,self.index)
        self.assertFalse((self.output/'data/sample-index.json').exists())
        self.assertFalse((self.output/'data/sample-label-index.json').exists())

    def test_changed_checksums_coverage_and_hashes_rejected_before_removal(self):
        self.output.mkdir();(self.output/'old').write_text('keep')
        corruptions=[lambda d:d['songs'][0].__setitem__(2,'0'*32),
                     lambda d:d['coverage'].__setitem__('missing',0),
                     lambda d:d['songs'][0][4].append(1),
                     lambda d:d['songs'][0][4].append(0),
                     lambda d:d['songs'].append(d['songs'][0]),
                     lambda d:d['hashes'].append('bad')]
        for corrupt in corruptions:
            data=copy.deepcopy(self.data);corrupt(data);sample_index.write_index(data,self.sample)
            with self.subTest(data=data),self.assertRaises(ValueError):self.stage(allow_partial_samples=True)
            self.assertEqual((self.output/'old').read_text(),'keep')

    def test_marker_prevents_accidentally_dropping_the_index(self):
        doc=json.loads(self.index.read_text());doc['sample_index']={'version':1};self.index.write_text(json.dumps(doc))
        self.output.mkdir();(self.output/'old').write_text('keep')
        with self.assertRaisesRegex(ValueError,'requires its static sample index'):
            build_site.build_site(self.root,self.output,self.index)
        self.assertEqual((self.output/'old').read_text(),'keep')
        self.stage(allow_partial_samples=True)


    def test_slot_export_preserves_slot_numbers_lengths_and_duplicates(self):
        db=sqlite3.connect(':memory:');self.addCleanup(db.close);db.executescript(mod_metadata.SCHEMA)
        db.execute("INSERT INTO songs(id,path,size,expected_md5,status,sample_text) VALUES(1,?,?,?,'parsed','message')",(self.a,100,'a'*32))
        digest=bytes.fromhex('f'*64)
        db.executemany('INSERT INTO samples VALUES (?,?,?,?,?,?,?,?,?)',[(1,1,'first',4,0,64,0,0,digest),(1,3,'same',4,0,64,0,0,digest),(1,4,'text',0,0,0,0,0,None)])
        db.commit();data=sample_index.make_index(db,allow_partial=True)
        self.assertEqual(data['version'],2)
        self.assertEqual(data['songs'][0][4:],[ [0], [0,0,4,2,0,4] ])
        sample_index.validate_index(data,{self.a:100},{self.a:'a'*32})

    def test_validate_slot_data_and_legacy_migration(self):
        data=copy.deepcopy(self.data);data['version']=2;data['songs'][0].append([0,0,4,2,0,4])
        catalogue={self.a:100,self.b:200};sums={self.a:'a'*32,self.b:'b'*32}
        sample_index.validate_index(data,catalogue,sums,allow_partial=True)
        data['songs'][0][5]=None
        sample_index.validate_index(data,catalogue,sums,allow_partial=True)
        corruptions=[[0,0,4,0,0,4],[31,0,4],[0,1,4],[0,0,3],[0,0],[True,0,4],[]]
        for slots in corruptions:
            data['songs'][0][5]=slots
            with self.subTest(slots=slots),self.assertRaises(ValueError):sample_index.validate_index(data,catalogue,sums,allow_partial=True)
        data['songs'][0][5]=None;data['upgrade_deferred']=[[self.a,'a'*32]]
        sample_index.validate_index(data,catalogue,sums,allow_partial=True)
        data['upgrade_deferred']=[[self.a,'b'*32]]
        with self.assertRaises(ValueError):sample_index.validate_index(data,catalogue,sums,allow_partial=True)


    def test_status_index_counts_songs_not_duplicate_slots_and_includes_legacy_matches(self):
        data={'version':2,'format':sample_index.FORMAT,'hashes':['a'*64,'b'*64],
              'songs':[[self.a,100,'a'*32,'different names',[0,1],[0,0,4,1,1,6,2,0,4]],
                       [self.b,200,'b'*32,'legacy name',[0],None]],'skipped':[],
              'coverage':{'parsed':2}}
        sample_index.validate_index(data,{self.a:100,self.b:200},{self.a:'a'*32,self.b:'b'*32})
        status=sample_index.make_status_index(data)
        self.assertEqual(status,{'version':1,'format':'shallowmod-sample-status',
                                 'songs':[[self.a,[0,4,1,1,6,0,2,4,1]]]})
        data['songs'].pop();data['coverage']={'parsed':1}
        self.assertEqual(sample_index.make_status_index(data)['songs'][0][1],[0,4,0,1,6,0,2,4,0])

    def test_status_index_is_staged_only_with_sample_data(self):
        self.stage(allow_partial_samples=True)
        status=json.loads((self.output/'data/sample-status.json').read_text())
        self.assertEqual(status['songs'],[])  # v1 cannot safely identify slots
        build_site.build_site(self.root,self.output,self.index)
        self.assertFalse((self.output/'data/sample-status.json').exists())

    def test_no_checksum_manifest_is_an_error(self):
        with self.assertRaisesRegex(ValueError,'checksum manifest'):
            build_site.build_site(self.root,self.output,self.index,sample_index=self.sample,allow_partial_samples=True)



class SampleChunksTest(unittest.TestCase):
    def test_chunks_are_stable_independent_and_match_published_digests(self):
        import hashlib
        import sample_chunks
        paths=['Protracker/A/a.mod','Protracker/B/b.mod','Protracker/C/café.mod']
        self.assertEqual(sample_chunks.bucket('Protracker/C/café.mod'), '81')
        self.assertEqual(len({sample_chunks.bucket(p) for p in paths}),3)
        data={'version':2,'format':sample_index.FORMAT,'coverage':{'parsed':3},'hashes':['a'*64,'b'*64],
              'songs':[[paths[0],4,'0'*32,'first',[0],[0,0,4]],
                       [paths[1],4,'1'*32,'second',[1],[0,1,4]],
                       [paths[2],4,'2'*32,'third',[0,1],[0,0,4,1,1,4]]], 'skipped':[]}
        full=sample_chunks.json_bytes(data);manifest,files=sample_chunks.make_chunks(data,full)
        self.assertEqual(manifest['full'],hashlib.sha256(full).hexdigest())
        for name,content in files.items():
            key,digest=name[:-5].split('-')
            self.assertEqual(hashlib.sha256(content).hexdigest(),digest)
            self.assertEqual(manifest['shards'][key],digest)
        changed=copy.deepcopy(data);changed['songs'][0][3]='updated'
        new_manifest,new_files=sample_chunks.make_chunks(changed,sample_chunks.json_bytes(changed))
        differences=[key for key in manifest['shards'] if manifest['shards'][key]!=new_manifest['shards'][key]]
        self.assertEqual(differences,[sample_chunks.bucket(paths[0])])
        self.assertEqual(len(new_files),3)

    def test_python_and_browser_partition_the_same_unicode_data(self):
        import sample_chunks
        import subprocess
        data={'version':2,'format':sample_index.FORMAT,'coverage':{'parsed':2},'hashes':['a'*64,'b'*64],
              'songs':[['Protracker/C/café.mod',4,'0'*32,'line\nname',[1,0],[0,1,4,1,0,6]],
                       ['Protracker/A/old.mod',6,'1'*32,'legacy',[0],None]],'skipped':[]}
        _,files=sample_chunks.make_chunks(data,sample_chunks.json_bytes(data))
        script="import {partitionSamples} from './js/sample-store.js'; let s='';for await(const c of process.stdin)s+=c;console.log(JSON.stringify(partitionSamples(JSON.parse(s))));"
        result=subprocess.run(['node','--input-type=module','-e',script],input=json.dumps(data,ensure_ascii=False),text=True,capture_output=True,check=True)
        browser=json.loads(result.stdout)
        self.assertEqual({name[:2]:json.loads(body) for name,body in files.items()},browser)

    def test_label_chunks_exclude_fingerprints_and_change_only_for_labels(self):
        import hashlib
        import sample_chunks
        paths=['Protracker/A/a.mod','Protracker/B/b.mod','Protracker/C/café.mod']
        data={'version':2,'format':sample_index.FORMAT,'coverage':{'parsed':3},'hashes':['a'*64,'b'*64],
              'songs':[[paths[0],4,'0'*32,'first',[0],[0,0,4]],
                       [paths[1],4,'1'*32,'second',[1],[0,1,4]],
                       [paths[2],4,'2'*32,'third',[0,1],[0,0,4,1,1,4]]], 'skipped':[]}
        full,manifest,files=sample_chunks.make_label_chunks(data)
        labels=json.loads(full)
        self.assertEqual(labels['songs'],[[paths[0],'first'],[paths[1],'second'],[paths[2],'third']])
        self.assertNotIn(b'a'*64,full)
        self.assertEqual(hashlib.sha256(full).hexdigest(),manifest['full'])
        for name,body in files.items():
            self.assertEqual(hashlib.sha256(body).hexdigest(),name[3:-5])
        changed=copy.deepcopy(data);changed['hashes'][0]='c'*64
        self.assertEqual(sample_chunks.make_label_chunks(changed),(full,manifest,files))
        changed['songs'][0][3]='new label'
        _,updated,_=sample_chunks.make_label_chunks(changed)
        self.assertEqual([k for k in manifest['shards'] if manifest['shards'][k]!=updated['shards'][k]],
                         [sample_chunks.bucket(paths[0])])

    def test_python_and_browser_partition_labels_identically(self):
        import sample_chunks
        import subprocess
        data={'version':1,'format':sample_index.FORMAT,'coverage':{'parsed':2},'hashes':['a'*64],
              'songs':[['Protracker/C/café.mod',4,'0'*32,'line\nname',[0]],
                       ['Protracker/A/old.mod',6,'1'*32,'legacy',[0]]],'skipped':[]}
        full,_,files=sample_chunks.make_label_chunks(data)
        script="import {partitionLabels} from './js/sample-store.js'; let s='';for await(const c of process.stdin)s+=c;console.log(JSON.stringify(partitionLabels(JSON.parse(s))));"
        result=subprocess.run(['node','--input-type=module','-e',script],input=full.decode(),text=True,capture_output=True,check=True)
        self.assertEqual({name[:2]:json.loads(body) for name,body in files.items()},json.loads(result.stdout))

    def test_legacy_rows_become_searchable_version_two_chunks(self):
        import sample_chunks
        path='Protracker/A/a.mod'
        data={'version':1,'format':sample_index.FORMAT,'coverage':{'parsed':1},'hashes':['f'*64],
              'songs':[[path,5,'0'*32,'message',[0]]], 'skipped':[]}
        _,files=sample_chunks.make_chunks(data,sample_chunks.json_bytes(data))
        chunk=json.loads(next(iter(files.values())))
        self.assertEqual(chunk['version'],2)
        self.assertEqual(chunk['songs'][0][5],None)

if __name__=='__main__':unittest.main()
