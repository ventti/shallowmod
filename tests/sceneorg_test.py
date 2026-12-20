import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, 'tools')
from demozoo import SOURCE
import sceneorg as scene

PATH = 'Protracker/Aria/Light Years.mod'
ALTERNATE = 'Protracker/Other/Light Years.mod'
PARTY = '/parties/2024/signal24'
MODULE = PARTY + '/tracked-music/aria_-_light_years.mod'
RESULTS = PARTY + '/info/results.txt'
NOTE = MODULE.replace('.mod', '.nfo')
SIZE = 18412
CATALOGUE = f"""./pub/parties/2024/signal24/tracked-music:
-rw-r--r-- 1 ftp ftp {SIZE} 2024-08-19 00:01 aria_-_light_years.mod
-rw-r--r-- 1 ftp ftp 300 Aug 19  2024 aria_-_light_years.nfo

./pub/parties/2024/signal24/info:
-rw-r--r-- 1 ftp ftp 600 Aug 19  2024 results.txt
"""
RESULT_TEXT = """Signal 2024 · 16-18 August 2024
>> tracked music
  2. 593 pts  Light Years by Aria / Example
>> pc demo
  1. 622 pts  Light Years by Other
"""
NOTE_TEXT = 'Title: Light Years\nAuthor: Aria\nRelease date: 17 August 2024\n'


def index(*paths):
    return {'source': SOURCE, 'tracks': [[path, SIZE] for path in paths]}


def fetch(path):
    return {RESULTS: RESULT_TEXT, NOTE: NOTE_TEXT}[path].encode()


class SceneOrgTest(unittest.TestCase):
    def setUp(self):
        self.files = scene.listing_files(CATALOGUE.splitlines())

    def test_seed_matches_results_credit_and_separates_release_and_event_dates(self):
        self.assertEqual(set(self.files), {MODULE, RESULTS, NOTE})
        data, used, failed, due = scene.sync_index(index(PATH, ALTERNATE), self.files, fetch, None, interval=0)
        self.assertEqual((used, failed, due), (2, 0, 2))
        sources = data['sceneorg']['sources']
        self.assertEqual(sources[NOTE]['entries'][0]['dates'], ['2024-08-17'])
        self.assertEqual(sources[RESULTS]['entries'][0]['path'], PATH)
        result = sources[RESULTS]['entries'][0]['result']
        self.assertEqual((result['party'], result['name'], result['ranking'], result['score']),
                         ('Signal 2024', 'tracked music', '2', '593'))
        self.assertEqual((result['event_date'], result['event_end']), ('2024-08-16', '2024-08-18'))

    def test_tabular_results_use_music_folder_when_heading_is_ascii_art(self):
        value = 'Signal 2024\n >>> POSITION | VOTES | TITLE | GROUP <<<\n    o3 | 220 | Light Years (R) | Aria\n'
        files = {path: value for path, value in self.files.items() if path != NOTE}
        data, _, _, _ = scene.sync_index(index(PATH), files, lambda _: value.encode(), None)
        result = data['sceneorg']['sources'][RESULTS]['entries'][0]['result']
        self.assertEqual(result['name'], 'Tracked Music')
        self.assertEqual(result['event_date'], '2024')

    def test_ambiguous_destinations_are_skipped(self):
        data, _, _, _ = scene.sync_index(index(PATH, 'Protracker/Aria/Copy/Light Years.mod'),
                                         self.files, fetch, None, interval=0)
        self.assertEqual(data['sceneorg']['sources'][RESULTS]['entries'], [])

    def test_sync_checkpoints_and_retries_and_preserves_demozoo(self):
        entry = {'id': 7, 'title': 'Light Years', 'authors': ['Aria'], 'date': '2024-08-17'}
        current = {**index(PATH), 'tracks': [[PATH, SIZE, entry]], 'demozoo': {'cursor': 'test'}}
        first, used, _, _ = scene.sync_index(current, self.files, fetch, 1)
        self.assertEqual(used, 1)
        self.assertEqual(first['tracks'], current['tracks'])
        self.assertEqual(first['demozoo'], current['demozoo'])
        prior = scene.prepare_index(current, previous=first)
        second, used, _, _ = scene.sync_index(prior, self.files, fetch, 1)
        self.assertEqual(used, 1)
        stable, used, _, _ = scene.sync_index(second, self.files, fetch, 1)
        self.assertEqual((used, stable), (0, second))

        revised = dict(self.files)
        revised[RESULTS] = scene.ArchiveFile(RESULTS, 601, 'Aug 20 2024')

        def broken(_):
            raise OSError('unavailable')

        kept, used, failed, _ = scene.sync_index(second, revised, broken, 1)
        self.assertEqual((used, failed), (1, 1))
        self.assertEqual(kept['sceneorg']['sources'], second['sceneorg']['sources'])
        changed, used, failed, _ = scene.sync_index(kept, revised, fetch, 1)
        self.assertEqual((used, failed), (1, 0))
        without_note = {key: value for key, value in revised.items() if key != NOTE}
        removed, _, _, _ = scene.sync_index(changed, without_note, fetch, 1)
        self.assertNotIn(NOTE, removed['sceneorg']['sources'])

    def test_party_date_is_not_promoted_and_unknown_layout_is_recorded(self):
        files = {path: value for path, value in self.files.items() if path != NOTE}
        data, _, _, _ = scene.sync_index(index(PATH), files, fetch, None)
        self.assertNotIn('dates', data['sceneorg']['sources'][RESULTS]['entries'][0])
        unsupported, used, failed, _ = scene.sync_index(index(PATH), files, lambda _: b'Miscellaneous!', None)
        self.assertEqual((used, failed), (1, 0))
        self.assertTrue(unsupported['sceneorg']['sources'][RESULTS]['unparsed'])

    def test_full_cli_rechecks_unchanged_sources_and_preserves_other_metadata(self):
        dz = {'id': 42, 'title': 'Light Years', 'authors': ['Aria'], 'date': '2024-08-15'}
        initial = {'source': SOURCE, 'tracks': [[PATH, SIZE, dz]], 'demozoo': {'cursor': 'checkpoint'},
                   'curation': {PATH: {'release_date': '2024-08-16'}}}
        initial, _, _, _ = scene.sync_index(initial, self.files, fetch, None, interval=0)
        updated_text = RESULT_TEXT.replace('593', '602')
        final = self.run_full_cli(initial, {RESULTS: updated_text, NOTE: NOTE_TEXT})
        self.assertEqual(final['tracks'], initial['tracks'])
        self.assertEqual(final['demozoo'], initial['demozoo'])
        self.assertEqual(final['curation'], initial['curation'])
        self.assertTrue(final['sceneorg']['seeded'])
        self.assertEqual(final['sceneorg']['sources'][RESULTS]['entries'][0]['result']['score'], '602')

    def test_full_cli_leaves_catalogue_unchanged_if_a_source_cannot_be_read(self):
        initial, _, _, _ = scene.sync_index(index(PATH), self.files, fetch, None, interval=0)
        self.assertEqual(self.run_full_cli(initial, {RESULTS: RESULT_TEXT}, expect_failure=True), initial)

    def run_full_cli(self, initial, bodies, expect_failure=False):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            catalogue = root / 'index.json'
            catalogue.write_text(json.dumps(initial), encoding='utf-8')
            listing = root / 'ls-lR'
            listing.write_text(CATALOGUE, encoding='utf-8')
            for name, body in bodies.items():
                target = root / name.lstrip('/')
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(body, encoding='utf-8')
            original = catalogue.read_bytes()
            run = subprocess.run([sys.executable, 'tools/sceneorg.py', 'sync', '--full',
                                  '--index', str(catalogue), '--listing', str(listing), '--mirror', str(root)],
                                 capture_output=True, text=True)
            if expect_failure:
                self.assertNotEqual(run.returncode, 0)
                self.assertIn('import incomplete', run.stderr)
                self.assertEqual(catalogue.read_bytes(), original)
            else:
                self.assertEqual(run.returncode, 0, run.stderr)
            return json.loads(catalogue.read_text(encoding='utf-8'))
