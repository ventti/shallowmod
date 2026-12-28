#!/usr/bin/env python3
"""Assemble the public site from an explicit set of static assets, never MODs."""
import argparse
import json
import re
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fetch_modland import read_checksums
from sample_index import make_status_index, read_index, validate_index
from archive_checksums import archive_checksums_from_manifest
from sample_chunks import json_bytes, make_chunks, make_label_chunks

ROOT = Path(__file__).resolve().parent.parent
FILES = ('index.html', 'privacy.html', 'service-worker.js', 'manifest.webmanifest', 'favicon.svg', 'favicon.ico',
         'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
         'icons/apple-touch-icon.png', 'assets/ptplay', 'assets/ust.wasm', 'js/tags-vocab.json', 'data/tags-index.json')
DIRECTORIES = {'css': '.css', 'js': '.js', 'icons': '.svg'}
SOURCE = 'https://modland.com/allmods.zip'


def build_site(root, output, index, min_tracks=1, composer_names=None, version=None,
               sample_index=None, sample_checksums=None, allow_partial_samples=False):
    root, output, index = Path(root).resolve(), Path(output).resolve(), Path(index).resolve()
    if (output == root or output in root.parents or output == index or output in index.parents
            or (root in output.parents and output != root / '_site')):
        raise ValueError('Output cannot contain or overwrite the source tree or catalogue')
    data = json.loads(index.read_text(encoding='utf-8'))
    if (not isinstance(data, dict) or data.get('source') != SOURCE
            or not isinstance(data.get('tracks'), list) or len(data['tracks']) < min_tracks):
        raise ValueError(f'Invalid or incomplete Modland index (need at least {min_tracks:,} tracks)')

    if data.get('sample_index') is not None and sample_index is None:
        raise ValueError('Catalogue requires its static sample index')
    if data.get('sample_index') is not None and data.get('sample_index') != {'version':1}:
        raise ValueError('Invalid sample-index catalogue marker')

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

    samples = None
    sample_status = None
    sample_manifest = None
    sample_chunks = None
    label_full = label_manifest = label_chunks = None
    if sample_index is not None:
        if sample_checksums is None:
            raise ValueError('Sample index requires the matching Modland checksum manifest')
        if Path(sample_index).is_symlink() or Path(sample_checksums).is_symlink():
            raise ValueError('Unsafe sample index or checksum manifest')
        sample_path = Path(sample_index).resolve()
        checksum_path = Path(sample_checksums).resolve()
        if output == sample_path or output in sample_path.parents or output == checksum_path or output in checksum_path.parents:
            raise ValueError('Output cannot overwrite the sample index or checksums')
        entries = []
        for row in data['tracks']:
            if not isinstance(row, list) or len(row) < 2 or not isinstance(row[0],str) or not isinstance(row[1],int):
                raise ValueError('Malformed catalogue entry')
            entries.append((row[0],row[1]))
        checksums = read_checksums(checksum_path,entries)
        sample_data = read_index(sample_path)
        validate_index(sample_data,dict(entries),checksums,allow_partial_samples)
        samples = json.dumps(sample_data,ensure_ascii=False,separators=(',',':')).encode('utf-8')
        sample_status = json.dumps(make_status_index(sample_data),ensure_ascii=False,separators=(',',':')).encode('utf-8')
        sample_manifest, sample_chunks = make_chunks(sample_data, samples)
        label_full, label_manifest, label_chunks = make_label_chunks(sample_data)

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
    (output / 'data').mkdir(exist_ok=True)
    if samples is None:
        # Drop obsolete derived tags from older catalogues.
        if 'technical_tags' in data:
            staged_index = {key:value for key,value in data.items() if key != 'technical_tags'}
            (output / 'data/index.json').write_text(json.dumps(staged_index,ensure_ascii=False,separators=(',',':'))+'\n',encoding='utf-8')
        else:
            shutil.copyfile(index, output / 'data/index.json')
    else:
        staged_index = {**{key:value for key,value in data.items() if key != 'technical_tags'}, 'sample_index': {'version':1}, 'archive_checksums': archive_checksums_from_manifest(data,checksums)}
        (output / 'data/index.json').write_text(json.dumps(staged_index,ensure_ascii=False,separators=(',',':'))+'\n',encoding='utf-8')
    if names is not None:
        (output / 'data/composers.json').write_bytes(names)
    if samples is not None:
        (output / 'data/sample-index.json').write_bytes(samples)
        (output / 'data/sample-status.json').write_bytes(sample_status)
        (output / 'data/sample-manifest.json').write_bytes(json_bytes(sample_manifest))
        chunks_dir = output / 'data/sample-chunks'
        chunks_dir.mkdir()
        for name, content in sample_chunks.items():
            (chunks_dir / name).write_bytes(content)
        (output / 'data/sample-label-index.json').write_bytes(label_full)
        (output / 'data/sample-label-manifest.json').write_bytes(json_bytes(label_manifest))
        labels_dir = output / 'data/sample-label-chunks'
        labels_dir.mkdir()
        for name, content in label_chunks.items():
            (labels_dir / name).write_bytes(content)
    print(f'Staged {len(sources) + 1 + (names is not None) + (5 + len(sample_chunks) + len(label_chunks) if samples is not None else 0)} site files and {len(data["tracks"]):,} catalogue entries in {output}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', default='_site', help='Output directory (recreated)')
    parser.add_argument('--index', default='data/index.json', help='Metadata-only catalogue')
    parser.add_argument('--min-tracks', type=int, default=1, help='Reject unexpectedly small catalogues')
    parser.add_argument('--composer-names', help='Optional public composer-name snapshot (not cached offline)')
    parser.add_argument('--sample-index', help='Optional static sample metadata index (.json or .json.gz)')
    parser.add_argument('--sample-checksums', help='Matching Modland allmods_md5.zip; required with --sample-index')
    parser.add_argument('--allow-partial-samples', action='store_true', help='Stage an explicitly labelled incomplete index')
    parser.add_argument('--version', help='Release tag or git describe version for About')
    args = parser.parse_args()
    if args.min_tracks < 1:
        parser.error('--min-tracks must be at least 1')
    build_site(ROOT, args.output, args.index, args.min_tracks, args.composer_names, args.version,
               args.sample_index, args.sample_checksums, args.allow_partial_samples)


if __name__ == '__main__':
    main()
