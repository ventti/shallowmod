import sys
import unittest
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parent.parent/'tools'))
from archive_checksums import archive_checksums_from_manifest


class ArchiveChecksumsTest(unittest.TestCase):
    def test_only_current_unmatched_catalogue_fingerprints_are_included(self):
        a,b,c,d,e='Protracker/A/a.mod','Protracker/B/b.mod','Protracker/C/c.mod','Protracker/D/d.mod','Protracker/E/e.mod'
        catalogue={'tracks':[[a,2108],[b,2108],[c,2108],[d,2108],[e,2108]],'modarchive':{'records':{
            a:{'id':1,'size':2108,'md5':'a'*32},
            b:{'id':2,'size':2108,'md5':'0'*32},
            c:{'id':2**53,'size':2108,'md5':'c'*32},
        }}}
        checksums={a:'a'*32,b:'b'*32,c:'c'*32,d:'d'*32,e:'invalid'}
        result=archive_checksums_from_manifest(catalogue,checksums)
        self.assertEqual(result,{'version':1,'records':{b:'b'*32,c:'c'*32,d:'d'*32}})


if __name__=='__main__':unittest.main()
