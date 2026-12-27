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
        build_site.build_site(self.root,self.output,self.index)
        self.assertFalse((self.output/'data/sample-index.json').exists())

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


if __name__=='__main__':unittest.main()
