import io
import sys
import unittest
from urllib.error import HTTPError

sys.path.insert(0, 'tools')
import modarchive as ma
from demozoo import SOURCE

A = 'Protracker/Artist/first.mod'
B = 'Protracker/Artist/second.mod'
SIZE = 2108


def index(*paths):
    return {'source': SOURCE, 'tracks': [[path, SIZE] for path in paths]}


def xml_module(ident, name='first.mod', channels=4):
    return f'''<module><id>{ident}</id><filename>{name}</filename><bytes>{SIZE}</bytes>
      <songtitle>Chips &amp;amp; Bass</songtitle><format>MOD</format>
      <channels>{channels}</channels><genretext>Chiptune</genretext></module>'''


def xml_result(*modules, pages=1):
    return f'<modarchive><totalpages>{pages}</totalpages><results>{len(modules)}</results>{"".join(modules)}</modarchive>'.encode()


class ModArchiveTest(unittest.TestCase):
    def setUp(self):
        self.record = ma.metadata(42, SIZE, 'Chips & Bass', 'Chiptune')
        self.seed = {'version': 1, 'records': {A: self.record}}

    def test_seed_filters_format_and_ambiguity_and_checks_rounded_titles(self):
        header = 'mod_id,mod_status,mod_filename,mod_title,mod_size,mod_format,mod_channel,mod_genre\n'
        rows = ('42,present,FIRST.MOD,First,2.06KB,MOD,4,Chiptune\n'
                '43,present,second.mod,Unrelated,2.06KB,MOD,4,Ambient\n'
                '44,present,second.mod,Second,2108,MOD,8,Ambient\n'
                '45,present,second.mod,Second,2108,XM,4,Ambient\n'
                '46,absent\n')
        seed = ma.seed_from_csv(index(A, B), io.StringIO(header + rows))
        self.assertEqual(seed['records'], {A: {**self.record, 'title': 'First'}})
        duplicate = '47,present,first.mod,Other,2108,MOD,4,Ambient\n'
        self.assertEqual(ma.seed_from_csv(index(A, B), io.StringIO(header + rows + duplicate))['records'], {})
        self.assertEqual(ma.seed_from_csv(index(A, 'Protracker/Other/first.mod'), io.StringIO(header + rows))['records'], {})

    def test_prepare_preserves_demozoo_and_prunes_stale_matches(self):
        data = {**index(A), 'demozoo': {'cursor': 'existing'}}
        first = ma.prepare_index(data, seed=self.seed)
        changed = {**data, 'tracks': [[A, SIZE + 2], [B, SIZE]]}
        prepared = ma.prepare_index(changed, previous=first, seed=self.seed)
        self.assertEqual(prepared['demozoo'], data['demozoo'])
        self.assertEqual(prepared['modarchive']['records'], {})
        self.assertEqual(prepared['modarchive']['pending'], [A, B])
        duplicate = ma.prepare_index(index(A, 'Protracker/Other/first.mod'), previous=first)
        self.assertEqual(duplicate['modarchive']['records'], {})

    def test_late_seed_only_applies_once(self):
        old, _, _ = ma.sync_index(index(A), 'key', limit=1, fetcher=lambda *_: ([], 0))
        first = ma.prepare_index(index(A), previous=old, seed=self.seed)
        self.assertEqual(first['modarchive']['records'], {A: self.record})
        removed, _, _ = ma.sync_index(first, 'key', limit=1, fetcher=lambda *_: ([], 0))
        rebuilt = ma.prepare_index(index(A), previous=removed, seed=self.seed)
        self.assertEqual(rebuilt['modarchive']['records'], {})

    def test_xml_schema_filters_non_four_channel_modules(self):
        rows, total = ma.xml_page(xml_result(xml_module(42), xml_module(43, channels=8)), 1)
        self.assertEqual((rows, total), ([('first.mod', self.record)], 1))
        self.assertEqual(ma.xml_page(xml_result(pages=0), 1), ([], 0))
        for body in (b'<modarchive><error>bad key</error></modarchive>', b'<html/>',
                     b'<modarchive><totalpages>1</totalpages><module/></modarchive>'):
            with self.subTest(body=body), self.assertRaises(ValueError):
                ma.xml_page(body, 1)

    def test_paged_sync_keeps_progress_through_rate_limit_and_removes_conflict(self):
        old = ma.prepare_index(index(A), seed=self.seed)
        first, used, _ = ma.sync_index(old, 'key', limit=1,
                                       fetcher=lambda *_: ([(ma.filename(A), self.record)], 2))
        self.assertEqual(used, 1)
        self.assertEqual(first['modarchive']['active']['page'], 2)

        def limited(key, name, page):
            self.assertEqual((name, page), ('first.mod', 2))
            raise HTTPError('https://example.test/?key=private', 429, 'Slow down', None, None)

        paused, used, error = ma.sync_index(first, 'key', fetcher=limited)
        self.assertEqual((paused, used, error), (first, 1, 'HTTP 429'))
        last, used, _ = ma.sync_index(paused, 'key', limit=1,
                                      fetcher=lambda *_: ([(ma.filename(A), {**self.record, 'id': 100})], 2))
        self.assertEqual(used, 1)
        self.assertEqual(last['modarchive']['records'], {})
        self.assertIsNone(last['modarchive']['active'])

    def test_sync_prioritizes_new_then_rotates_existing_and_paces_requests(self):
        prepared = ma.prepare_index(index(A, B), previous=ma.prepare_index(index(A), seed=self.seed))
        calls, pauses = [], []

        def fetcher(key, name, page):
            calls.append(name)
            return [(name, {**self.record, 'genre': 'Ambient'})], 1

        result, used, error = ma.sync_index(prepared, 'key', limit=2, fetcher=fetcher, sleeper=pauses.append)
        self.assertEqual((calls, pauses, used, error), (['second.mod', 'first.mod'], [1.1], 2, None))
        self.assertEqual(result['modarchive']['pending'], [])
        self.assertEqual(result['modarchive']['records'][A]['genre'], 'Ambient')

    def test_uploads_feed_queues_only_matching_paths_and_remembers_ids(self):
        rss = b'''<rss version="2.0"><channel>
          <item><link>https://modarchive.org/index.php?request=view_by_moduleid&amp;query=43</link></item>
          <item><enclosure url="https://api.modarchive.org/downloads.php?moduleid=42" /></item>
          <item><link>https://example.test/downloads.php?moduleid=100</link></item>
        </channel></rss>'''
        feed = lambda _: rss
        first, used, failed, error = ma.sync_uploads(
            index(A, B), 'key', 1, feed=feed,
            fetcher=lambda _, ident: [('first.mod', self.record)] if ident == 42 else [])
        self.assertEqual((used, failed, error), (1, False, None))
        self.assertEqual(first['modarchive']['pending'], [A])
        self.assertEqual(first['modarchive']['uploads_seen'], [42])
        self.assertEqual(first['modarchive']['uploads_pending'], [43])
        carried = ma.prepare_index(index(A, B), previous=first)
        second, used, _, _ = ma.sync_uploads(carried, 'key', 2, feed=feed, fetcher=lambda *_: [])
        self.assertEqual(used, 1)
        self.assertEqual(second['modarchive']['uploads_seen'], [42, 43])
        self.assertEqual(second['modarchive']['uploads_pending'], [])
        self.assertEqual(second['modarchive']['records'], {})
