import gzip
import datetime as dt
import importlib.util
import io
import os
import re
import sys
import http.server
import threading
import json
import ssl
import subprocess
import tempfile
import unittest
from unittest import mock
import urllib.error
import urllib.parse
from pathlib import Path

spec = importlib.util.spec_from_file_location('demozoo', 'tools/demozoo.py')
demozoo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(demozoo)

A = 'Protracker/A/known song.mod'
B = 'Protracker/B/ambiguous.mod'
C = 'Protracker/C/unmatched.mod'
D = 'Protracker/D/new #%.mod'
E = 'Protracker/E/new.mod'
F = 'Protracker/F/new.mod'

def catalogue(*paths):
    return {'source': demozoo.SOURCE, 'tracks': [[path, 123] for path in paths]}

def table(name, columns, rows):
    return f'COPY public.{name} ({columns}) FROM stdin;\n' + ''.join(row + '\n' for row in rows) + '\\.\n'

def fixture_dump():
    return io.StringIO(''.join([
        table('django_content_type', 'id, app_label, model', ['12\tproductions\tproduction', '13\tother\tthing']),
        table('parties_competition', 'id, party_id, name', ['21\t31\tChip music']),
        table('parties_competitionplacing', 'id, competition_id, production_id, ranking, "position", score', ['1\t21\t1\t2\t2\t10']),
        table('parties_party', 'id, name, start_date_date, start_date_precision', ['31\tParty 2026\t2026-08-21\td']),
        table('demoscene_nick', 'id, name', ['10\tAlice', '11\tBob', '12\tUnrelated', '13\tImage']),
        table('productions_production', 'id, title, release_date_date, release_date_precision, supertype', [
            '1\tGreat\\tSong\t1991-03-01\tm\tmusic', '2\tOther\t1990-01-01\ty\tmusic',
            '3\tOther II\t\\N\t\tmusic', '4\tNot music\t2020-01-01\td\tproduction']),
        table('productions_production_author_affiliation_nicks', 'id, production_id, nick_id',
              ['1\t1\t13', '2\t1\t13']),
        table('productions_production_author_nicks', 'id, production_id, nick_id',
              ['1\t1\t10', '2\t1\t11', '3\t1\t10', '4\t2\t12']),
        table('productions_productionlink', 'id, link_class, parameter, production_id', [
            '1\tModlandFile\t/pub/modules/' + A + '\t1',
            '2\tModlandFile\t/pub/modules/' + A + '\t1',
            '3\tModlandFile\t/pub/modules/' + B + '\t2',
            '4\tModlandFile\t/pub/modules/' + B + '\t3',
            '5\tModlandFile\t/pub/modules/' + C + '\t4',
            '6\tOther\t/pub/modules/' + C + '\t1',
            '7\tModlandFile\t/pub/modules/Fasttracker/x.xm\t1']),
        table('sceneorg_file', 'id, path, is_deleted, size', []),
        table('taggit_tag', 'id, name', ['1\tchiptune', '2\twrong']),
        table('taggit_taggeditem', 'id, tag_id, object_id, content_type_id', ['1\t1\t1\t12', '2\t2\t1\t13'])]))

def metadata(ident=1, title='Great Song', authors=None, date='1991-03', groups=None, tags=None, competitions=None):
    value = {'id': ident, 'title': title, 'authors': ['Alice', 'Bob'] if authors is None else authors, 'date': date}
    if groups is not None: value['groups'] = groups
    if tags is not None: value['tags'] = tags
    if competitions is not None: value['competitions'] = competitions
    return value

def response(ident=2, title='New Song', date='2000', groups=()):
    return {'count': 1, 'results': [{'id': ident, 'title': title, 'release_date': date,
             'author_nicks': [{'name': 'Alice'}, {'name': 'Bob'}],
             'author_affiliation_nicks': [{'name': name} for name in groups], 'tags': [], 'competition_placings': []}]}

class SeedTests(unittest.TestCase):
    def test_extracts_only_unique_direct_music_matches_and_date_precision(self):
        seed = demozoo.seed_from_dump(catalogue(A, B, C), fixture_dump(), '2026-12-19')
        self.assertEqual(seed['known'], [A, B, C])
        self.assertEqual(seed['records'], {A: metadata(title='Great\tSong', groups=['Image'], competitions=[{'id':21,'party_id':31,'party':'Party 2026','name':'Chip music','position':2,'ranking':'2','score':'10','event_date':'2026-08-21'}])})
        self.assertEqual(seed['source'], demozoo.DUMP_SOURCE)
        self.assertEqual(demozoo.date_string('1991-03-01', 'y'), '1991')
        self.assertEqual(demozoo.date_string('1991-03-01', 'd'), '1991-03-01')
        self.assertIsNone(demozoo.date_string('2021-02-29', 'd'))
        self.assertIsNone(demozoo.date_string(r'\N', 'd'))

    def test_tags_are_not_required_or_imported(self):
        dump = fixture_dump().getvalue()
        for name in ('django_content_type', 'taggit_tag', 'taggit_taggeditem'):
            dump = re.sub(r'COPY public\.' + name + r' \(.*?\) FROM stdin;\n.*?\\\.\n', '', dump, flags=re.S)
            self.assertNotIn('COPY public.' + name + ' ', dump)
        seed = demozoo.seed_from_dump(catalogue(A, B, C), io.StringIO(dump), '2026-12-19')
        self.assertNotIn('tags', seed['records'][A])
        result = response(); del result['results'][0]['tags']
        self.assertNotIn('tags', demozoo.api_record(result))
        self.assertNotIn('tags', demozoo.record({**metadata(), 'tags': ['ignored']}))
        self.assertNotIn('tag_schema', seed)
        seed['cross_archive_schema'] = 2
        with self.assertRaises(ValueError): demozoo.seed_data(seed)

    def test_prepare_drops_legacy_tags_without_losing_credits_or_placings(self):
        seed = demozoo.seed_from_dump(catalogue(A, B, C), fixture_dump(), '2026-12-19')
        old = demozoo.prepare_index(catalogue(A, B, C), seed)
        old['tracks'][0][2]['tags'] = ['bad tag']
        expected = {k:v for k,v in old['tracks'][0][2].items() if k != 'tags'}
        prepared = demozoo.prepare_index(catalogue(A, B, C), seed, old)
        self.assertEqual(prepared['tracks'][0][2], expected)
        legacy = dict(seed, tag_schema=1); legacy.pop('cross_archive_schema')
        self.assertNotIn('tags', demozoo.seed_data(legacy)[1][A])

    def test_release_affiliations_round_trip_and_legacy_records_remain_valid(self):
        old = metadata()
        self.assertEqual(demozoo.record(old), old)
        groups = demozoo.api_record(response(groups=['Image', 'Image', 'Frantic']))
        self.assertEqual(groups['groups'], ['Image', 'Frantic'])
        self.assertEqual(groups['authors'], ['Alice', 'Bob'])
        broken = response(); del broken['results'][0]['author_affiliation_nicks']
        with self.assertRaises(ValueError): demozoo.api_record(broken)
        with self.assertRaises(ValueError): demozoo.record({**old, 'groups': 'Image'})

    def test_seed_credit_schema_rejects_missing_or_invalid_affiliations(self):
        seed=demozoo.seed_from_dump(catalogue(A,B,C),fixture_dump(),'2026-12-19')
        seed['records'][A].pop('groups')
        with self.assertRaises(ValueError): demozoo.seed_data(seed)
        seed['credit_schema']=2
        with self.assertRaises(ValueError): demozoo.seed_data(seed)

    def test_copy_escapes_and_seed_integrity(self):
        self.assertEqual(demozoo.copy_text(r'a\tb\134c\x21'), 'a\tb\\c!')
        self.assertIsNone(demozoo.copy_text(r'\N'))
        seed = demozoo.seed_from_dump(catalogue(A, B, C), fixture_dump(), '2026-12-19')
        with tempfile.TemporaryDirectory() as directory:
            first, second = Path(directory)/'a.gz', Path(directory)/'b.gz'
            demozoo.write_seed(first, seed); demozoo.write_seed(second, seed)
            self.assertEqual(first.read_bytes(), second.read_bytes())
            self.assertEqual(demozoo.read_seed(first), seed)
        seed['records'][D] = metadata()
        with self.assertRaises(ValueError): demozoo.seed_data(seed)

    def test_checked_in_seed_has_provenance_and_known_match(self):
        seed = demozoo.read_seed('data/demozoo-seed.json.gz')
        known, records = demozoo.seed_data(seed)
        self.assertGreater(len(known), 50000)
        self.assertGreater(len(records), 5000)
        self.assertEqual(seed['exported'], '2026-12-19')
        for path, expected in [('Protracker/Captain/space_debris.mod',
                                {'id': 61233, 'title': 'Space Debris', 'authors': ['Captain'], 'date': '1991-03', 'groups': []}),
                               ('Protracker/Captain/broken dreams.mod',
                                {'id': 6769, 'title': 'Broken Dreams', 'authors': ['Captain'], 'date': '1993-07-31', 'groups': ['Frantic']})]:
            self.assertEqual({k: records[path][k] for k in expected}, expected)
            self.assertNotIn('tags',records[path]);self.assertIsInstance(records[path]['competitions'],list)
        example=records['Protracker/Virgill/that meme again.mod']
        self.assertEqual(example['id'],396564);self.assertEqual(example['date'],'2026-08-22')
        self.assertNotIn('tags',example);self.assertEqual(example['competitions'][0]['party'],'Evoke 2026')
        self.assertEqual(example['competitions'][0]['ranking'],'2');self.assertEqual(example['match']['kind'],'sceneorg')
        self.assertEqual(seed['credit_schema'],1);self.assertEqual(seed['cross_archive_schema'],1);self.assertEqual(seed['competition_schema'],1)

    def test_rejects_incomplete_and_out_of_order_dump(self):
        with self.assertRaises(ValueError): demozoo.seed_from_dump(catalogue(A), io.StringIO(''), '2026-12-19')
        with self.assertRaises(ValueError):
            demozoo.seed_from_dump(catalogue(A), io.StringIO(table('productions_productionlink', 'id', [])), '2026-12-19')
        truncated = fixture_dump().getvalue().split('COPY public.sceneorg_file', 1)[0] + 'COPY public.sceneorg_file (id, path, is_deleted, size) FROM stdin;\n'
        with self.assertRaises(ValueError): demozoo.seed_from_dump(catalogue(A), io.StringIO(truncated), '2026-12-19')

class MergeTests(unittest.TestCase):
    def setUp(self):
        self.seed = {'version': 1, 'source': demozoo.DUMP_SOURCE, 'exported': '2026-12-19',
                     'known': [A, B, C], 'records': {A: metadata()}}

    def test_first_run_adds_seed_and_only_queues_new_paths(self):
        result = demozoo.prepare_index(catalogue(A, B, D), self.seed, catalogue(A, B, C))
        self.assertEqual(result['tracks'], [[A, 123, metadata()], [B, 123], [D, 123]])
        self.assertEqual(result['demozoo']['pending'], [D])

    def test_published_state_preserved_across_builds_and_pending_survives(self):
        previous = demozoo.prepare_index(catalogue(A, B, D), self.seed)
        result = demozoo.prepare_index(catalogue(A, B, D, E), self.seed, previous)
        self.assertEqual(result['tracks'][0], [A, 123, metadata()])
        self.assertEqual(result['demozoo']['pending'], [D, E])
        # A checked no-match remains checked; a removed/re-added path is new.
        previous['demozoo']['pending'] = []
        previous['tracks'][0].append('invalid')
        with self.assertRaises(ValueError): demozoo.prepare_index(catalogue(A), self.seed, previous)

    def test_preserves_new_results_and_does_not_restore_stale_seed_values(self):
        previous = {'source': demozoo.SOURCE,
                    'tracks': [[A, 123], [B, 123], [D, 123, metadata(2)]],
                    'demozoo': {'version': 1, 'pending': []}}
        result = demozoo.prepare_index(catalogue(A, B, D, E), self.seed, previous)
        self.assertEqual(result['tracks'], [[A, 123], [B, 123], [D, 123, metadata(2)], [E, 123]])
        self.assertEqual(result['demozoo']['pending'], [E])
        without_d = demozoo.prepare_index(catalogue(A, B), self.seed, previous)
        self.assertEqual(demozoo.prepare_index(catalogue(A, B, D), self.seed, without_d)['demozoo']['pending'], [D])

    def test_backfills_only_unchanged_legacy_matches(self):
        seed = {'version':1, 'credit_schema':1, 'source':demozoo.DUMP_SOURCE, 'exported':'2026-12-19',
                'known':[A,B,C], 'records':{A:metadata(groups=['Image']), B:metadata(2, groups=['Frantic'])}}
        previous = {'source':demozoo.SOURCE,
            'tracks':[[A,123,metadata()], [B,123,metadata(2,title='Changed')], [C,123,metadata(3)]],
            'demozoo':{'version':1,'pending':[], 'cursor':'2027-01-02T00:00:00Z', 'reconciled':'2026-12-19',
                       'window':{'since':'2027-01-01T23:00:00Z','until':'2027-01-03T00:00:00Z','phase':'updated','page':2}}}
        result=demozoo.prepare_index(catalogue(A,B,C),seed,previous)
        self.assertEqual(result['demozoo']['cursor'],'2026-12-19T00:00:00Z')
        self.assertNotIn('window',result['demozoo'])
        self.assertEqual(result['tracks'][0][2]['groups'],['Image'])
        self.assertNotIn('groups',result['tracks'][1][2])
        self.assertNotIn('groups',result['tracks'][2][2])
        self.assertEqual(result['demozoo']['pending'],[B,C])
        # An explicitly empty byline is not overwritten by a stale seed.
        previous['tracks'][0][2]['groups']=[]
        result=demozoo.prepare_index(catalogue(A,B,C),seed,previous)
        self.assertEqual(result['tracks'][0][2]['groups'],[])

    def test_excluded_legacy_records_are_never_queued(self):
        seed={'version':1,'credit_schema':1,'source':demozoo.DUMP_SOURCE,'exported':'2026-12-19',
              'known':[A,B],'records':{A:metadata(groups=['Image'])}}
        previous={'source':demozoo.SOURCE,'tracks':[[A,123],[B,123,metadata(2)]],
                  'demozoo':{'version':1,'pending':[],'excluded':[A]}}
        result=demozoo.prepare_index(catalogue(A,B),seed,previous)
        self.assertEqual(result['demozoo']['pending'],[B])
        self.assertEqual(result['tracks'][0],[A,123])

    def test_rejects_invalid_previous_state_and_incomplete_catalogues(self):
        for prev in [
            {'source': demozoo.SOURCE, 'tracks': [[A, 123]], 'demozoo': {'version': 2, 'pending': []}},
            {'source': demozoo.SOURCE, 'tracks': [[A, 123]], 'demozoo': {'version': 1, 'pending': [D]}},
            {'source': demozoo.SOURCE, 'tracks': [[A, 123]], 'demozoo': {'version': 1, 'pending': [A, A]}},
            {'source': 'wrong', 'tracks': [[A, 123]]},
        ]:
            with self.subTest(prev=prev), self.assertRaises(ValueError):
                demozoo.prepare_index(catalogue(A), self.seed, prev)
        with self.assertRaises(ValueError): demozoo.prepare_index(catalogue(A), self.seed, min_tracks=2)
        with self.assertRaises(ValueError): demozoo.index_paths(catalogue(A, A))

class UpdateTests(unittest.TestCase):
    def index(self):
        return {'source': demozoo.SOURCE, 'tracks': [[A, 123, metadata()], [D, 123], [E, 123], [F, 123]],
                'demozoo': {'version': 1, 'pending': [D, E, F]}}

    def test_paths_encoded_once_as_exact_modland_url(self):
        parsed = urllib.parse.urlsplit(demozoo.query_url(D))
        params = urllib.parse.parse_qs(parsed.query)
        self.assertEqual(params['link_url'], ['https://modland.com/pub/modules/' + D])
        self.assertEqual(params['supertype'], ['music'])
        self.assertIn('author_affiliation_nicks', params['fields'][0]);self.assertNotIn('tags', params['fields'][0].split(','))
        with self.assertRaises(ValueError): demozoo.query_url('Other/A/track.xm')

    def test_bounded_selective_lookups_and_at_least_one_second_between(self):
        calls, sleeps = [], []
        def fetch(url, key):
            calls.append((url, key))
            return response() if len(calls) == 1 else {'count': 0, 'results': []}
        result, count, failed = demozoo.update_index(self.index(), 'private', limit=2, fetcher=fetch, sleeper=sleeps.append)
        self.assertEqual((count, failed), (2, False))
        self.assertEqual(sleeps, [1.1])
        self.assertEqual(result['tracks'][1], [D, 123, metadata(2, title='New Song', date='2000', groups=[], competitions=[])])
        self.assertEqual(result['tracks'][2], [E, 123])
        self.assertEqual(result['demozoo']['pending'], [F])
        self.assertTrue(all(urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)['link_url'][0].endswith(path)
                            for (url, _), path in zip(calls, [D, E])))
        with self.assertRaises(ValueError): demozoo.update_index(self.index(), 'private', interval=.9)

    def test_ambiguous_and_empty_are_checked_but_errors_remain_pending(self):
        def fetch(url, key):
            path = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)['link_url'][0]
            if path.endswith(D): return {'count': 2, 'results': [{'id': 1}, {'id': 2}]}
            raise urllib.error.URLError('unavailable')
        sleeps=[]
        result, count, failed = demozoo.update_index(self.index(), 'private', fetcher=fetch, sleeper=sleeps.append)
        self.assertEqual((count, failed), (1, True))
        self.assertEqual(result['demozoo']['pending'], [E, F])
        self.assertEqual(result['tracks'][0], [A, 123, metadata()])
        self.assertEqual(sleeps, [1.1])
        result, count, failed = demozoo.update_index(self.index(), '', fetcher=lambda *args: self.fail('request made'))
        self.assertEqual((count, failed), (0, False))
        self.assertEqual(result['demozoo']['pending'], [D, E, F])

    def test_authorization_is_not_sent_to_redirect_targets(self):
        requests = []
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                requests.append((self.path, self.headers.get('Authorization')))
                if self.path == '/redirect':
                    self.send_response(302)
                    self.send_header('Location', '/target')
                    self.end_headers()
                else:
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(b'{}')
            def log_message(self, *_args): pass
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        url = f'http://127.0.0.1:{server.server_port}/redirect'
        with self.assertRaises(urllib.error.HTTPError):
            demozoo.fetch_json(url, 'test-key')
        self.assertEqual(requests, [('/redirect', 'Api-Key test-key')])
        self.assertEqual(demozoo.fetch_json(url), {})
        self.assertEqual(requests[-1], ('/target', None))

    def test_system_curl_fallback_hides_key_from_arguments_and_disallows_redirects(self):
        opener = mock.Mock()
        opener.open.side_effect = urllib.error.URLError(ssl.SSLCertVerificationError('no local CA'))
        result = subprocess.CompletedProcess([], 0, stdout=b'{}')
        with mock.patch.object(demozoo.urllib.request, 'build_opener', return_value=opener), \
             mock.patch.object(demozoo.subprocess, 'run', return_value=result) as run:
            self.assertEqual(demozoo.fetch_json('https://demozoo.org/api/v1/', 'test-secret'), {})
        args, kwargs = run.call_args
        self.assertNotIn('test-secret', ' '.join(args[0]))
        self.assertIn(b'Authorization: Api-Key test-secret', kwargs['input'])
        self.assertIn('--max-redirs', args[0])
        self.assertEqual(args[0][args[0].index('--max-redirs') + 1], '0')

    def test_invalid_data_does_not_clear_pending(self):
        for value in [{'count': 0, 'results': [{'id': 1}]}, {'count': 1, 'results': []},
                      response(date='1991-02-29'), {'count': -1, 'results': []}]:
            with self.subTest(value=value):
                result, count, failed = demozoo.update_index(self.index(), 'private', fetcher=lambda *args: value)
                self.assertEqual((count, failed), (0, True))
                self.assertEqual(result['demozoo']['pending'], [D, E, F])


def timestamp(text):
    return demozoo.utc_time(text)


def change_page(*items, next_url=None, count=None):
    return {'count': len(items) if count is None else count, 'results': list(items), 'next': next_url}


def changed(ident, downloads=(), external=()):
    def link(url): return {'link_class': 'ModlandFile', 'url': url}
    return {'id': ident, 'download_links': [link(u) for u in downloads],
            'external_links': [link(u) for u in external]}


def modurl(path):
    return 'https://ftp.modland.com/pub/modules/' + urllib.parse.quote(path, safe='/')


class ChangeFeedTests(unittest.TestCase):
    def index(self, pending=None):
        return {'source': demozoo.SOURCE,
                'tracks': [[A, 123, metadata()], [B, 123, metadata(2)], [C, 123], [D, 123], [E, 123], [F, 123]],
                'demozoo': {'version': 1, 'pending': list(pending or []),
                            'cursor': '2027-01-01T00:00:00Z', 'reconciled': '2026-12-19'}}

    def test_prepare_preserves_metadata_during_pending_recheck(self):
        seed = {'version': 1, 'source': demozoo.DUMP_SOURCE, 'exported': '2026-12-19',
                'known': [A, B], 'records': {A: metadata()}}
        previous = self.index([A])
        previous['demozoo']['window'] = {'since': '2026-12-31T23:00:00Z',
            'until': '2027-01-02T00:00:00Z', 'phase': 'updated', 'page': 2}
        result = demozoo.prepare_index(catalogue(A, B, C), seed, previous)
        self.assertEqual(result['tracks'][0], [A, 123, metadata()])
        self.assertEqual(result['demozoo']['pending'], [A])
        self.assertEqual(result['demozoo']['window']['page'], 2)
        self.assertEqual(result['demozoo']['cursor'], '2027-01-01T00:00:00Z')

    def test_change_pages_queue_only_indexed_mods_and_verify_exact_matches(self):
        calls, sleeps = [], []
        def fetch(url, key):
            calls.append(url)
            self.assertEqual(key, 'private')
            params = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
            if 'updated_since' in params:
                self.assertEqual(params['supertype'], ['music'])
                self.assertEqual(params['updated_since'], ['2026-12-31T23:00:00Z'])
                self.assertEqual(params['updated_before'], ['2027-01-02T03:55:00Z'])
                return change_page(changed(1), changed(2, [modurl(E)]),
                    changed(88, [modurl('Fasttracker/Q/song.xm')], [modurl(F)]))
            if 'added_since' in params:
                return change_page(changed(88, [modurl(F)]))
            path = params['link_url'][0].removeprefix('https://modland.com/pub/modules/')
            if path == A: return {'count': 0, 'results': []}
            if path == B: return {'count': 2, 'results': [{'id': 1}, {'id': 2}]}
            return response(ident={D: 4, E: 5, F: 6}[path], title='Matched')
        result, attempts, failed = demozoo.sync_index(self.index([D]), 'private',
            now=timestamp('2027-01-02T04:00:00Z'), limit=10, fetcher=fetch, sleeper=sleeps.append)
        self.assertEqual((attempts, failed), (7, False))
        self.assertEqual(sleeps, [1.1] * attempts)
        self.assertEqual(result['demozoo']['cursor'], '2027-01-02T03:55:00Z')
        self.assertNotIn('window', result['demozoo'])
        self.assertEqual(result['demozoo']['pending'], [])
        rows = {r[0]: r for r in result['tracks']}
        self.assertEqual(rows[A], [A, 123])  # old link was removed
        self.assertEqual(rows[B], [B, 123])  # ambiguous, so do not guess
        self.assertEqual(rows[C], [C, 123])  # unrelated entries ignored
        for p, ident in ((D, 4), (E, 5), (F, 6)):
            self.assertEqual(rows[p][2]['id'], ident)
        self.assertEqual(result['demozoo']['budget'], {'day': '2027-01-02', 'used': 7})
        self.assertTrue(all(url.startswith(demozoo.API) for url in calls))

    def test_checkpoints_paginated_windows_and_reconstructs_next_url(self):
        urls, sleeps = [], []
        def first(url, _key):
            urls.append(url)
            params = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
            if params['page'] == ['1']:
                return change_page(*[changed(1) for _ in range(100)], next_url='https://untrusted.example/steal', count=101)
            raise urllib.error.URLError('temporary failure')
        result, attempts, failed = demozoo.sync_index(self.index(), 'private',
            now=timestamp('2027-01-02T04:00:00Z'), limit=8, fetcher=first, sleeper=sleeps.append)
        self.assertEqual((attempts, failed), (2, True))
        self.assertTrue(all(url.startswith(demozoo.API) for url in urls))
        self.assertEqual(result['demozoo']['window']['page'], 2)
        self.assertEqual(result['demozoo']['pending'], [A])
        self.assertEqual(result['tracks'][0], [A, 123, metadata()])
        self.assertEqual(result['demozoo']['cursor'], '2027-01-01T00:00:00Z')
        def second(url, _key):
            params=urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
            if 'updated_since' in params:
                self.assertEqual(params['page'], ['2'])
                return change_page(changed(1), count=101)
            if 'added_since' in params: return change_page()
            return response(1, title='Refreshed')
        resumed, attempts, failed = demozoo.sync_index(result, 'private',
            now=timestamp('2027-01-02T05:00:00Z'), limit=8, fetcher=second, sleeper=sleeps.append)
        self.assertEqual((attempts, failed), (3, False))
        self.assertEqual(resumed['demozoo']['budget']['used'], 5)
        self.assertEqual(resumed['demozoo']['pending'], [])
        self.assertEqual(resumed['tracks'][0][2]['title'], 'Refreshed')
        self.assertEqual(resumed['demozoo']['cursor'], '2027-01-02T03:55:00Z')
        self.assertNotIn('window', resumed['demozoo'])

    def test_budget_exhaustion_preserves_page_and_allows_pending_checks(self):
        calls=[]
        def fetch(url, _key):
            params=urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
            calls.append(params)
            if 'updated_since' in params:
                return change_page(*[changed(88) for _ in range(100)],next_url='https://demozoo.org/api/v1/?page=next',count=500)
            return response()
        result,attempts,failed=demozoo.sync_index(self.index([D,E]),'private',
            now=timestamp('2027-01-02T04:00:00Z'),limit=4,fetcher=fetch,sleeper=lambda _t:None)
        self.assertEqual((attempts,failed),(4,False))
        self.assertEqual([call.get('page') for call in calls[:2]],[['1'],['2']])
        self.assertEqual(result['demozoo']['window']['page'],3)
        self.assertEqual(result['demozoo']['cursor'],'2027-01-01T00:00:00Z')
        self.assertEqual(result['demozoo']['pending'],[])
        self.assertEqual(result['demozoo']['budget']['used'],4)

    def test_disappearing_page_restarts_bounded_phase(self):
        index = self.index()
        index['demozoo']['window']={'since':'2026-12-31T23:00:00Z',
            'until':'2027-01-02T00:00:00Z', 'phase':'updated', 'page':2}
        def fetch(url, _key): raise urllib.error.HTTPError(url, 404, 'page gone', None, None)
        result, attempts, failed = demozoo.sync_index(index, 'private',
            now=timestamp('2027-01-02T04:00:00Z'), fetcher=fetch, sleeper=lambda _t: None)
        self.assertEqual((attempts, failed), (1, True))
        self.assertEqual(result['demozoo']['window']['page'], 1)
        self.assertEqual(result['demozoo']['cursor'], '2027-01-01T00:00:00Z')

    def test_budget_is_shared_across_feed_lookups_and_reruns(self):
        index = self.index([D, E, F])
        calls=[]
        def fetch(url, _key):
            calls.append(url)
            params=urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
            if 'updated_since' in params or 'added_since' in params: return change_page()
            return response()
        result, attempts, failed = demozoo.sync_index(index, 'private',
            now=timestamp('2027-01-02T04:00:00Z'), limit=4, fetcher=fetch, sleeper=lambda _t:None)
        self.assertEqual((attempts, failed), (4, False))
        self.assertEqual(result['demozoo']['budget']['used'], 4)
        self.assertEqual(result['demozoo']['pending'], [F])
        same, attempts, failed = demozoo.sync_index(result, 'private',
            now=timestamp('2027-01-02T05:00:00Z'), limit=4, fetcher=fetch, sleeper=lambda _t:None)
        self.assertEqual((attempts, failed), (0, False))
        self.assertEqual(same['demozoo']['pending'], [F])
        tomorrow, attempts, failed = demozoo.sync_index(same, 'private',
            now=timestamp('2027-01-03T04:00:00Z'), limit=4, fetcher=fetch, sleeper=lambda _t:None)
        self.assertEqual((attempts, failed), (3, False))
        self.assertEqual(tomorrow['demozoo']['budget']['used'], 3)
        self.assertEqual(tomorrow['demozoo']['pending'], [])
        with self.assertRaises(ValueError): demozoo.sync_index(self.index(), 'private', limit=41)

    def test_no_key_and_invalid_feed_never_advance_checkpoint(self):
        index = self.index([D])
        result, attempts, failed = demozoo.sync_index(index, '', now=timestamp('2027-01-02T04:00:00Z'),
            fetcher=lambda *_: self.fail('unexpected network request'))
        self.assertEqual((attempts, failed), (0, False))
        self.assertEqual(result['demozoo']['pending'], [D])
        self.assertEqual(result['demozoo']['cursor'], '2027-01-01T00:00:00Z')
        bad = {'count': 1, 'results': [{'id': 9, 'download_links': [], 'external_links': None}], 'next': None}
        result, attempts, failed = demozoo.sync_index(index, 'private', now=timestamp('2027-01-02T04:00:00Z'),
            fetcher=lambda *_:bad, sleeper=lambda _t:None)
        self.assertEqual((attempts, failed), (1, True))
        self.assertEqual(result['demozoo']['cursor'], '2027-01-01T00:00:00Z')
        self.assertEqual(result['demozoo']['pending'], [D])

    def test_incomplete_change_pages_do_not_advance_checkpoint(self):
        for bad in [
            {'count':1,'results':[changed(1)]},
            {'count':101,'results':[changed(1)],'next':None},
            {'count':1,'results':[changed(1)],'next':''},
            {'count':101,'results':[changed(1)],'next':'https://demozoo.org/api/v1/?page=2'},
        ]:
            with self.subTest(bad=bad):
                result,attempts,failed=demozoo.sync_index(self.index(),'private',
                    now=timestamp('2027-01-02T04:00:00Z'),fetcher=lambda *_:bad,sleeper=lambda _t:None)
                self.assertEqual((attempts,failed),(1,True))
                self.assertEqual(result['demozoo']['cursor'],'2027-01-01T00:00:00Z')
                self.assertEqual(result['demozoo']['window']['page'],1)

    def test_exact_lookup_failure_keeps_metadata_and_rotates_queue(self):
        index=self.index([A,D])
        index['demozoo']['cursor']='2027-01-02T03:55:00Z'
        def fail(url, _key): raise urllib.error.URLError('unavailable')
        result, attempts, failed = demozoo.sync_index(index, 'private',
            now=timestamp('2027-01-02T04:00:00Z'), fetcher=fail, sleeper=lambda _t:None)
        self.assertEqual((attempts, failed), (1, True))
        self.assertEqual(result['demozoo']['pending'], [D,A])
        self.assertEqual(result['tracks'][0], [A,123,metadata()])


class ExclusionTests(unittest.TestCase):
    def index(self):
        return {'source':demozoo.SOURCE,
            'tracks':[[A,123,metadata()],[B,123,metadata(2)],[D,123]],
            'demozoo':{'version':1,'pending':[D],'cursor':'2027-01-01T00:00:00Z',
                       'reconciled':'2026-12-19'}}

    def test_exclusion_omits_metadata_and_reenable_queues_a_fresh_lookup(self):
        excluded=demozoo.apply_exclusions(self.index(),{'version':1,'paths':[A,D]})
        self.assertEqual(excluded['tracks'],[[A,123],[B,123,metadata(2)],[D,123]])
        self.assertEqual(excluded['demozoo']['excluded'],[A,D])
        self.assertEqual(excluded['demozoo']['pending'],[])
        restored=demozoo.apply_exclusions(excluded,{'version':1,'paths':[D]})
        self.assertEqual(restored['demozoo']['excluded'],[D])
        self.assertEqual(restored['demozoo']['pending'],[A])
        self.assertEqual(restored['tracks'][0],[A,123])

    def test_change_feed_never_queries_an_excluded_path(self):
        excluded=demozoo.apply_exclusions(self.index(),{'version':1,'paths':[A,D]})
        calls=[]
        def fetch(url,_key):
            calls.append(url)
            params=urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
            if 'updated_since' in params:return change_page(changed(1,[modurl(A)]))
            if 'added_since' in params:return change_page()
            self.fail('excluded path was queried')
        result,count,failed=demozoo.sync_index(excluded,'private',
            now=timestamp('2027-01-02T04:00:00Z'),fetcher=fetch,sleeper=lambda _t:None)
        self.assertEqual((count,failed),(2,False))
        self.assertEqual(result['tracks'][0],[A,123])
        self.assertEqual(result['demozoo']['pending'],[])

    def test_reconciliation_respects_exclusions(self):
        index=demozoo.apply_exclusions(self.index(),{'version':1,'paths':[A]})
        def download(path):
            with gzip.open(path,'wt',encoding='utf-8') as f:f.write(fixture_dump().getvalue())
            return timestamp('2027-02-19T02:38:00Z')
        result,status=demozoo.reconcile_index(index,now=timestamp('2027-02-19T03:17:00Z'),downloader=download)
        self.assertEqual(status,'updated')
        self.assertEqual(result['tracks'][0],[A,123])
        self.assertEqual(result['demozoo']['excluded'],[A])

    def test_exclusions_survive_refresh_and_reject_invalid_paths(self):
        seed={'version':1,'source':demozoo.DUMP_SOURCE,'exported':'2026-12-19',
              'known':[A,B],'records':{A:metadata()}}
        previous=demozoo.apply_exclusions(self.index(),{'version':1,'paths':[A]})
        current=demozoo.prepare_index(catalogue(A,B,D,E),seed,previous)
        self.assertEqual(current['demozoo']['excluded'],[A])
        self.assertEqual(current['tracks'][0],[A,123])
        self.assertEqual(current['demozoo']['pending'],[D,E])
        for bad in [{'version':2,'paths':[]},{'version':1,'paths':[A,A]},
                    {'version':1,'paths':['Protracker/../private.mod']},
                    {'version':1,'paths':['Other/x.mod']}]:
            with self.subTest(bad=bad),self.assertRaises(ValueError):demozoo.apply_exclusions(self.index(),bad)

    def test_excluded_file_is_not_needed_in_the_published_site(self):
        data=json.loads(Path('data/demozoo-exclusions.json').read_text())
        self.assertEqual(data,{'version':1,'paths':[]})


class PipelineTests(unittest.TestCase):
    def test_cli_prepares_excludes_and_keeps_pending_without_a_key(self):
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory); index=folder/'index.json'; seed_path=folder/'seed.gz'; exclusions=folder/'omit.json'
            index.write_text(json.dumps(catalogue(A,B,D)))
            seed={'version':1,'source':demozoo.DUMP_SOURCE,'exported':'2026-12-19',
                  'known':[A,B],'records':{A:metadata()}}
            demozoo.write_seed(seed_path,seed)
            exclusions.write_text(json.dumps({'version':1,'paths':[A]}))
            env=os.environ.copy();env.pop('DEMOZOO_API_KEY',None)
            def run(*args):
                return subprocess.run([sys.executable,'tools/demozoo.py',*map(str,args)],
                                      env=env,check=True,text=True,capture_output=True).stdout
            run('prepare','--index',index,'--seed',seed_path,'--output',index)
            run('exclude','--index',index,'--file',exclusions)
            self.assertIn('No Demozoo key',run('sync','--index',index))
            result=json.loads(index.read_text())
            self.assertEqual(result['tracks'],[[A,123],[B,123],[D,123]])
            self.assertEqual(result['demozoo']['pending'],[D])
            self.assertEqual(result['demozoo']['excluded'],[A])
            self.assertEqual(result['demozoo']['cursor'],'2026-12-19T00:00:00Z')
            self.assertRegex(run('check-reconcile','--index',index),r'^due=(true|false)\n$')


class ReconciliationTests(unittest.TestCase):
    def index(self):
        return {'source': demozoo.SOURCE,
            'tracks': [[A, 123, metadata(title='Old')], [B, 123, metadata(2)], [C, 123]],
            'demozoo': {'version': 1, 'pending': [C], 'cursor': '2027-02-19T02:00:00Z',
                'reconciled': '2026-12-19', 'budget': {'day': '2027-02-19', 'used': 3},
                'window': {'since': '2027-02-19T01:00:00Z', 'until': '2027-02-19T03:00:00Z',
                           'phase': 'added', 'page': 1}}}

    def test_two_calendar_months_and_month_ends(self):
        self.assertEqual(demozoo.months_after(dt.date(2026,12,19),2),dt.date(2027,2,19))
        self.assertEqual(demozoo.months_after(dt.date(2026,12,31),2),dt.date(2027,2,28))
        self.assertEqual(demozoo.months_after(dt.date(2027,12,31),2),dt.date(2028,2,29))
        self.assertEqual(demozoo.months_after(dt.date(2027,1,31),2),dt.date(2027,3,31))
        result,status=demozoo.reconcile_index(self.index(),now=timestamp('2027-02-18T03:17:00Z'),
            downloader=lambda _path:self.fail('not due'))
        self.assertEqual(status,'not-due')
        self.assertEqual(result['tracks'][0][2]['title'],'Old')

    def test_attempt_marker_requires_seven_days_between_large_downloads(self):
        with tempfile.TemporaryDirectory() as directory:
            marker=Path(directory)/'attempt'
            self.assertTrue(demozoo.attempt_due(marker,timestamp('2027-02-19T03:17:00Z')))
            marker.write_text('2027-02-19T03:17:00Z\n')
            self.assertFalse(demozoo.attempt_due(marker,timestamp('2027-02-26T03:16:59Z')))
            self.assertTrue(demozoo.attempt_due(marker,timestamp('2027-02-26T03:17:00Z')))
            with self.assertRaises(ValueError): demozoo.attempt_due(marker,timestamp('2027-02-18T03:17:00Z'))
            marker.write_text('not a timestamp')
            with self.assertRaises(ValueError): demozoo.attempt_due(marker,timestamp('2027-02-26T03:17:00Z'))

    def test_full_snapshot_supersedes_an_old_change_backlog(self):
        original=self.index()
        original['demozoo']['cursor']='2027-01-01T00:00:00Z'
        original['demozoo'].pop('window')
        def download(path):
            with gzip.open(path,'wt',encoding='utf-8') as f:f.write(fixture_dump().getvalue())
            return timestamp('2027-02-19T02:38:00Z')
        result,status=demozoo.reconcile_index(original,now=timestamp('2027-02-19T03:17:00Z'),downloader=download)
        self.assertEqual(status,'updated')
        self.assertEqual(result['demozoo']['cursor'],'2027-02-18T02:38:00Z')

    def test_success_reconciles_and_rewinds_delta_safely(self):
        seen=[]
        def download(path):
            seen.append(path)
            with gzip.open(path,'wt',encoding='utf-8') as f:f.write(fixture_dump().getvalue())
            return timestamp('2027-02-19T02:38:00Z')
        result,status=demozoo.reconcile_index(self.index(),now=timestamp('2027-02-19T03:17:00Z'),downloader=download)
        self.assertEqual(status,'updated')
        self.assertEqual(result['tracks'], [[A,123,metadata(title='Great\tSong',groups=['Image'],competitions=[{'id':21,'party_id':31,'party':'Party 2026','name':'Chip music','position':2,'ranking':'2','score':'10','event_date':'2026-08-21'}])],[B,123],[C,123]])
        self.assertEqual(result['demozoo']['pending'],[C])
        self.assertEqual(result['demozoo']['cursor'],'2027-02-18T02:38:00Z')
        self.assertEqual(result['demozoo']['reconciled'],'2027-02-19')
        self.assertEqual(result['demozoo']['budget']['used'],3)
        self.assertNotIn('window',result['demozoo'])
        self.assertFalse(seen[0].exists())

    def test_failed_stale_corrupt_or_incomplete_snapshot_keeps_previous(self):
        import copy
        for kind in ('failure','stale','future','corrupt','incomplete'):
            with self.subTest(kind=kind):
                original=self.index(); before=copy.deepcopy(original)
                def download(path):
                    if kind=='failure': raise OSError('unavailable')
                    if kind=='corrupt': path.write_bytes(b'not gzip')
                    else:
                        with gzip.open(path,'wt',encoding='utf-8') as f:
                            f.write('incomplete' if kind=='incomplete' else fixture_dump().getvalue())
                    return timestamp({'stale':'2026-12-01T00:00:00Z',
                                      'future':'2027-02-20T00:00:00Z'}.get(kind,'2027-02-19T02:38:00Z'))
                result,status=demozoo.reconcile_index(original,now=timestamp('2027-02-19T03:17:00Z'),downloader=download)
                self.assertEqual(status,'failed');self.assertEqual(original,before)
                self.assertEqual(result['tracks'],before['tracks'])
                self.assertEqual(result['demozoo']['cursor'],before['demozoo']['cursor'])
                self.assertEqual(result['demozoo']['reconciled'],before['demozoo']['reconciled'])
                self.assertEqual(result['demozoo']['retry_after'],'2027-02-26')
                backoff,again=demozoo.reconcile_index(result,now=timestamp('2027-02-25T03:17:00Z'),
                    downloader=lambda _path:self.fail('retried too soon'))
                self.assertEqual(again,'not-due');self.assertEqual(backoff,result)

    def test_suspiciously_small_match_count_does_not_replace_data(self):
        import copy
        original=self.index()
        for i in range(100):original['tracks'].append([f'Protracker/X/{i}.mod',123,metadata(i+100)])
        before=copy.deepcopy(original)
        def download(path):
            with gzip.open(path,'wt',encoding='utf-8') as f:f.write(fixture_dump().getvalue())
            return timestamp('2027-02-19T02:38:00Z')
        result,status=demozoo.reconcile_index(original,now=timestamp('2027-02-19T03:17:00Z'),downloader=download)
        self.assertEqual(status,'failed');self.assertEqual(original,before)
        self.assertEqual(result['tracks'],before['tracks']);self.assertEqual(result['demozoo']['retry_after'],'2027-02-26')

    def test_download_does_not_use_a_redirects_stale_timestamp(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'export.gz'
            def run(args,**_kwargs):
                Path(args[args.index('-D')+1]).write_text(
                    'HTTP/1.1 302 Found\nLast-Modified: Fri, 19 Feb 2027 02:38:00 GMT\n\n'
                    'HTTP/2 200\nContent-Type: application/gzip\n\n')
                path.write_bytes(b'fixture')
                return subprocess.CompletedProcess(args,0)
            with mock.patch.object(demozoo.subprocess,'run',side_effect=run):
                with self.assertRaises(ValueError): demozoo.download_export(path)
            self.assertFalse(path.with_name(path.name+'.headers').exists())

    def test_download_uses_https_and_reads_snapshot_time(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'export.gz'
            def run(args,**_kwargs):
                self.assertEqual(args[-1],demozoo.DUMP_SOURCE)
                self.assertIn('--proto-redir',args)
                Path(args[args.index('-D')+1]).write_text('HTTP/2 200\nLast-Modified: Fri, 19 Feb 2027 02:38:00 GMT\n\n')
                path.write_bytes(b'fixture')
                return subprocess.CompletedProcess(args,0)
            with mock.patch.object(demozoo.subprocess,'run',side_effect=run):
                self.assertEqual(demozoo.download_export(path),timestamp('2027-02-19T02:38:00Z'))
            self.assertFalse(path.with_name(path.name+'.headers').exists())

if __name__ == '__main__': unittest.main()

class CrossArchiveTests(unittest.TestCase):
    path = 'Protracker/Alice/loop song.mod'
    source = '/party/loop file.mod'
    def catalogue(self, *paths):
        return {'source': demozoo.SOURCE, 'tracks': [[p, 4096] for p in (paths or (self.path,))]}
    def dump(self, extra_production='', extra_author='', extra_link='', extra_file='', deleted='f', direct=''):
        return io.StringIO(''.join([
            table('django_content_type','id, app_label, model',['12\tproductions\tproduction']),
            table('parties_competition','id, party_id, name',[]),
            table('parties_competitionplacing','id, competition_id, production_id, ranking, "position", score',[]),
            table('parties_party','id, name, start_date_date, start_date_precision',[]),
            table('demoscene_nick','id, name',['10\tAlice']),
            table('productions_production','id, title, release_date_date, release_date_precision, supertype',
                  ['1\tLoop Song\t2020-01-01\ty\tmusic'] + ([extra_production] if extra_production else [])),
            table('productions_production_author_affiliation_nicks','id, production_id, nick_id',[]),
            table('productions_production_author_nicks','id, production_id, nick_id',['1\t1\t10']+([extra_author] if extra_author else [])),
            table('productions_productionlink','id, link_class, parameter, production_id',
                  ['1\tSceneOrgFile\t'+self.source+'\t1']+([extra_link] if extra_link else [])+([direct] if direct else [])),
            table('sceneorg_file','id, path, is_deleted, size',['1\t'+self.source+'\t'+deleted+'\t4096']+([extra_file] if extra_file else [])),
            table('taggit_tag','id, name',['1\tstyle']),
            table('taggit_taggeditem','id, tag_id, object_id, content_type_id',['1\t1\t1\t12'])]))
    def test_cross_archive_requires_unique_title_size_and_credited_artist(self):
        seed = demozoo.seed_from_dump(self.catalogue(),self.dump(),'2026-12-19')
        value = seed['records'][self.path]
        self.assertEqual(value['match'],{'kind':'sceneorg','path':self.source,'size':4096})
        self.assertNotIn('tags',value);self.assertEqual(value['competitions'],[])
        self.assertEqual(demozoo.seed_from_dump(self.catalogue(),self.dump(deleted='t'),'2026-12-19')['records'],{})
        self.assertEqual(demozoo.seed_from_dump(self.catalogue('Protracker/Bob/loop song.mod'),self.dump(),'2026-12-19')['records'],{})
        self.assertEqual(demozoo.seed_from_dump(self.catalogue(self.path,'Protracker/Alice/nested/loop_song.mod'),self.dump(),'2026-12-19')['records'],{})
    def test_conflicting_records_do_not_get_matched(self):
        dump=self.dump(extra_production='2\tLoop Song\t2020-01-01\ty\tmusic',extra_author='2\t2\t10',
                       extra_link='2\tSceneOrgFile\t/party/other.mod\t2',extra_file='2\t/party/other.mod\tf\t4096')
        self.assertEqual(demozoo.seed_from_dump(self.catalogue(),dump,'2026-12-19')['records'],{})
        dump=self.dump(extra_production='2\tOther\t2020-01-01\ty\tmusic',
                       direct='2\tModlandFile\t/pub/modules/'+self.path+'\t2')
        self.assertEqual(demozoo.seed_from_dump(self.catalogue(),dump,'2026-12-19')['records'],{})
    def test_direct_link_takes_priority_when_it_agrees(self):
        seed=demozoo.seed_from_dump(self.catalogue(),self.dump(direct='2\tModlandFile\t/pub/modules/'+self.path+'\t1'),'2026-12-19')
        self.assertNotIn('match',seed['records'][self.path])
    def test_selective_recheck_validates_identity_title_and_composer(self):
        value=demozoo.seed_from_dump(self.catalogue(),self.dump(),'2026-12-19')['records'][self.path]
        row=[self.path,4096,value]; calls=[]
        def answer(ident=1,title='Loop Song',author='Alice'):
            return {'count':1,'results':[{'id':ident,'title':title,'release_date':'2020',
                    'author_nicks':[{'name':author}],'author_affiliation_nicks':[],
                    'tags':['style'],'competition_placings':[]}]}
        def fetch(url,key):calls.append(url);return answer()
        refreshed=demozoo.lookup_row(row,fetch,'key');self.assertEqual(refreshed['match'],value['match'])
        params=urllib.parse.parse_qs(urllib.parse.urlsplit(calls[0]).query)
        self.assertEqual(params['link_url'],['https://files.scene.org/view/party/loop%20file.mod'])
        self.assertIn('competition_placings',params['fields'][0])
        for bad in (answer(ident=2),answer(title='Different'),answer(author='Other')):
            self.assertIsNone(demozoo.lookup_row(row,lambda *_:bad,'key'))
        stale=[self.path,5000,value]; calls=[]
        demozoo.lookup_row(stale,lambda url,key:(calls.append(url) or {'count':0,'results':[]}),'key')
        self.assertIn('modland.com',urllib.parse.unquote(calls[0]))
    def test_new_seed_candidates_are_rechecked_once_and_not_reintroduced(self):
        base=self.catalogue();seed=demozoo.seed_from_dump(base,self.dump(),'2026-12-19')
        old_seed={'version':1,'source':demozoo.DUMP_SOURCE,'exported':'2026-12-19','known':[self.path],'records':{}}
        old=demozoo.prepare_index(base,old_seed)
        prepared=demozoo.prepare_index(base,seed,old)
        legacy=dict(seed,tag_schema=1);legacy.pop('cross_archive_schema')
        self.assertEqual(demozoo.prepare_index(base,legacy,old)['demozoo']['pending'],[self.path])
        self.assertEqual(prepared['tracks'],[[self.path,4096]])
        self.assertEqual(prepared['demozoo']['pending'],[self.path])
        self.assertEqual(prepared['demozoo']['candidates'][self.path]['id'],1)
        def unmatched(url,key):
            self.assertIn('files.scene.org',urllib.parse.unquote(url))
            return {'count':0,'results':[]}
        result,count,failed=demozoo.sync_index(prepared,'secret',now=timestamp('2026-12-19T00:01:00Z'),fetcher=unmatched,sleeper=lambda _:None)
        self.assertEqual((count,failed),(1,False));self.assertEqual(result['tracks'],[[self.path,4096]])
        self.assertNotIn('candidates',result['demozoo'])
        again=demozoo.prepare_index(base,seed,result);self.assertEqual(again['demozoo']['pending'],[])
    def test_candidate_survives_errors_and_respects_exclusions(self):
        base=self.catalogue();seed=demozoo.seed_from_dump(base,self.dump(),'2026-12-19')
        old_seed={'version':1,'source':demozoo.DUMP_SOURCE,'exported':'2026-12-19','known':[self.path],'records':{}}
        prepared=demozoo.prepare_index(base,seed,demozoo.prepare_index(base,old_seed))
        def broken(*args): raise OSError('offline')
        result,count,failed=demozoo.sync_index(prepared,'secret',now=timestamp('2026-12-19T00:01:00Z'),fetcher=broken,sleeper=lambda _:None)
        self.assertTrue(failed);self.assertEqual(count,1);self.assertIn(self.path,result['demozoo']['candidates'])
        result=demozoo.apply_exclusions(result,{'version':1,'paths':[self.path]})
        self.assertEqual(result['demozoo']['pending'],[]);self.assertNotIn('candidates',result['demozoo'])

    def test_changed_size_removes_inferred_metadata_and_queues_recheck(self):
        base=self.catalogue();seed=demozoo.seed_from_dump(base,self.dump(),'2026-12-19')
        old=demozoo.prepare_index(base,seed);new={'source':demozoo.SOURCE,'tracks':[[self.path,5000]]}
        prepared=demozoo.prepare_index(new,seed,old)
        self.assertEqual(prepared['tracks'],[[self.path,5000]])
        self.assertEqual(prepared['demozoo']['pending'],[self.path])

class InitialComposerSnapshotTests(unittest.TestCase):
    def test_initial_names_reuse_export_without_reconciling_music_early(self):
        seed={'version':1,'source':demozoo.DUMP_SOURCE,'exported':'2026-12-19','known':[A,B,C],'records':{A:metadata()}}
        index=demozoo.prepare_index(catalogue(A,B,C),seed);seen=[]
        def download(path):
            with gzip.open(path,'wt',encoding='utf8') as f:f.write(fixture_dump().getvalue())
            return timestamp('2026-12-20T02:38:00Z')
        def consume(path,stamp):
            self.assertTrue(path.exists());self.assertEqual(stamp,timestamp('2026-12-20T02:38:00Z'));seen.append(path)
        result,status=demozoo.reconcile_index(index,now=timestamp('2026-12-20T03:17:00Z'),downloader=download,snapshot_consumer=consume,force_names=True)
        self.assertEqual(status,'names-updated');self.assertEqual(result['tracks'],index['tracks'])
        self.assertEqual(result['demozoo']['reconciled'],'2026-12-19');self.assertEqual(len(seen),1);self.assertFalse(seen[0].exists())
    def test_failed_initial_names_back_off_without_changing_music(self):
        seed={'version':1,'source':demozoo.DUMP_SOURCE,'exported':'2026-12-19','known':[A,B,C],'records':{A:metadata()}}
        index=demozoo.prepare_index(catalogue(A,B,C),seed)
        def download(path):
            with gzip.open(path,'wt',encoding='utf8') as f:f.write(fixture_dump().getvalue())
            return timestamp('2026-12-20T02:38:00Z')
        def fail(*args): raise ValueError('bad names')
        result,status=demozoo.reconcile_index(index,now=timestamp('2026-12-20T03:17:00Z'),downloader=download,snapshot_consumer=fail,force_names=True)
        self.assertEqual(status,'failed');self.assertEqual(result['tracks'],index['tracks']);self.assertEqual(result['demozoo']['retry_after'],'2026-12-27')

class EventDateTests(unittest.TestCase):
    def test_api_retains_authoritative_date_and_preserves_unknown(self):
        value=response();party={'id':31,'name':'Party','start_date':'2026-08'}
        value['results'][0]['competition_placings']=[{'position':2,'ranking':'2','score':'10','competition':{'id':21,'name':'Music','party':party}}]
        result=demozoo.api_record(value)
        self.assertEqual(result['competitions'][0]['event_date'],'2026-08')
        party['start_date']=None;self.assertIsNone(demozoo.api_record(value)['competitions'][0]['event_date'])
        party['start_date']='2026-02-30'
        with self.assertRaises(ValueError):demozoo.api_record(value)
        del party['start_date']
        with self.assertRaises(ValueError):demozoo.api_record(value)

    def test_seed_schema_rejects_missing_or_invalid_dates(self):
        seed=demozoo.seed_from_dump(catalogue(A,B,C),fixture_dump(),'2026-12-19')
        self.assertEqual(seed['event_date_schema'],1);self.assertEqual(seed['records'][A]['competitions'][0]['event_date'],'2026-08-21')
        seed['records'][A]['competitions'][0].pop('event_date')
        with self.assertRaises(ValueError):demozoo.seed_data(seed)
        comp={'id':21,'party_id':31,'party':'Party','name':'Music','position':2,'ranking':'2','score':'10','event_date':'2026-13'}
        with self.assertRaises(ValueError):demozoo.record(metadata(competitions=[comp]))

    def test_backfill_preserves_existing_values_and_queues_unmatched_competitions(self):
        seed=demozoo.seed_from_dump(catalogue(A,B,C),fixture_dump(),'2026-12-19')
        legacy={'id':21,'party_id':31,'party':'Party 2026','name':'Chip music','position':2,'ranking':'2','score':'10'}
        def previous(comp):
            return {'source':demozoo.SOURCE,'tracks':[[A,123,metadata(title='Changed',groups=['Image'],competitions=[comp])],[B,123],[C,123]],
                    'demozoo':{'version':1,'pending':[],'cursor':'2026-12-19T00:00:00Z','reconciled':'2026-12-19'}}
        updated=demozoo.prepare_index(catalogue(A,B,C),seed,previous(legacy))
        self.assertEqual(updated['tracks'][0][2]['title'],'Changed');self.assertEqual(updated['tracks'][0][2]['competitions'][0]['event_date'],'2026-08-21')
        self.assertEqual(updated['demozoo']['pending'],[])
        existing=demozoo.prepare_index(catalogue(A,B,C),seed,previous({**legacy,'event_date':None}))
        self.assertIsNone(existing['tracks'][0][2]['competitions'][0]['event_date'])
        unmatched=demozoo.prepare_index(catalogue(A,B,C),seed,previous({**legacy,'id':99}))
        self.assertNotIn('event_date',unmatched['tracks'][0][2]['competitions'][0]);self.assertEqual(unmatched['demozoo']['pending'],[A])
