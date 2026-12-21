#!/usr/bin/env python3
"""Assemble the public site from an explicit set of static assets, never MODs."""
import argparse
import json
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FILES = ('index.html', 'privacy.html', 'service-worker.js', 'manifest.webmanifest', 'favicon.svg', 'favicon.ico',
         'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
         'icons/apple-touch-icon.png', 'assets/ptplay', 'assets/ust.wasm')
DIRECTORIES = {'css': '.css', 'js': '.js', 'icons': '.svg'}
SOURCE = 'https://modland.com/allmods.zip'


def build_site(root, output, index, min_tracks=1, composer_names=None, version=None):
    root, output, index = Path(root).resolve(), Path(output).resolve(), Path(index).resolve()
    if (output == root or output in root.parents or output == index or output in index.parents
            or (root in output.parents and output != root / '_site')):
        raise ValueError('Output cannot contain or overwrite the source tree or catalogue')
    data = json.loads(index.read_text(encoding='utf-8'))
    if (not isinstance(data, dict) or data.get('source') != SOURCE
            or not isinstance(data.get('tracks'), list) or len(data['tracks']) < min_tracks):
        raise ValueError(f'Invalid or incomplete Modland index (need at least {min_tracks:,} tracks)')

    names = None
    if composer_names is not None:
        name_path = Path(composer_names).resolve()
        if output == name_path or output in name_path.parents:
            raise ValueError('Output cannot overwrite the composer-name snapshot')
        if name_path.stat().st_size > 10 * 1024 * 1024:
            raise ValueError('Composer-name snapshot is too large')
        names = name_path.read_bytes()
        name_data = json.loads(names)
        if not isinstance(name_data, dict) or name_data.get('version') != 1 or not isinstance(name_data.get('names'), dict):
            raise ValueError('Invalid composer-name snapshot')

    if (root / 'assets').is_symlink():
        raise ValueError('Unsafe assets directory')
    sources = [(root / path, Path(path)) for path in FILES]
    for directory, extension in DIRECTORIES.items():
        folder = root / directory
        if folder.is_symlink() or not folder.is_dir():
            raise ValueError(f'Missing or unsafe asset directory: {folder}')
        files = sorted(file for file in folder.glob(f'*{extension}') if not file.name.startswith('.'))
        if not files:
            raise ValueError(f'No {extension} assets in {folder}')
        sources.extend((file, Path(directory) / file.name) for file in files)
    for source, _ in sources:
        if source.is_symlink() or not source.is_file():
            raise ValueError(f'Missing or unsafe asset: {source}')

    help_text = None
    if version is not None:
        if not re.fullmatch(r'(?:v[0-9]+\.[0-9]+\.[0-9]+(?:-rc\.[0-9]+)?(?:-[0-9]+-g[0-9a-f]+)?|[0-9a-f]{7,40}|dev)', version):
            raise ValueError('Invalid site version')
        help_file = root / 'js/help.js'
        if (help_file, Path('js/help.js')) not in sources:
            raise ValueError('Missing versioned About page')
        help_text = help_file.read_text(encoding='utf-8')
        marker = '<code data-version>dev</code>'
        if help_text.count(marker) != 1:
            raise ValueError('Expected one version marker in About')
        help_text = help_text.replace(marker, f'<code data-version>{version}</code>')

    if output.exists():
        shutil.rmtree(output)
    output.mkdir(parents=True)
    for source, name in sources:
        target = output / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    if help_text is not None:
        (output / 'js/help.js').write_text(help_text, encoding='utf-8')
    (output / 'data').mkdir()
    shutil.copyfile(index, output / 'data/index.json')
    if names is not None:
        (output / 'data/composers.json').write_bytes(names)
    print(f'Staged {len(sources) + 1 + (names is not None)} site files and {len(data["tracks"]):,} catalogue entries in {output}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', default='_site', help='Output directory (recreated)')
    parser.add_argument('--index', default='data/index.json', help='Metadata-only catalogue')
    parser.add_argument('--min-tracks', type=int, default=1, help='Reject unexpectedly small catalogues')
    parser.add_argument('--composer-names', help='Optional public composer-name snapshot (not cached offline)')
    parser.add_argument('--version', help='Release tag or git describe version for About')
    args = parser.parse_args()
    if args.min_tracks < 1:
        parser.error('--min-tracks must be at least 1')
    build_site(ROOT, args.output, args.index, args.min_tracks, args.composer_names, args.version)


if __name__ == '__main__':
    main()
