import hashlib
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
import refresh_sample_index as refresh
import sample_index


def mod(sample=b'ABCD'):
    data=bytearray(1084+1024);data[:4]=b'test';data[20:24]=b'bass';data[43]=len(sample)//2;data[950]=1;data[1080:1084]=b'M.K.'
    return bytes(data)+sample


def checksum(data):return hashlib.md5(data).hexdigest()


class RefreshTest(unittest.TestCase):
    def setUp(self):
        self.a='Protracker/A/a.mod';self.b='Protracker/B/b song.mod';self.c='Protracker/C/c.mod'
        self.x=mod();self.y=mod(b'EFGH');self.z=mod(b'IJKL')
        self.catalogue={self.a:len(self.x),self.b:len(self.y),self.c:len(self.z)}
        self.checksums={self.a:checksum(self.x),self.b:checksum(self.y),self.c:checksum(self.z)}
        self.old={'version':1,'format':sample_index.FORMAT,'catalogue_sha256':None,'coverage':{'parsed':1,'missing':1},
                  'hashes':[hashlib.sha256(b'ABCD').hexdigest()],'songs':[[self.a,len(self.x),checksum(self.x),'bass\ncontact',[0]]],'skipped':[]}

    def test_no_network_for_unchanged_records_and_prioritize_additions(self):
        calls=[];times=[];now=[0.0]
        def transfer(url,target,size):
            calls.append(url);times.append(now[0]);target.write_bytes(self.z if url.endswith('c.mod') else self.y);return True,200,''
        def sleep(n):now[0]+=n
        result=refresh.refresh(self.old,self.catalogue,self.checksums,{self.a:len(self.x),self.b:len(self.y)},2,transfer,sleep,lambda:now[0])
        self.assertTrue(calls[0].endswith('/Protracker/C/c.mod'))
        self.assertTrue(calls[1].endswith('/Protracker/B/b%20song.mod'))
        self.assertGreaterEqual(times[1]-times[0],1.1)
        self.assertEqual(result['coverage'],{'parsed':3})
        self.assertEqual(result['songs'][0][3],'bass\ncontact')
        self.assertNotIn('ABCD',str(result))
        sample_index.validate_index(result,self.catalogue,self.checksums)

    def test_changed_checksum_drops_stale_record_without_requests(self):
        sums={**self.checksums,self.a:checksum(self.y)}
        result=refresh.refresh(self.old,self.catalogue,sums,limit=0,transfer=lambda *a:self.fail('unexpected request'))
        self.assertEqual(result['songs'],[])
        self.assertEqual(result['coverage'],{'missing':3})

    def test_invalid_formats_and_oversize_are_remembered(self):
        bad=bytearray(self.y);bad[1080:1084]=b'8CHN';bad=bytes(bad)
        cat={self.b:len(bad),self.c:2*1024*1024}
        sums={self.b:checksum(bad),self.c:'f'*32}
        calls=[]
        def transfer(url,target,size):calls.append(url);target.write_bytes(bad);return True,200,''
        result=refresh.refresh(self.old,cat,sums,limit=5,transfer=transfer)
        self.assertEqual(result['coverage'],{'unsupported':2})
        result=refresh.refresh(result,cat,sums,limit=5,transfer=lambda *a:self.fail('repeated request'))
        self.assertEqual(len(calls),1)
        self.assertEqual(result['coverage'],{'unsupported':2})

    def test_throttle_and_network_failure_stop_immediately(self):
        for status in (0,403,429,503,302):
            with self.subTest(status=status),self.assertRaisesRegex(RuntimeError,'stopped'):
                refresh.refresh(self.old,self.catalogue,self.checksums,limit=2,transfer=lambda *a:(False,status,'error'))

    def test_mismatch_never_produces_sample_records(self):
        def transfer(url,target,size):target.write_bytes(b'x'*size);return True,200,''
        result=refresh.refresh(self.old,self.catalogue,self.checksums,limit=1,transfer=transfer)
        self.assertEqual(len(result['songs']),1)
        self.assertEqual(result['coverage'],{'parsed':1,'missing':2})

    def test_new_priority_survives_deployments_and_unavailable_paths_rotate(self):
        first=refresh.refresh(self.old,self.catalogue,self.checksums,{self.a:len(self.x),self.b:len(self.y)},0)
        self.assertEqual(first['priority'],[self.c])
        calls=[]
        def transfer(url,target,size):
            calls.append(url)
            if url.endswith('c.mod'):return False,404,'missing'
            target.write_bytes(self.y);return True,200,''
        again=refresh.refresh(first,self.catalogue,self.checksums,self.catalogue,1,transfer=transfer)
        self.assertTrue(calls[0].endswith('c.mod'))
        self.assertEqual(again['priority'],[self.c])
        self.assertEqual(again['deferred'],[[self.c,checksum(self.z)]])
        # An unavailable prioritized path does not block the old backlog.
        calls.clear();backlog=refresh.refresh(again,self.catalogue,self.checksums,self.catalogue,1,transfer=transfer)
        self.assertTrue(calls[0].endswith('b%20song.mod'))
        self.assertEqual(backlog['priority'],[self.c])
        # Another newly added path takes a turn even if C remains unavailable.
        newer='Protracker/D/d.mod';cat={**self.catalogue,newer:len(self.y)};sums={**self.checksums,newer:checksum(self.y)}
        calls.clear();final=refresh.refresh(backlog,cat,sums,self.catalogue,1,transfer=transfer)
        self.assertTrue(calls[0].endswith('d.mod'))
        self.assertEqual(final['priority'],[self.c])

    def test_seed_adds_missing_records_without_overwriting_current_parsed_rows(self):
        seed={'version':1,'format':sample_index.FORMAT,'coverage':{'parsed':1,'unsupported':1},
              'hashes':[hashlib.sha256(b'EFGH').hexdigest()],
              'songs':[[self.b,len(self.y),checksum(self.y),'seed text',[0]]],
              'skipped':[[self.a,len(self.x),checksum(self.x),'unsupported']]}
        result=refresh.refresh(self.old,self.catalogue,self.checksums,limit=0,seed=seed)
        self.assertEqual(result['coverage'],{'parsed':2,'missing':1})
        self.assertEqual(result['songs'][0][3],'bass\ncontact')
        self.assertEqual(result['songs'][1][3],'seed text')


    def test_legacy_rows_upgrade_without_losing_search_while_waiting(self):
        cat={self.a:len(self.x)};sums={self.a:checksum(self.x)}
        first=refresh.refresh(self.old,cat,sums,limit=0)
        self.assertEqual(first['version'],2)
        self.assertIsNone(first['songs'][0][5])
        self.assertEqual(first['songs'][0][3],'bass\ncontact')
        def transfer(url,target,size):target.write_bytes(self.x);return True,200,''
        upgraded=refresh.refresh(first,cat,sums,limit=1,transfer=transfer)
        self.assertEqual(upgraded['songs'][0][5],[0,0,4])
        self.assertEqual(upgraded['hashes'][0],hashlib.sha256(b'ABCD').hexdigest())
        refresh.refresh(upgraded,cat,sums,limit=1,transfer=lambda *a:self.fail('repeated request'))

    def test_detailed_seed_wins_over_legacy_and_upgrade_failures_rotate(self):
        detailed={'version':2,'format':sample_index.FORMAT,'coverage':{'parsed':1},
                  'hashes':[hashlib.sha256(b'ABCD').hexdigest()],
                  'songs':[[self.a,len(self.x),checksum(self.x),'detailed',[0],[0,0,4]]],'skipped':[]}
        merged=refresh.refresh(self.old,{self.a:len(self.x)},{self.a:checksum(self.x)},limit=0,seed=detailed)
        self.assertEqual(merged['songs'][0][3],'detailed')
        self.assertEqual(merged['songs'][0][5],[0,0,4])
        legacy={**self.old,'coverage':{'parsed':2},'songs':self.old['songs']+[[self.b,len(self.y),checksum(self.y),'b',[0]]]}
        cat={self.a:len(self.x),self.b:len(self.y)};sums={self.a:checksum(self.x),self.b:checksum(self.y)};calls=[]
        def transfer(url,target,size):
            calls.append(url)
            if url.endswith('a.mod'):return False,404,'missing'
            target.write_bytes(self.y);return True,200,''
        first=refresh.refresh(legacy,cat,sums,limit=1,transfer=transfer)
        self.assertEqual(first['upgrade_deferred'],[[self.a,checksum(self.x)]])
        self.assertIsNone(first['songs'][0][5])
        second=refresh.refresh(first,cat,sums,limit=1,transfer=transfer)
        self.assertTrue(calls[1].endswith('b%20song.mod'))
        self.assertEqual(second['songs'][1][5],[0,1,4])
        self.assertEqual(second['upgrade_deferred'],[[self.a,checksum(self.x)]])

    def test_refuses_invalid_previous_snapshot_and_excessive_budget(self):
        old={**self.old,'hashes':['bad']}
        with self.assertRaises(ValueError):refresh.refresh(old,self.catalogue,self.checksums)
        with self.assertRaises(ValueError):refresh.refresh(self.old,self.catalogue,self.checksums,limit=26)


if __name__=='__main__':unittest.main()
