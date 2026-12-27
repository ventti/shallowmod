import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
import prepare_sample_site as prepare
import sample_index


class PrepareTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.a='Protracker/A/a.mod';self.b='Protracker/B/b.mod'
        self.doc={'source':'https://modland.com/allmods.zip','tracks':[[self.a,100],[self.b,200]]}
        self.current=self.root/'current.json';self.current.write_text(json.dumps(self.doc))
        self.old=self.root/'old.json';self.old.write_text(json.dumps(self.doc))
        self.checksums=self.root/'sums.zip'
        with zipfile.ZipFile(self.checksums,'w') as z:z.writestr('allmods_md5.txt',f'{"a"*32} {self.a}\n{"b"*32} {self.b}\n')
        self.seed=self.root/'seed.gz';self.out=self.root/'out.gz'
        self.data={'version':1,'format':sample_index.FORMAT,'coverage':{'parsed':1,'missing':1},'hashes':['f'*64],
                   'songs':[[self.a,100,'a'*32,'historical',[0]]],'skipped':[]}
        sample_index.write_index(self.data,self.seed)

    def run_prepare(self,fetch):
        return prepare.prepare(self.current,self.old,self.checksums,self.seed,self.out,fetch=fetch,
                               transfer=lambda *a:self.fail('must not request modules'))

    def test_initial_404_uses_seed_and_marks_the_catalogue(self):
        result=self.run_prepare(lambda *a:(False,404,''))
        self.assertEqual(result['coverage'],{'parsed':1,'unsupported':1})  # the other file is too short
        self.assertEqual(json.loads(self.current.read_text())['sample_index'],{'version':1})
        self.assertEqual(sample_index.read_index(self.out),result)

    def test_missing_previous_after_publication_does_not_erase_it(self):
        old={**self.doc,'sample_index':{'version':1}};self.old.write_text(json.dumps(old))
        self.out.write_text('existing');before=self.current.read_text()
        with self.assertRaisesRegex(RuntimeError,'previous sample index'):
            self.run_prepare(lambda *a:(False,404,''))
        self.assertEqual(self.current.read_text(),before);self.assertEqual(self.out.read_text(),'existing')

    def test_network_error_never_falls_back_to_old_seed(self):
        with self.assertRaisesRegex(RuntimeError,'HTTP 503'):
            self.run_prepare(lambda *a:(False,503,'busy'))
        self.assertFalse(self.out.exists())

    def test_throttle_does_not_publish_or_mark_a_new_index(self):
        doc=copy.deepcopy(self.doc);doc['tracks'][1][1]=2000
        self.current.write_text(json.dumps(doc));self.old.write_text(json.dumps(doc))
        before=self.current.read_text()
        with self.assertRaisesRegex(RuntimeError,'stopped'):
            prepare.prepare(self.current,self.old,self.checksums,self.seed,self.out,limit=1,
                            fetch=lambda *a:(False,404,''),transfer=lambda *a:(False,429,'busy'))
        self.assertEqual(self.current.read_text(),before);self.assertFalse(self.out.exists())

    def test_output_cannot_overwrite_any_input(self):
        before=self.current.read_text()
        with self.assertRaisesRegex(ValueError,'overwrite'):
            prepare.prepare(self.current,self.old,self.checksums,self.seed,self.current,fetch=lambda *a:(False,404,''))
        self.assertEqual(self.current.read_text(),before)

    def test_previous_and_seed_are_merged(self):
        previous=copy.deepcopy(self.data);previous['songs']=[[self.b,200,'b'*32,'previous',[0]]]
        def fetch(url,target,size):target.write_text(json.dumps(previous));return True,200,''
        result=self.run_prepare(fetch)
        self.assertEqual(result['coverage'],{'parsed':2})
        self.assertEqual([row[3] for row in result['songs']],['historical','previous'])


if __name__=='__main__':unittest.main()
