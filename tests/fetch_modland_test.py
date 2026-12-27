import hashlib
import importlib.util
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location('fetch_modland', 'tools/fetch_modland.py')
fetch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fetch)


def digest(data):
    return hashlib.md5(data).hexdigest()


def make_zip(filename, member, content):
    with zipfile.ZipFile(filename, 'w') as z:
        z.writestr(member, content)


class FetchModlandTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.index = self.root / 'allmods.zip'
        self.hashes = self.root / 'allmods_md5.zip'
        self.name = 'Protracker/A band/song #1%.mod'
        self.content = b'test bytes for a mod'
        self.entries = [(self.name, len(self.content))]
        self.checksums = {self.name: digest(self.content)}

    def catalogue(self, text):
        make_zip(self.index, 'allmods.txt', text)
        return fetch.read_catalogue(self.index)

    def test_catalogue_and_checksums(self):
        entries = self.catalogue(f'{len(self.content)}\t{self.name}\n2\tOther/A/song.xm\n')
        self.assertEqual(entries, self.entries)
        make_zip(self.hashes, 'allmods_md5.txt', f'{digest(self.content)} {self.name}\n')
        self.assertEqual(fetch.read_checksums(self.hashes, entries), self.checksums)
        make_zip(self.hashes, 'allmods_md5.txt', f'{digest(b"other")} Other/A/one.mod\n')
        with self.assertRaisesRegex(ValueError, 'missing 1'):
            fetch.read_checksums(self.hashes, entries)

    def test_catalogue_rejects_bad_lines_paths_and_collisions(self):
        bad = ['garbage\n', '3\tProtracker/../bad.mod\n', '2\t/A/a.mod\n',
               '3\tProtracker/A/other\\bad.mod\n',
               '3\tProtracker/A/song.mod\n3\tProtracker/a/SONG.MOD\n',
               '3\tProtracker/A/é.mod\n3\tProtracker/A/e\u0301.mod\n']
        for text in bad:
            with self.subTest(text=text), self.assertRaises(ValueError):
                self.catalogue(text)

    def test_download_escapes_url_verifies_and_resumes(self):
        calls = []
        def transfer(url, dest, size):
            calls.append((url, size))
            dest.write_bytes(self.content)
            return True, 200, ''
        folder = self.root / 'modules'
        result = fetch.download_files(folder, self.entries, self.checksums, interval=0, transfer=transfer)
        self.assertEqual(result, (1, 0, 1))
        self.assertTrue(calls[0][0].endswith('Protracker/A%20band/song%20%231%25.mod'))
        self.assertEqual((folder / self.name).read_bytes(), self.content)
        self.assertEqual(fetch.download_files(folder, self.entries, self.checksums, interval=0, transfer=transfer), (1, 0, 0))
        self.assertEqual(len(calls), 1)

    def test_bad_existing_file_is_not_overwritten(self):
        folder = self.root / 'modules'
        path = folder / self.name
        path.parent.mkdir(parents=True)
        path.write_bytes(b'x' * len(self.content))
        def never(*args):
            self.fail('should not download over an existing file')
        self.assertEqual(fetch.download_files(folder, self.entries, self.checksums, interval=0, transfer=never), (0, 1, 0))
        self.assertEqual(path.read_bytes(), b'x' * len(self.content))

    def test_bad_download_is_not_published(self):
        folder = self.root / 'modules'
        def transfer(url, dest, size):
            dest.write_bytes(b'x' * size)
            return True, 200, ''
        self.assertEqual(fetch.download_files(folder, self.entries, self.checksums, interval=0, transfer=transfer), (0, 1, 1))
        self.assertFalse((folder / self.name).exists())
        self.assertEqual(list(folder.rglob('*.part')), [])

    def test_404_skips_and_throttling_stops(self):
        folder = self.root / 'modules'
        with patch.object(fetch, 'digest_file', side_effect=AssertionError('must not hash errors')):
            self.assertEqual(fetch.download_files(folder, self.entries, self.checksums, interval=0,
                             transfer=lambda *a: (False, 404, 'missing')), (0, 1, 1))
            with self.assertRaisesRegex(RuntimeError, 'HTTP 429'):
                fetch.download_files(folder, self.entries, self.checksums, interval=0,
                                     transfer=lambda *a: (False, 429, 'busy'))
            with self.assertRaisesRegex(RuntimeError, 'HTTP 503'):
                fetch.download_files(folder, self.entries, self.checksums, interval=0,
                                     transfer=lambda *a: (False, 503, 'busy'))
        self.assertEqual(list(folder.rglob('*.part')), [])

    def test_limit_counts_missing_files_not_verified_files(self):
        name2 = 'Protracker/A/second.mod'
        name3 = 'Protracker/A/third.mod'
        entries = self.entries + [(name2, len(self.content)), (name3, len(self.content))]
        checksums = {name: digest(self.content) for name, _ in entries}
        folder = self.root / 'modules'
        path = folder / self.name
        path.parent.mkdir(parents=True)
        path.write_bytes(self.content)
        def transfer(url, dest, size):
            dest.write_bytes(self.content)
            return True, 200, ''
        self.assertEqual(fetch.download_files(folder, entries, checksums, interval=0, limit=1, transfer=transfer), (2, 0, 1))
        self.assertTrue((folder / name2).exists())
        self.assertFalse((folder / name3).exists())

    def test_remaining_space_estimate(self):
        folder = self.root / 'modules'
        self.assertEqual(fetch.required_bytes(folder, self.entries), len(self.content))
        path = folder / self.name
        path.parent.mkdir(parents=True)
        path.write_bytes(self.content)
        self.assertEqual(fetch.required_bytes(folder, self.entries), 0)
        path.write_bytes(b'incomplete')
        self.assertEqual(fetch.required_bytes(folder, self.entries), len(self.content))

    def test_request_spacing(self):
        second = 'Protracker/A/second.mod'
        entries = self.entries + [(second, len(self.content))]
        checksums = {name: digest(self.content) for name, _ in entries}
        now = [10.0]
        sleeps = []
        def sleep(seconds):
            sleeps.append(seconds)
            now[0] += seconds
        def transfer(url, dest, size):
            dest.write_bytes(self.content)
            return True, 200, ''
        fetch.download_files(self.root / 'modules', entries, checksums, interval=1.1,
                             transfer=transfer, sleeper=sleep, clock=lambda: now[0])
        self.assertEqual(len(sleeps), 1)
        self.assertAlmostEqual(sleeps[0], 1.1)

    def test_mirror_allocation_balances_and_requires_matching_size(self):
        a = 'Protracker/A/one.mod'
        b = 'Protracker/A/two.mod'
        c = 'Protracker/A/three.mod'
        entries = [(a, 1), (b, 2), (c, 3)]
        lists = {'antarctica': {a: 1, b: 2, c: 3}, 'modland': {a: 1, b: 2}}
        groups = fetch.allocate_mirrors(entries, lists)
        self.assertEqual(sum(len(v) for v in groups.values()), 3)
        self.assertIn((c, 3), groups['antarctica'])
        with self.assertRaisesRegex(ValueError, 'absent or have different sizes'):
            fetch.allocate_mirrors(entries, {'antarctica': {a: 1}, 'modland': {b: 2}})

    def test_two_mirrors_run_concurrently_and_resume(self):
        names = [f'Protracker/A/{i}.mod' for i in range(4)]
        entries = [(name, len(self.content)) for name in names]
        checksums = {name: digest(self.content) for name in names}
        catalogues = {s: dict(entries) for s in ('antarctica', 'modland')}
        barrier = threading.Barrier(2, timeout=5)
        seen = []
        lock = threading.Lock()
        def transfer(url, dest, size):
            with lock:
                seen.append(url)
                first_pair = len(seen) <= 2
            if first_pair:
                barrier.wait()
            dest.write_bytes(self.content)
            return True, 200, ''
        folder = self.root / 'modules'
        self.assertEqual(fetch.download_mirrors(folder, entries, checksums, catalogues,
                                                interval=0, transfer=transfer), (4, 0))
        self.assertEqual(len(seen), 4)
        self.assertTrue(any(x.startswith(fetch.MIRRORS['antarctica'][0]) for x in seen))
        self.assertTrue(any(x.startswith(fetch.MIRRORS['modland'][0]) for x in seen))
        self.assertEqual(fetch.download_mirrors(folder, entries, checksums, catalogues,
                                                interval=0, transfer=transfer), (4, 0))
        self.assertEqual(len(seen), 4)

    def test_mirror_failure_is_retried_on_other_source(self):
        names = ['Protracker/A/one.mod', 'Protracker/A/two.mod']
        entries = [(name, len(self.content)) for name in names]
        checksums = {name: digest(self.content) for name in names}
        catalogues = {s: dict(entries) for s in ('antarctica', 'modland')}
        requests = []
        def transfer(url, dest, size):
            requests.append(url)
            if url.startswith(fetch.MIRRORS['antarctica'][0]):
                return False, 404, 'unavailable'
            dest.write_bytes(self.content)
            return True, 200, ''
        result = fetch.download_mirrors(self.root / 'modules', entries, checksums, catalogues,
                                        interval=0, transfer=transfer)
        self.assertEqual(result, (2, 0))
        self.assertEqual(len(requests), 3)
        self.assertTrue((self.root / 'modules' / names[0]).exists())

    def test_mirror_throttle_stops_the_whole_run(self):
        names = [f'Protracker/A/{i}.mod' for i in range(4)]
        entries = [(name, len(self.content)) for name in names]
        checksums = {name: digest(self.content) for name in names}
        catalogues = {s: dict(entries) for s in ('antarctica', 'modland')}
        def transfer(url, dest, size):
            if url.startswith(fetch.MIRRORS['antarctica'][0]):
                return False, 429, 'slow down'
            dest.write_bytes(self.content)
            return True, 200, ''
        with self.assertRaisesRegex(RuntimeError, 'HTTP 429|another source'):
            fetch.download_mirrors(self.root / 'modules', entries, checksums, catalogues,
                                   interval=0, transfer=transfer)

    def test_mirror_trial_respects_combined_file_limit(self):
        names = [f'Protracker/A/{i}.mod' for i in range(6)]
        entries = [(name, len(self.content)) for name in names]
        checksums = {name: digest(self.content) for name in names}
        catalogues = {s: dict(entries) for s in ('antarctica', 'modland')}
        def transfer(url, dest, size):
            dest.write_bytes(self.content)
            return True, 200, ''
        result = fetch.download_mirrors(self.root / 'modules', entries, checksums, catalogues,
                                        interval=0, limit=2, transfer=transfer)
        self.assertEqual(result, (2, 0))
        self.assertEqual(len(list((self.root / 'modules').rglob('*.mod'))), 2)

    def test_symlinks_cannot_escape_workspace(self):
        root = self.root / 'modules'
        root.mkdir()
        (root / 'Protracker').symlink_to(self.root, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'escapes'):
            fetch.target_path(root, self.name)
        link = self.root / 'link'
        link.symlink_to(root, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'symlinked'):
            fetch.download_files(link, self.entries, self.checksums, interval=0)


if __name__ == '__main__':
    unittest.main()
