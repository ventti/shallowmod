from contextlib import closing
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import mod_metadata as metadata
import extract_modland_bulk as bulk


def make_mod(title='Song', text='Straße', sample=b'ABCD'):
    data = bytearray(1084 + 1024)
    data[:len(title)] = title.encode('latin1')
    data[950] = 1
    data[1080:1084] = b'M.K.'
    p = 20
    data[p:p+4] = b'bass'
    data[p+22:p+24] = (len(sample)//2).to_bytes(2, 'big')
    data[p+24], data[p+25] = 15, 64
    p = 50
    message = text.encode('latin1')
    data[p:p+len(message)] = message
    return bytes(data) + sample


def save_zip(path, member, data):
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr(member, data)


class MetadataTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.dbpath = self.root / 'meta.sqlite'
        self.a = 'Protracker/A/a.mod'
        self.b = 'Protracker/B/b.mod'
        self.missing = 'Protracker/C/missing.mod'
        self.x = make_mod()
        self.y = make_mod('Other', 'other')
        self.manifest({self.a:self.x, self.b:self.y, self.missing:self.x})
        self.put(self.a,self.x)
        self.put(self.b,self.y)

    def manifest(self, files):
        listing = ''.join(f'{len(data)}\t{path}\n' for path,data in files.items())
        sums = ''.join(f'{hashlib.md5(data).hexdigest()} {path}\n' for path,data in files.items())
        save_zip(self.root/'allmods.zip','allmods.txt',listing)
        save_zip(self.root/'allmods_md5.zip','allmods_md5.txt',sums)

    def put(self, name, data):
        p = self.root/'modules'/name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)

    def test_parser_offsets_names_and_limits(self):
        parsed = metadata.parse_mod(self.x)
        self.assertEqual(parsed['title'], 'Song')
        self.assertEqual(len(parsed['samples']), 31)
        self.assertEqual(parsed['samples'][0][2:5], (4,-1,64))
        self.assertEqual(parsed['samples'][0][-1], hashlib.sha256(b'ABCD').digest())
        self.assertEqual(parsed['samples'][1][1:3], ('Straße',0))
        self.assertIsNone(parsed['samples'][1][-1])
        with self.assertRaises(ValueError): metadata.parse_mod(self.x[:-1])
        bad = bytearray(self.x); bad[1079] = 1
        with self.assertRaises(ValueError): metadata.parse_mod(bad)
        bad = bytearray(self.x); bad[45] = 65
        with self.assertRaises(ValueError): metadata.parse_mod(bad)
        bad = bytearray(self.x); bad[1080:1084] = b'8CHN'
        with self.assertRaises(metadata.Unsupported): metadata.parse_mod(bad)
        self.assertEqual(metadata.text(b'a\x00hidden'), 'a')
        self.assertEqual(metadata.text(b'a\x80b\x01'), 'a b ')


    def test_sample_hash_ignores_name_volume_finetune_and_loop(self):
        changed=bytearray(self.x)
        changed[20:42]=b'different name'.ljust(22,b'\0')
        changed[44]=1;changed[45]=12
        changed[46:48]=(1).to_bytes(2,'big');changed[48:50]=(1).to_bytes(2,'big')
        original=metadata.parse_mod(self.x)['samples'][0]
        other=metadata.parse_mod(bytes(changed))['samples'][0]
        self.assertNotEqual(original[1:2],other[1:2])
        self.assertNotEqual(original[3:7],other[3:7])
        self.assertEqual(original[-1],other[-1])
        different=bytearray(changed);different[-1]^=1
        self.assertNotEqual(original[-1],metadata.parse_mod(bytes(different))['samples'][0][-1])
        self.put(self.b,bytes(changed));self.manifest({self.a:self.x,self.b:bytes(changed)})
        metadata.build(self.root,self.dbpath)
        with closing(metadata.connect(self.dbpath)) as db:
            self.assertEqual([(row[0],row[2]) for row in metadata.shared(db,self.a,10)],[(self.b,1)])

    def test_build_search_shared_and_export(self):
        self.assertEqual(metadata.build(self.root,self.dbpath), {'missing':1,'parsed':2})
        with closing(metadata.connect(self.dbpath)) as db:
            self.assertEqual([r[0] for r in metadata.search(db,'STRASSE',20)],[self.a])
            self.assertEqual([r[0] for r in metadata.search(db,'bass\nstraße',20)],[self.a])
            related = metadata.shared(db,self.a,10)
            self.assertEqual([(r[0],r[2]) for r in related], [(self.b,1)])
            with self.assertRaises(ValueError): metadata.export(db,self.root/'out.gz')
            metadata.export(db,self.root/'out.gz',True)
        with gzip.open(self.root/'out.gz','rt') as f: exported = json.load(f)
        self.assertEqual(exported['coverage'], {'missing':1,'parsed':2})
        self.assertEqual(len(exported['songs'][0][-1]),31)
        self.assertEqual(exported['songs'][0][-1][0][-1],hashlib.sha256(b'ABCD').hexdigest())
        self.assertEqual(metadata.build(self.root,self.dbpath), {'missing':1,'parsed':2})

    def test_replaced_missing_and_unsupported_are_not_stale(self):
        metadata.build(self.root,self.dbpath)
        changed = make_mod(sample=b'EFGH')
        unsupported = bytearray(self.y); unsupported[1080:1084] = b'8CHN'
        unsupported = bytes(unsupported)
        self.manifest({self.a:changed, self.b:unsupported, self.missing:self.x})
        self.put(self.a,changed); self.put(self.b,unsupported)
        self.assertEqual(metadata.build(self.root,self.dbpath), {'missing':1,'parsed':1,'unsupported':1})
        with closing(metadata.connect(self.dbpath)) as db:
            self.assertEqual(metadata.shared(db,self.a,10), [])
            self.assertEqual(db.execute('SELECT count(*) FROM samples').fetchone()[0],31)
        (self.root/'modules'/self.a).unlink()
        metadata.build(self.root,self.dbpath)
        with closing(metadata.connect(self.dbpath)) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM samples').fetchone()[0],0)

    def test_duplicate_slots_count_once_and_removed_paths_disappear(self):
        x = bytearray(make_mod())
        # Third slot repeats the first slot's sample, after its existing bytes.
        x[20+2*30+22:20+2*30+24] = (2).to_bytes(2, 'big')
        x += b'ABCD'
        x = bytes(x)
        self.put(self.a,x)
        self.manifest({self.a:x, self.b:self.y})
        self.assertEqual(metadata.build(self.root,self.dbpath), {'parsed':2})
        with closing(metadata.connect(self.dbpath)) as db:
            self.assertEqual(metadata.shared(db,self.a,10)[0][2],1)
            metadata.export(db,self.root/'complete.gz')
        with gzip.open(self.root/'complete.gz','rb') as f:
            self.assertNotIn(b'ABCD', f.read())
        self.manifest({self.a:x})
        self.assertEqual(metadata.build(self.root,self.dbpath), {'parsed':1})
        with closing(metadata.connect(self.dbpath)) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM samples').fetchone()[0],31)
            self.assertEqual(metadata.shared(db,self.a,10),[])

    def test_mismatching_file_not_parsed(self):
        self.put(self.a,b'x'*len(self.x))
        self.assertEqual(metadata.build(self.root,self.dbpath), {'checksum_mismatch':1,'missing':1,'parsed':1})
        with closing(metadata.connect(self.dbpath)) as db:
            self.assertEqual(metadata.search(db,'straße',20),[])


class BulkTest(unittest.TestCase):
    def test_entry_verifies_and_never_overwrites(self):
        data = make_mod()
        out = io.BytesIO()
        name = 'ftp.modland.com/pub/modules/Protracker/A/a.mod'
        with zipfile.ZipFile(out,'w',compression=zipfile.ZIP_DEFLATED) as z: z.writestr(name,data)
        with zipfile.ZipFile(io.BytesIO(out.getvalue())) as z:
            info = z.getinfo(name)
        candidate = {'target':'Protracker/A/a.mod','archive':name,'offset':info.header_offset,
                     'size':info.file_size,'compressed':info.compress_size,'crc':info.CRC,
                     'flags':info.flag_bits}
        digest = hashlib.md5(data).hexdigest()
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            self.assertEqual(bulk.extract_entry(io.BytesIO(out.getvalue()),candidate,'0'*32,root,start=0),'archive-mismatch')
            self.assertEqual(bulk.extract_entry(io.BytesIO(out.getvalue()),candidate,digest,root,start=0),'extracted')
            self.assertEqual(bulk.extract_entry(io.BytesIO(out.getvalue()),candidate,digest,root,start=0),'present')
            (root/candidate['target']).write_bytes(b'other')
            self.assertEqual(bulk.extract_entry(io.BytesIO(out.getvalue()),candidate,digest,root,start=0),'existing-mismatch')
            self.assertEqual((root/candidate['target']).read_bytes(),b'other')
            with self.assertRaises(ValueError):
                bad={**candidate,'archive':'different'}
                (root/candidate['target']).unlink()
                bulk.extract_entry(io.BytesIO(out.getvalue()),bad,digest,root,start=0)


class CoordinatorTest(unittest.TestCase):
    def test_waits_for_success_not_merely_process_exit(self):
        from unittest.mock import patch
        import finish_modland_research as finish
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root/'ia2014-candidates.json').write_text('[{},{}]')
            (root/'extract.log').write_text("Bulk extraction: 2/2 examined: {'extracted': 1}\n")
            (root/'download-remainder.log').write_text('Total: 17,490/17,490 verified; 0 issues\n')
            with patch.object(finish, 'active', return_value=False):
                finish.wait_workers(root, 1, 2)
            (root/'download-remainder.log').write_text('ERROR: HTTP 429\n')
            with patch.object(finish, 'active', return_value=False):
                with self.assertRaisesRegex(RuntimeError, 'mirror download stopped'):
                    finish.wait_workers(root, 1, 2)


if __name__ == '__main__': unittest.main()
