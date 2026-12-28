import importlib.util
import json
import re
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('build_site', 'tools/build_site.py')
site = importlib.util.module_from_spec(spec)
spec.loader.exec_module(site)


class SiteBuildTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / 'source'
        self.root.mkdir()
        for name in site.FILES:
            file = self.root / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(b'asset')
        for directory, ext in site.DIRECTORIES.items():
            folder = self.root / directory
            folder.mkdir(exist_ok=True)
            (folder / ('asset' + ext)).write_text('asset')
        self.index = self.root / 'data/index.json'
        self.index.parent.mkdir(exist_ok=True)
        self.index.write_text(json.dumps({'source': site.SOURCE, 'tracks': [['Protracker/a/song.mod', 123]]}))
        self.output = Path(self.tmp.name) / 'output'

    def test_allowlist_and_fresh_output(self):
        for name in ('assets/song.mod', 'js/song.mod', 'data/allmods.zip', 'css/.hidden.css', 'icons/secret.txt', 'private.txt', 'DEMOZOO_API_KEY', 'data/demozoo-seed.json.gz', 'data/demozoo-exclusions.json'):
            (self.root / name).write_text('do not publish')
        (self.root / 'js/nested').mkdir()
        (self.root / 'js/nested/hidden.js').write_text('do not publish')
        self.output.mkdir()
        (self.output / 'old.mod').write_text('do not publish')
        site.build_site(self.root, self.output, self.index)
        files = {p.relative_to(self.output).as_posix() for p in self.output.rglob('*') if p.is_file()}
        self.assertEqual(files, set(site.FILES) | {'data/index.json', 'css/asset.css', 'js/asset.js', 'icons/asset.svg'})
        self.assertEqual((self.output / 'data/index.json').read_text(), self.index.read_text())

    def test_optional_composer_names_are_not_part_of_offline_shell(self):
        names = self.root.parent / 'composers.json'
        names.write_text(json.dumps({'version': 1, 'names': {'Example': [1, 'A Name']}}))
        site.build_site(self.root, self.output, self.index, composer_names=names)
        self.assertEqual(json.loads((self.output / 'data/composers.json').read_text())['names']['Example'], [1, 'A Name'])
        self.assertNotIn('./data/composers.json', Path('service-worker.js').read_text())
        (self.output / 'marker').write_text('preserved')
        names.write_text('{}')
        with self.assertRaises(ValueError): site.build_site(self.root, self.output, self.index, composer_names=names)
        self.assertTrue((self.output / 'marker').exists())
        with self.assertRaises(ValueError): site.build_site(self.root, self.output, self.index, composer_names=self.output / 'data/composers.json')
        self.assertTrue((self.output / 'marker').exists())

    def test_version_is_validated_and_written_only_to_staged_about(self):
        help_file = self.root / 'js/help.js'
        original = '<p>Version <code data-version>dev</code></p>'
        help_file.write_text(original)
        for version in ('v0.1.0', 'v0.2.0-rc.1', 'v0.1.0-3-gabcdef0', 'abcdef0', 'dev'):
            with self.subTest(version=version):
                site.build_site(self.root, self.output, self.index, version=version)
                self.assertEqual((self.output / 'js/help.js').read_text(), original.replace('>dev</code>', f'>{version}</code>'))
                self.assertEqual(help_file.read_text(), original)
        (self.output / 'marker').write_text('preserved')
        for version in ('<script>', 'v0.1.0<script>', 'v0.1.0\n', ''):
            with self.subTest(version=version), self.assertRaises(ValueError):
                site.build_site(self.root, self.output, self.index, version=version)
            self.assertTrue((self.output / 'marker').exists())
        help_file.write_text('No marker')
        with self.assertRaises(ValueError):
            site.build_site(self.root, self.output, self.index, version='v0.1.0')
        self.assertTrue((self.output / 'marker').exists())

    def test_small_or_wrong_catalogue_cannot_replace_existing_site(self):
        self.output.mkdir()
        (self.output / 'old').write_text('preserved')
        with self.assertRaises(ValueError):
            site.build_site(self.root, self.output, self.index, min_tracks=2)
        self.index.write_text(json.dumps({'source': 'unexpected', 'tracks': [1]}))
        with self.assertRaises(ValueError):
            site.build_site(self.root, self.output, self.index)
        self.assertEqual((self.output / 'old').read_text(), 'preserved')

    def test_cannot_overwrite_source_or_catalogue(self):
        for target in (self.root, self.root.parent, self.root / 'css', self.index.parent):
            with self.subTest(target=target), self.assertRaises(ValueError):
                site.build_site(self.root, target, self.index)
        self.assertTrue(self.index.exists())

    def test_missing_or_linked_asset_fails_before_removal(self):
        self.output.mkdir()
        (self.output / 'old').write_text('preserved')
        file = self.root / 'js/asset.js'
        file.unlink()
        file.symlink_to(self.root / 'index.html')
        with self.assertRaises(ValueError):
            site.build_site(self.root, self.output, self.index)
        self.assertTrue((self.output / 'old').exists())

    def test_service_worker_shell_matches_published_public_assets(self):
        root = Path(__file__).resolve().parent.parent
        worker = (root / 'service-worker.js').read_text()
        shell = json.loads('[' + re.search(r'const SHELL = \[([\s\S]*?)\];', worker).group(1).rstrip().rstrip(',') + ']')
        expected = {'./' if name == 'index.html' else './' + name for name in site.FILES if name != 'service-worker.js'}
        expected.add('./data/index.json')
        for directory, extension in site.DIRECTORIES.items():
            expected.update('./' + file.relative_to(root).as_posix() for file in (root / directory).glob('*' + extension) if not file.name.startswith('.'))
        self.assertEqual(len(shell), len(set(shell)))
        self.assertEqual(set(shell), expected)

    def test_firebase_configuration_deploys_hosting_only(self):
        config = json.loads(Path('firebase.json').read_text())
        self.assertEqual(config['hosting']['public'], '_site')
        self.assertNotIn('storage', config)
        self.assertNotIn('firestore', config)
        self.assertNotIn('redirects', config['hosting'])
        self.assertNotIn('rewrites', config['hosting'])
        names = [entry for entry in config['hosting']['headers'] if entry['source'] == '/data/composers.json']
        self.assertEqual(names[0]['headers'], [{'key':'Cache-Control', 'value':'no-store'}])


if __name__ == '__main__':
    unittest.main()
