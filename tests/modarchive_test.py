import csv
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from urllib.error import HTTPError, URLError
import ssl
import zipfile

sys.path.insert(0, 'tools')
import modarchive as ma
from demozoo import SOURCE, write_seed

A = 'Protracker/Artist/first.mod'
B = 'Protracker/Other/different.mod'
C = 'Protracker/Artist/third.mod'
SIZE = 2108
H1, H2, H3 = 'a'*32, 'b'*32, 'c'*32


def index(*paths):
    return {'source': SOURCE, 'tracks': [[path, SIZE] for path in paths]}


def manifest(path, lines, name='allmods_md5.txt'):
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(name, '\n'.join(lines) + '\n')


def csv_source(rows):
    out = io.StringIO()
    writer = csv.writer(out, lineterminator='\n')
    writer.writerow(['mod_id', 'mod_status', 'mod_filename', 'mod_title', 'mod_md5', 'mod_format', 'mod_channel', 'mod_genre'])
    writer.writerows(rows)
    out.seek(0)
    return out


def row(ident, digest=H1, title='Title', genre='Chiptune', name='unrelated.mod', fmt='MOD', channels='4'):
    return [str(ident), 'present', name, title, digest, fmt, channels, genre]


def xml_module(ident, digest=H1, title='Title', genre='Chiptune', channels=4, size=SIZE):
    return (f'<module><id>{ident}</id><hash>{digest}</hash><bytes>{size}</bytes>'
            f'<songtitle>{title}</songtitle><format>MOD</format><channels>{channels}</channels>'
            f'<genretext>{genre}</genretext></module>')


def xml_result(*modules, pages=1):
    return f'<modarchive><totalpages>{pages}</totalpages><results>{len(modules)}</results>{"".join(modules)}</modarchive>'.encode()


class HashManifestTests(unittest.TestCase):
    def test_reads_exact_paths_with_spaces_and_unicode(self):
        name = 'Protracker/Ärtist/a spaced title.mod'
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'hashes.zip'
            manifest(path, [f'{H1} {name}', f'{H2} {B}', f'{H3} Other/x.mod'])
            self.assertEqual(ma.read_hashes(path, index(name, B, C)), {name:H1, B:H2})

    def test_rejects_bad_incomplete_or_conflicting_manifests(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'hashes.zip'
            for lines in ([f'{H1} {A}',f'{H2} {A}'], ['not-a-checksum'], [f'{H1} {A}','bad entry']):
                manifest(path, lines)
                with self.assertRaises(ValueError): ma.read_hashes(path,index(A))
            manifest(path, [f'{H1} {A}'], 'wrong.txt')
            with self.assertRaises(ValueError): ma.read_hashes(path,index(A))
            paths=[f'Protracker/Artist/{i}.mod' for i in range(100)]
            manifest(path,[f'{H1} {path}' for path in paths[:98]])
            with self.assertRaises(ValueError): ma.read_hashes(path,index(*paths))
            manifest(path,[f'{H1} {path}' for path in paths[:99]])
            self.assertEqual(len(ma.read_hashes(path,index(*paths))),99)


class SeedTests(unittest.TestCase):
    def test_matches_hashes_not_names_or_rounded_sizes(self):
        source=csv_source([row(42),row(43,H2,'Other','Ambient','other name.mod'),row(44,H3,channels='8'),['45','absent']])
        seed=ma.seed_from_csv(index(A,B,C),source,{A:H1,B:H1,C:H2})
        self.assertEqual(set(seed['records']),{A,B,C})
        self.assertEqual(seed['records'][A],ma.metadata(42,SIZE,'Title','Chiptune',H1))
        self.assertEqual(seed['records'][B]['id'],42)
        self.assertEqual(seed['records'][C]['id'],43)
        self.assertEqual(seed['snapshot'],'2021-07-25')

    def test_decodes_named_and_numeric_entities_once_before_matching(self):
        title='Rock &amp; Roll &lt;live&gt; &quot;x&quot; &#39;y&#39; &#x1f3b5; &copy;'
        expected="Rock & Roll <live> \"x\" 'y' 🎵 ©"
        source=csv_source([row(1,title=title,genre='Electronic - Drum &amp; Bass'),
                           row(2,title=expected,genre='Electronic - Drum & Bass')])
        result=ma.seed_from_csv(index(A),source,{A:H1})
        self.assertTrue(result['decoded_entities'])
        self.assertEqual(result['records'][A]['title'],expected)
        self.assertEqual(result['records'][A]['genre'],'Electronic - Drum & Bass')
        self.assertEqual(ma.decode_entities('&madeup; &copycats &notit; &amp;amp;'), '&madeup; &copycats &notit; &amp;')

    def test_ambiguous_metadata_does_not_pick_an_arbitrary_source(self):
        data=index(A,B)
        self.assertEqual(ma.seed_from_csv(data,csv_source([row(3),row(2)]),{A:H1})['records'][A]['id'],2)
        conflict=ma.seed_from_csv(data,csv_source([row(1),row(2,title='Different')]),{A:H1})
        self.assertEqual(conflict['records'],{})
        with self.assertRaises(ValueError):ma.seed_from_csv(data,csv_source([row(1),row(1,H2)]),{A:H1})

    def test_skips_malformed_rows_and_requires_hash_column(self):
        seed=ma.seed_from_csv(index(A),csv_source([row(1),['2','present'],row(3,'bad')]),{A:H1})
        self.assertEqual(seed['skipped_rows'],1)
        self.assertEqual(seed['records'][A]['id'],1)
        with self.assertRaises(ValueError):ma.seed_from_csv(index(A),io.StringIO('id,title\n1,x\n'),{A:H1})
        source=io.StringIO(csv_source([]).getvalue()+'2,present,"unterminated\n'+csv_source([row(3)]).getvalue().split('\n',1)[1])
        self.assertEqual(ma.seed_from_csv(index(A),source,{A:H1})['records'][A]['id'],3)


class PrepareTests(unittest.TestCase):
    def setUp(self):
        self.record=ma.metadata(42,SIZE,'Title','Chiptune',H1)
        self.seed={'version':2,'records':{A:self.record}}
        self.hashes={A:H1,B:H2}

    def test_preserves_other_sources_and_invalidates_same_size_change(self):
        original={**index(A,B),'demozoo':{'cursor':'kept'},'sceneorg':{'sources':{'one':'kept'}}}
        first=ma.prepare_index(original,self.hashes,seed=self.seed)
        self.assertEqual(first['modarchive']['records'],{A:self.record})
        self.assertEqual(first['archive_checksums'],{'version':1,'records':{B:H2}})
        changed=ma.prepare_index(original,{A:H3,B:H2},previous=first,seed=self.seed)
        self.assertEqual(changed['archive_checksums'],{'version':1,'records':{A:H3,B:H2}})
        self.assertEqual(changed['modarchive']['records'],{})
        self.assertEqual(changed['modarchive']['pending'],[H3])
        self.assertEqual(changed['demozoo'],original['demozoo'])
        self.assertEqual(changed['sceneorg'],original['sceneorg'])

    def test_late_seed_applies_once_and_does_not_restore_removed_metadata(self):
        initial=ma.prepare_index(index(A),{A:H1})
        first=ma.prepare_index(index(A),{A:H1},previous=initial,seed=self.seed)
        self.assertEqual(first['modarchive']['records'],{A:self.record})
        first['modarchive']['records']={}
        second=ma.prepare_index(index(A),{A:H1},previous=first,seed=self.seed)
        self.assertEqual(second['modarchive']['records'],{})

    def test_legacy_records_and_active_candidates_are_decoded_only_once(self):
        raw={**self.record,'title':'Literal &amp;amp; and &lt;x&gt;', 'genre':'Electronic - Drum &amp; Bass'}
        legacy={**index(A),'modarchive':{'version':2,'records':{A:raw},'active':{'hash':H1,'page':2,'candidates':[raw]}}}
        first=ma.prepare_index(index(A),{A:H1},previous=legacy)
        self.assertTrue(first['modarchive']['decoded_entities'])
        expected={**raw,'title':'Literal &amp; and <x>','genre':'Electronic - Drum & Bass'}
        self.assertEqual(first['modarchive']['records'][A],expected)
        self.assertEqual(first['modarchive']['active']['candidates'],[expected])
        second=ma.prepare_index(index(A),{A:H1},previous=first)
        self.assertEqual(second['modarchive'],first['modarchive'])
        with self.assertRaises(ValueError):ma.validate_snapshot({'version':2,'records':{},'decoded_entities':'true'})

    def test_missing_hash_never_publishes_unverified_match(self):
        first=ma.prepare_index(index(A),{A:H1},seed=self.seed)
        self.assertEqual(ma.prepare_index(index(A),{},previous=first)['modarchive']['records'],{})
        with self.assertRaises(ValueError):ma.prepare_index(index(A),{A:H1},seed={'version':2,'records':{A:{'id':1}}})


class ApiTests(unittest.TestCase):
    def test_xml_requires_the_requested_hash_and_complete_fields(self):
        values,total=ma.xml_page(xml_result(xml_module(42),xml_module(43,channels=8)),1,H1)
        self.assertEqual(total,1)
        self.assertEqual(values,[ma.metadata(42,SIZE,'Title','Chiptune',H1)])
        self.assertEqual(ma.xml_page(b'<modarchive><results>0</results></modarchive>',1,H1),([],0))
        self.assertEqual(ma.xml_page(('<modarchive>'+xml_module(42)+'</modarchive>').encode(),1,H1),([ma.metadata(42,SIZE,'Title','Chiptune',H1)],1))
        with self.assertRaises(ValueError):ma.xml_page(('<modarchive>'+xml_module(42)+xml_module(43)+'</modarchive>').encode(),1,H1)
        for body in (xml_result(xml_module(42,H2)),b'<modarchive><error>bad key</error></modarchive>',
                     b'<!DOCTYPE x><modarchive/>',b'<modarchive><module/></modarchive>'):
            with self.subTest(body=body),self.assertRaises(ValueError):ma.xml_page(body,1,H1)

    def test_decodes_html_entities_after_xml_decoding(self):
        body=xml_result(xml_module(42,title='Rock &amp;amp; Roll &amp;lt;live&amp;gt;',genre='R &amp;amp; B'))
        records,_=ma.xml_page(body,1,H1)
        self.assertEqual(records[0]['title'],'Rock & Roll <live>')
        self.assertEqual(records[0]['genre'],'R & B')
        body=xml_result(xml_module(42,title='Literal &amp;amp;amp; entity'))
        records,_=ma.xml_page(body,1,H1)
        self.assertEqual(records[0]['title'],'Literal &amp; entity')

    def test_query_uses_hash_without_exposing_key_to_callers(self):
        with mock.patch.object(ma,'fetch_xml',return_value=xml_result(xml_module(42))) as fetch:
            ma.fetch_page('private',H1,1)
            url=fetch.call_args.args[0]
            self.assertIn('type=hash',url);self.assertIn('query='+H1,url)

    def test_curl_fallback_keeps_key_out_of_process_arguments(self):
        opener=mock.Mock();opener.open.side_effect=URLError(ssl.SSLCertVerificationError('CA missing'))
        result=subprocess.CompletedProcess([],0,stdout=xml_result(xml_module(42)))
        with mock.patch.object(ma,'build_opener',return_value=opener),mock.patch.object(ma.subprocess,'run',return_value=result) as run:
            ma.fetch_xml('https://api.modarchive.org/xml-tools.php?key=secret')
            args=run.call_args.args[0];self.assertFalse(any('secret' in s for s in args));self.assertIn(b'secret',run.call_args.kwargs['input'])
            self.assertIn('--max-redirs',args)


class SyncTests(unittest.TestCase):
    def setUp(self):
        self.hashes={A:H1,B:H1,C:H2}
        self.record=ma.metadata(42,SIZE,'Title','Chiptune',H1)
        self.old=ma.prepare_index(index(A,B,C),self.hashes,seed={'version':2,'records':{A:self.record,B:self.record}})

    def test_one_hash_lookup_updates_all_matching_paths(self):
        calls=[]
        def fetch(key,digest,page):
            calls.append((digest,page))
            return [ma.metadata(50,SIZE,'Updated','Ambient',digest)],1
        result,used,error=ma.sync_index(self.old,self.hashes,'key',limit=1,fetcher=fetch)
        self.assertEqual((used,error,calls),(1,None,[(H1,1)]))
        self.assertEqual(result['modarchive']['records'][A]['id'],50)
        self.assertEqual(result['modarchive']['records'][B]['id'],50)

    def test_pagination_and_failed_request_preserve_existing_data(self):
        first,used,_=ma.sync_index(self.old,self.hashes,'key',limit=1,fetcher=lambda *_:([self.record],2))
        self.assertEqual(first['modarchive']['active']['page'],2)
        def limited(*_):raise HTTPError('https://example.test/?key=private',429,'Slow down',None,None)
        paused,used,error=ma.sync_index(first,self.hashes,'key',limit=1,fetcher=limited)
        self.assertEqual((used,error),(1,'HTTP 429'))
        self.assertEqual(paused['modarchive']['records'],first['modarchive']['records'])
        last,_,_=ma.sync_index(paused,self.hashes,'key',limit=1,fetcher=lambda *_:([self.record],2))
        self.assertIsNone(last['modarchive']['active'])
        self.assertEqual(last['modarchive']['records'][A],self.record)

    def test_incomplete_or_conflicting_results_do_not_fabricate_a_match(self):
        old=self.old['modarchive']['records'].copy()
        result,_,_=ma.sync_index(self.old,self.hashes,'key',limit=1,fetcher=lambda *_:([],ma.MAX_PAGES+1))
        self.assertEqual(result['modarchive']['records'],old)
        result,_,_=ma.sync_index(self.old,self.hashes,'key',limit=1,fetcher=lambda *_:([self.record,{**self.record,'id':43,'title':'Conflict'}],1))
        self.assertNotIn(A,result['modarchive']['records'])
        result,_,error=ma.sync_index(self.old,self.hashes,'key',limit=1,fetcher=lambda *_:([{**self.record,'md5':H2}],1))
        self.assertEqual(error,'network error or invalid XML')
        self.assertEqual(result['modarchive']['records'],old)

    def test_inconsistent_size_does_not_publish_and_failed_requests_retry(self):
        wrong=ma.metadata(50,SIZE+1,'Title','Chiptune',H1)
        updated,_,_=ma.sync_index(self.old,self.hashes,'key',limit=1,fetcher=lambda *_:([wrong],1))
        self.assertNotIn(A,updated['modarchive']['records'])
        self.assertNotIn(B,updated['modarchive']['records'])
        def fail(*_):raise URLError('offline')
        paused,_,error=ma.sync_index(self.old,self.hashes,'key',limit=1,fetcher=fail)
        self.assertEqual(error,'network error or invalid XML')
        self.assertEqual(paused['modarchive']['active']['hash'],H1)
        resumed,_,error=ma.sync_index(paused,self.hashes,'key',limit=1,fetcher=lambda *_:([self.record],1))
        self.assertIsNone(error)
        self.assertEqual(resumed['modarchive']['records'][A],self.record)
        self.assertIsNone(resumed['modarchive']['active'])

    def test_no_key_budget_or_unvalidated_data_are_accepted(self):
        for key,limit in [('',1),('key',21),('key\nsecret',1)]:
            with self.subTest(key=key,limit=limit),self.assertRaises(ValueError):ma.sync_index(self.old,self.hashes,key,limit)


class CliTests(unittest.TestCase):
    def test_seed_prepare_and_no_key_preserve_other_sources(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);doc=root/'index.json';checksums=root/'checksums.zip';source=root/'source.csv';seed=root/'seed.gz'
            doc.write_text(json.dumps({**index(A,B),'sceneorg':{'sources':{}}}),encoding='utf-8')
            manifest(checksums,[f'{H1} {A}',f'{H2} {B}'])
            source.write_text(csv_source([row(42),row(43,H2)]).getvalue(),encoding='utf-8')
            env={**os.environ};env.pop('MODARCHIVE_API_KEY',None)
            def run(*args):return subprocess.run([sys.executable,'tools/modarchive.py',*map(str,args)],check=True,capture_output=True,text=True,env=env).stdout
            run('seed','--index',doc,'--hashes',checksums,'--csv',source,'--output',seed)
            run('prepare','--index',doc,'--hashes',checksums,'--seed',seed)
            self.assertIn('Skipping',run('sync','--index',doc,'--hashes',checksums))
            result=json.loads(doc.read_text())
            self.assertEqual(result['sceneorg'],{'sources':{}})
            self.assertEqual(len(result['modarchive']['records']),2)


if __name__=='__main__': unittest.main()
