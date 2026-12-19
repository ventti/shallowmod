import datetime as dt
import importlib.util
import io
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path('tools').resolve()))
import demozoo as dz
import composer_names as cn


def table(name, columns, rows):
    return f'COPY public.{name} ({columns}) FROM stdin;\n' + ''.join(row + '\n' for row in rows) + '\\.\n'


def catalogue():
    def row(folder, song, ident, author):
        return [f'Protracker/{folder}/{song}.mod', 123, {'id': ident, 'title': song, 'authors': [author], 'groups': [], 'date': None}]
    return {'source': dz.SOURCE, 'tracks': [
        row('Artist', 'song', 1, 'Artist'), row('Dupe', 'first', 2, 'Dupe'), row('Dupe', 'second', 3, 'Dupe'),
        row('NoName', 'song', 4, 'NoName'), row('Wrong', 'song', 5, 'Someone'),
        row('BadLink', 'song', 6, 'BadLink'), row('Group', 'song', 7, 'Group')],
        'demozoo': {'version': 1, 'pending': [], 'cursor': '2026-12-18T00:00:00Z', 'reconciled': '2026-12-18'}}


def dump(missing=None):
    index = catalogue()
    releasers = ['10\tf\tAda\tExample', '11\tf\tFirst\tDupe', '12\tf\tSecond\tDupe',
                 '13\tf\t\t', '14\tf\tOther\tName', '15\tf\tBad\tLink', '16\tt\tNot\tAPerson']
    nicks = ['20\t10\tArtist', '21\t11\tDupe', '22\t12\tDupe', '23\t13\tNoName',
             '24\t14\tSomeone', '25\t15\tBadLink', '26\t16\tGroup']
    authors = [f'{i}\t{i}\t{19+i}' for i in range(1, 8)]
    links = [f'{i}\tModlandFile\t/pub/modules/{r[0]}\t{r[2]["id"]}' for i, r in enumerate(index['tracks'], 1)]
    links.append('8\tModlandFile\t/pub/modules/Protracker/BadLink/song.mod\t99')
    tables = {'demoscene_releaser': ('id, is_group, first_name, surname', releasers),
              'demoscene_nick': ('id, releaser_id, name', nicks),
              'productions_production_author_nicks': ('id, production_id, nick_id', authors),
              'productions_productionlink': ('id, link_class, parameter, production_id', links)}
    return io.StringIO(''.join(table(name, *value) for name, value in tables.items() if name != missing))


class NamesTest(unittest.TestCase):
    def test_requires_unique_direct_song_match_and_unambiguous_credited_person(self):
        result = cn.from_dump(catalogue(), dump(), dt.datetime(2026, 12, 19, 3, tzinfo=dt.timezone.utc))
        self.assertEqual(result['names'], {'Artist': [10, 'Ada Example']})
        self.assertEqual(result['cursor'], '2026-12-18T03:00:00Z')
        self.assertEqual(result['verified'], result['cursor'])
        with self.assertRaises(ValueError): cn.from_dump(catalogue(), dump('demoscene_releaser'), dt.datetime.now(dt.timezone.utc))

    def test_prepare_filters_exclusions_and_removed_folders(self):
        names = {'version': 1, 'cursor': '2026-12-18T03:00:00Z', 'verified': '2026-12-18T03:00:00Z',
                 'names': {'Artist': [10, 'Ada Example'], 'Gone': [17, 'Gone Person']}}
        self.assertEqual(cn.prepare(names, catalogue(), {'version': 1, 'folders': []})['names'], {'Artist': [10, 'Ada Example']})
        self.assertEqual(cn.prepare(names, catalogue(), {'version': 1, 'folders': ['Artist']})['names'], {})
        with self.assertRaises(ValueError): cn.prepare(names, catalogue(), {'version': 1, 'folders': ['Artist', 'Artist']})

    def test_changed_people_are_suppressed_and_request_budget_is_shared(self):
        names = {'version': 1, 'cursor': '2026-12-18T03:00:00Z', 'verified': '2026-12-18T03:00:00Z',
                 'names': {'Artist': [10, 'Ada Example'], 'Dupe': [11, 'A Name']}}
        index = catalogue(); index['demozoo']['budget'] = {'day': '2026-12-19', 'used': 38}
        calls, sleeps = [], []
        def fetch(url, key):
            calls.append((url, key))
            return {'count': 1, 'next': None, 'results': [{'id': 10}]}
        index, result, attempts, failed = cn.sync(index, names, 'secret', now=dt.datetime(2026,12,19,4,tzinfo=dt.timezone.utc), fetcher=fetch, sleeper=sleeps.append)
        self.assertEqual((attempts, failed, sleeps), (1, False, [1.1]))
        self.assertEqual(index['demozoo']['budget']['used'], 39)
        self.assertEqual(result['names'], {'Dupe': [11, 'A Name']})
        self.assertEqual(result['cursor'], '2026-12-19T03:55:00Z')
        self.assertEqual(result['verified'], result['cursor'])
        self.assertIn('updated_since=2026-12-18T02%3A00%3A00Z', calls[0][0])
        self.assertIn('fields=id', calls[0][0])
        self.assertNotIn('secret', calls[0][0])

    def test_failures_leave_verification_unchanged_and_keep_resume_window(self):
        names = {'version': 1, 'cursor': '2026-12-18T03:00:00Z', 'verified': '2026-12-18T03:00:00Z', 'names': {'Artist': [10, 'Ada Example']}}
        def broken(*args): raise OSError('unavailable')
        index, result, attempts, failed = cn.sync(catalogue(), names, 'secret', now=dt.datetime(2026,12,19,4,tzinfo=dt.timezone.utc), fetcher=broken, sleeper=lambda _:None)
        self.assertTrue(failed); self.assertEqual(attempts, 1); self.assertEqual(result['verified'], names['verified'])
        self.assertEqual(result['window']['page'], 1); self.assertEqual(index['demozoo']['budget']['used'], 1)
        _, result, attempts, failed = cn.sync(catalogue(), names, '', fetcher=lambda *args:self.fail('unexpected request'))
        self.assertEqual((attempts, failed), (0, False)); self.assertEqual(result, names)

    def test_partial_pages_keep_old_verification_and_resume(self):
        names = {'version': 1, 'cursor': '2026-12-18T03:00:00Z', 'verified': '2026-12-18T03:00:00Z', 'names': {'Artist': [10, 'Ada Example']}}
        page = {'count': 101, 'next': 'another page', 'results': [{'id': i} for i in range(1,101)]}
        index, result, attempts, failed = cn.sync(catalogue(), names, 'secret', now=dt.datetime(2026,12,19,4,tzinfo=dt.timezone.utc), limit=1, fetcher=lambda *a:page, sleeper=lambda _:None)
        self.assertFalse(failed);self.assertEqual(attempts, 1);self.assertEqual(result['names'], {})
        self.assertEqual(result['window']['page'], 2);self.assertEqual(result['verified'], names['verified'])
        index['demozoo']['budget']['used'] = 0
        _, final, attempts, failed = cn.sync(index, result, 'secret', now=dt.datetime(2026,12,19,5,tzinfo=dt.timezone.utc), limit=1,
              fetcher=lambda *a:{'count': 101, 'next': None, 'results': [{'id':101}]}, sleeper=lambda _:None)
        self.assertFalse(failed); self.assertEqual(attempts, 1); self.assertNotIn('window', final)
        self.assertEqual(final['verified'], '2026-12-19T03:55:00Z')

    def test_invalid_snapshots_and_pages_are_rejected(self):
        for value in [{'version':1,'cursor':None,'verified':None,'names':{'X':[1,'Person']}},
                      {'version':1,'cursor':'2026-12-18T00:00:00Z','verified':None,'names':{}},
                      {'version':1,'cursor':None,'verified':None,'names':{'X':[1,'a\nb']}}]:
            with self.subTest(value=value), self.assertRaises(ValueError): cn.validate(value)
        with self.assertRaises(ValueError): cn.changed_page({'count': 101, 'next': 'next', 'results': [{'id':1}]}, 1)


if __name__ == '__main__': unittest.main()
