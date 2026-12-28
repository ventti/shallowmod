import gzip
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'tools'))
import build_site


def slots(length, count=5):
    return [value for slot in range(count) for value in (slot, 0, length)]


class SampleSiteBuildTest(unittest.TestCase):
    def test_sample_snapshot_and_checksums(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)/'source';root.mkdir()
            for name in build_site.FILES:
                path=root/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(b'asset')
            for folder,ext in build_site.DIRECTORIES.items():
                path=root/folder;path.mkdir(exist_ok=True);(path/('asset'+ext)).write_text('asset')
            paths=['Protracker/A/large.mod','Protracker/A/small.mod','Protracker/A/legacy.mod']
            sizes=[600000,600000,600000];hashes=['a'*32,'b'*32,'c'*32]
            index=root/'data/index.json';index.parent.mkdir(exist_ok=True)
            index.write_text(json.dumps({'source':build_site.SOURCE,'tracks':[[p,s] for p,s in zip(paths,sizes)]}))
            sums=Path(temp)/'sums.zip'
            with zipfile.ZipFile(sums,'w') as z:z.writestr('allmods_md5.txt',''.join(f'{h} {p}\n' for h,p in zip(hashes,paths)))
            sample={'version':2,'format':'shallowmod-sample-index','coverage':{'parsed':3},'hashes':['f'*64],
                    'songs':[[paths[0],sizes[0],hashes[0],'',[0],slots(104858)],
                             [paths[1],sizes[1],hashes[1],'',[0],slots(104856)],
                             [paths[2],sizes[2],hashes[2],'',[0],None]],'skipped':[]}
            source=Path(temp)/'samples.json.gz'
            with gzip.open(source,'wt') as f:json.dump(sample,f)
            output=Path(temp)/'site'
            build_site.build_site(root,output,index,sample_index=source,sample_checksums=sums)
            staged=json.loads((output/'data/index.json').read_text())
            self.assertNotIn('technical_tags',staged)
            self.assertEqual(staged['archive_checksums'],{'version':1,'records':dict(zip(paths,hashes))})
            self.assertNotIn('technical_tags',json.loads(index.read_text()),'source catalogue remains untouched')
            # Obsolete derived tags cannot survive a fresh sample snapshot.
            old=json.loads(index.read_text());old['technical_tags']={'version':1,'a500_oversized':{paths[1]:550000}};old['archive_checksums']={'version':1,'records':{paths[0]:'f'*32}}
            index.write_text(json.dumps(old))
            build_site.build_site(root,output,index,sample_index=source,sample_checksums=sums)
            self.assertNotIn('technical_tags',json.loads((output/'data/index.json').read_text()))
            self.assertEqual(json.loads((output/'data/index.json').read_text())['archive_checksums']['records'],dict(zip(paths,hashes)))
            # A changed checksum must reject the sample snapshot.
            sample['songs'][0][2]='e'*32
            with gzip.open(source,'wt') as f:json.dump(sample,f)
            (output/'marker').write_text('preserved')
            with self.assertRaises(ValueError):
                build_site.build_site(root,output,index,sample_index=source,sample_checksums=sums)
            self.assertTrue((output/'marker').exists())

    def test_no_sample_snapshot_drops_existing_derived_tags(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)/'source';root.mkdir()
            for name in build_site.FILES:
                path=root/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(b'asset')
            for folder,ext in build_site.DIRECTORIES.items():
                path=root/folder;path.mkdir(exist_ok=True);(path/('asset'+ext)).write_text('asset')
            index=root/'data/index.json';index.parent.mkdir(exist_ok=True)
            index.write_text(json.dumps({'source':build_site.SOURCE,'tracks':[['Protracker/A/x.mod',600000]],
                'technical_tags':{'version':1,'a500_oversized':{'Protracker/A/x.mod':550000}},
                'archive_checksums':{'version':1,'records':{'Protracker/A/x.mod':'a'*32}}}))
            output=Path(temp)/'site';build_site.build_site(root,output,index)
            self.assertNotIn('technical_tags',json.loads((output/'data/index.json').read_text()))
            self.assertEqual(json.loads((output/'data/index.json').read_text())['archive_checksums']['records'],{'Protracker/A/x.mod':'a'*32})


if __name__=='__main__':unittest.main()
