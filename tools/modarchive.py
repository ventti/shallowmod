#!/usr/bin/env python3
"""Match Mod Archive metadata to Modland using their published MD5 values.

The hashes identify archive files, not security-sensitive content. MOD files are
never downloaded by this importer. The optional community CSV is a historical
snapshot; live updates use the official XML API and an application-specific key.
"""
import argparse
from bisect import bisect_right
from collections import defaultdict
import csv
from html import unescape
from html.entities import html5
import io
import os
from pathlib import Path
import re
import ssl
import subprocess
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, build_opener
import xml.etree.ElementTree as ET
import zipfile

from demozoo import NoRedirect, fetch_json, index_paths, read_json, read_seed, write_json, write_seed
from archive_checksums import archive_checksums_from_manifest

HASH_URL = 'https://modland.com/pub/documents/allmods_md5.zip'
API_URL = 'https://api.modarchive.org/xml-tools.php'
USER_AGENT = 'ShallowMOD metadata sync (https://github.com/ventti/shallowmod)'
REQUEST_LIMIT = 20
MAX_XML_BYTES = 4 * 1024 * 1024
MAX_MANIFEST_BYTES = 256 * 1024 * 1024
MAX_PAGES = 25
SEED = Path(__file__).resolve().parent.parent / 'data/modarchive-seed.json.gz'
HASH = re.compile(r'[0-9a-f]{32}\Z')
ENTITY = re.compile(r'&(?:#[xX][0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);')
MAX_ID = 2**53 - 1


def catalogue_sizes(index, min_tracks=1):
    index_paths(index, min_tracks)
    return {row[0]: row[1] for row in index['tracks']}


def valid_hash(value):
    return isinstance(value, str) and HASH.fullmatch(value) is not None


def read_hashes(path, index, min_tracks=1):
    """Read only indexed paths from the official ZIP, rejecting incomplete input."""
    paths = catalogue_sizes(index, min_tracks)
    found = {}
    with zipfile.ZipFile(path) as archive:
        infos = [entry for entry in archive.infolist() if entry.filename == 'allmods_md5.txt']
        if len(infos) != 1 or infos[0].file_size > MAX_MANIFEST_BYTES:
            raise ValueError('Invalid Modland checksum manifest')
        with archive.open(infos[0]) as raw:
            for line in io.TextIOWrapper(raw, encoding='utf-8', errors='strict'):
                digest, sep, name = line.rstrip('\r\n').partition(' ')
                digest = digest.lower()
                if not sep or not valid_hash(digest) or not name:
                    raise ValueError('Malformed Modland checksum entry')
                if name in paths:
                    if name in found and found[name] != digest:
                        raise ValueError('Conflicting Modland checksum entries')
                    found[name] = digest
    if len(paths) >= 100 and len(found) * 100 < len(paths) * 99:
        raise ValueError('Incomplete Modland checksum manifest')
    return found


def decode_entities(value):
    """Decode complete HTML entities once, leaving unknown and literal text alone."""
    def decode(match):
        entity = match.group()
        return unescape(entity) if entity.startswith('&#') or entity[1:] in html5 else entity
    return ENTITY.sub(decode, value)


def clean(value):
    return ' '.join(value.split())[:255] if isinstance(value, str) else ''


def metadata(ident, size, title, genre, digest):
    if type(ident) is not int or not 1 <= ident <= MAX_ID or type(size) is not int or size < 0 or not valid_hash(digest):
        raise ValueError('Invalid Mod Archive match')
    if not isinstance(title, str) or not isinstance(genre, str):
        raise ValueError('Invalid Mod Archive metadata')
    genre = clean(genre)
    if genre.casefold() in {'n/a', 'unknown', 'unclassified', 'none', 'unset', 'no genre', 'not specified'}:
        genre = ''
    return {'id': ident, 'size': size, 'title': clean(title), 'genre': genre, 'md5': digest}


def checked_record(value, decode=False):
    if not isinstance(value, dict):
        raise ValueError('Invalid Mod Archive record')
    title, genre = value.get('title'), value.get('genre')
    if decode:
        title = decode_entities(title) if isinstance(title, str) else title
        genre = decode_entities(genre) if isinstance(genre, str) else genre
    return metadata(value.get('id'), value.get('size'), title, genre, value.get('md5'))


def choose(records):
    """Keep identical source descriptions; don't choose between conflicting ones."""
    if not records or len({(v['title'], v['genre']) for v in records}) != 1:
        return None
    return min(records, key=lambda v: v['id'])


def seed_from_csv(index, source, hashes):
    paths = catalogue_sizes(index)
    wanted = set(hashes.values())
    # The historical export is a line-oriented CSV and includes a few broken
    # rows. Parse them independently so an unclosed quote cannot swallow later
    # records. Multiline CSV fields are intentionally not accepted.
    first = source.readline()
    try:
        fields = next(csv.reader([first], strict=True))
    except (StopIteration, csv.Error) as exc:
        raise ValueError('Invalid Mod Archive CSV header') from exc
    required = {'mod_id', 'mod_status', 'mod_title', 'mod_md5', 'mod_format', 'mod_channel', 'mod_genre'}
    if len(fields) != len(set(fields)) or not required.issubset(fields):
        raise ValueError('Mod Archive CSV is missing required columns')
    candidates, seen, skipped = defaultdict(dict), set(), 0
    for line in source:
        try:
            values = next(csv.reader([line], strict=True))
        except (StopIteration, csv.Error):
            skipped += 1
            continue
        if len(values) >= 2 and values[1] == 'absent':
            continue
        if len(values) != len(fields):
            skipped += 1
            continue
        row = dict(zip(fields, values))
        if row.get('mod_status') != 'present':
            skipped += 1
            continue
        digest = row['mod_md5'].lower()
        if row['mod_format'].upper() != 'MOD' or row['mod_channel'] != '4' or not valid_hash(digest):
            continue
        if not row['mod_id'].isascii() or not row['mod_id'].isdecimal():
            skipped += 1
            continue
        ident = int(row['mod_id'])
        if not 1 <= ident <= MAX_ID or ident in seen:
            raise ValueError('Invalid or repeated Mod Archive ID')
        seen.add(ident)
        if digest in wanted:
            candidates[digest][ident] = metadata(ident, 0, decode_entities(row['mod_title']), decode_entities(row['mod_genre']), digest)
    chosen = {digest: choose(list(values.values())) for digest, values in candidates.items()}
    records = {}
    for path in sorted(paths):
        digest = hashes.get(path)
        match = chosen.get(digest)
        if match:
            records[path] = {**match, 'size': paths[path]}
    return {'version': 2, 'decoded_entities': True, 'source': 'https://github.com/vivyir/marchive-open-db',
            'snapshot': '2021-07-25', 'records': records, 'skipped_rows': skipped}


def validate_snapshot(snapshot):
    if not isinstance(snapshot, dict) or snapshot.get('version') != 2 or not isinstance(snapshot.get('records'), dict):
        raise ValueError('Invalid Mod Archive snapshot')
    decoded = snapshot.get('decoded_entities', False)
    if type(decoded) is not bool:
        raise ValueError('Invalid Mod Archive text encoding state')
    return {path: checked_record(value, decode=not decoded) for path, value in snapshot['records'].items()}


def prepare_index(index, hashes, previous=None, seed=None, min_tracks=1):
    """Preserve other sources and discard records whose file hash no longer agrees."""
    paths = catalogue_sizes(index, min_tracks)
    old_paths = catalogue_sizes(previous, min_tracks) if previous is not None else paths
    prior = (previous if previous is not None else index).get('modarchive')
    old_records = validate_snapshot(prior) if prior is not None else {}
    seed_records = validate_snapshot(seed) if seed is not None else {}
    prior = prior or {}
    pending = prior.get('pending', [])
    cursor = prior.get('cursor', '')
    if (not isinstance(pending, list) or any(not valid_hash(h) for h in pending)
            or len(set(pending)) != len(pending) or (cursor and not valid_hash(cursor))):
        raise ValueError('Invalid Mod Archive sync state')
    eligible_hashes = set(hashes.values())
    pending = set(pending) & eligible_hashes
    use_seed = seed is not None and not prior.get('seeded', False)
    source = {**(seed_records if use_seed else {}), **old_records}
    records = {}
    for path, value in source.items():
        if path in paths and hashes.get(path) == value['md5'] and value['size'] == paths[path]:
            records[path] = value
        elif path in paths and path in hashes and path in old_records:
            pending.add(hashes[path])
    if previous is not None:
        pending.update(hashes[path] for path in paths if path in hashes and old_paths.get(path) != paths[path])
    active = prior.get('active')
    if active is not None:
        if (not isinstance(active, dict) or not valid_hash(active.get('hash')) or type(active.get('page')) is not int
                or not 1 <= active['page'] <= MAX_PAGES or not isinstance(active.get('candidates'), list)):
            raise ValueError('Invalid active Mod Archive lookup')
        active = {**active, 'candidates': [checked_record(v, decode=not prior.get('decoded_entities', False)) for v in active['candidates']]}
        if any(v['md5'] != active['hash'] for v in active['candidates']):
            raise ValueError('Invalid Mod Archive lookup candidate')
        if active['hash'] not in eligible_hashes:
            active = None
    result = {**index, 'modarchive': {
        'version': 2, 'decoded_entities': True, 'records': records, 'pending': sorted(pending), 'cursor': cursor,
        'seeded': bool(use_seed or prior.get('seeded', False)), 'active': active,
        'prefer_pending': bool(prior.get('prefer_pending', True)),
    }}
    return {**result, 'archive_checksums': archive_checksums_from_manifest(result,hashes)}


def api_xml(body):
    if len(body) > MAX_XML_BYTES or b'<!DOCTYPE' in body.upper():
        raise ValueError('Invalid Mod Archive XML')
    root = ET.fromstring(body)
    if root.tag != 'modarchive' or root.find('error') is not None:
        raise ValueError('Mod Archive rejected the XML request')
    return root


def xml_page(body, page, digest):
    root = api_xml(body)
    modules = root.findall('module')
    pages = root.findtext('totalpages')
    if pages is None and not modules and root.findtext('results') == '0' and page == 1:
        return [], 0
    # Hash search is documented as a single-module lookup; unlike paged
    # searches it may omit totalpages. Do not accept multiple unpaged modules.
    if pages is None and len(modules) == 1 and page == 1:
        total = 1
    elif pages is not None and pages.isascii() and pages.isdecimal():
        total = int(pages)
    else:
        raise ValueError('Mod Archive response has no page count')
    if (modules and total < page) or (not modules and (page > 1 or root.findtext('results') != '0')):
        raise ValueError('Mod Archive response has inconsistent pagination')
    results = []
    for module in modules:
        ident, size, channels = module.findtext('id'), module.findtext('bytes') or module.findtext('size'), module.findtext('channels')
        source_hash, fmt = (module.findtext('hash') or '').lower(), module.findtext('format')
        if (not all(v and v.isascii() and v.isdecimal() for v in (ident, size, channels))
                or source_hash != digest or not fmt):
            raise ValueError('Invalid Mod Archive module or checksum')
        if fmt.upper() == 'MOD' and int(channels) == 4:
            results.append(metadata(int(ident), int(size), decode_entities(module.findtext('songtitle') or module.findtext('title') or ''),
                                    decode_entities(module.findtext('genretext') or module.findtext('genrename') or ''), source_hash))
    return results, total


def fetch_xml(url):
    request = Request(url, headers={'Accept': 'application/xml', 'User-Agent': USER_AGENT})
    try:
        with build_opener(NoRedirect()).open(request, timeout=30) as response:
            body = response.read(MAX_XML_BYTES + 1)
    except URLError as error:
        if not isinstance(error.reason, ssl.SSLCertVerificationError):
            raise
        # The API key is in the URL; pass it on stdin, never in process arguments.
        config = 'url = "' + url.replace('\\', '\\\\').replace('"', '\\"') + '"\n'
        config += 'header = "Accept: application/xml"\nheader = "User-Agent: ' + USER_AGENT + '"\n'
        result = subprocess.run(['curl', '-fsS', '--max-redirs', '0', '--max-time', '30',
                                 '--max-filesize', str(MAX_XML_BYTES), '--config', '-'],
                                input=config.encode(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True)
        body = result.stdout
    if len(body) > MAX_XML_BYTES:
        raise ValueError('Mod Archive XML is too large')
    return body


def fetch_page(key, digest, page):
    query = urlencode({'key': key, 'request': 'search', 'query': digest, 'type': 'hash', 'page': page})
    return xml_page(fetch_xml(f'{API_URL}?{query}'), page, digest)


def sync_index(index, hashes, key, limit=REQUEST_LIMIT, fetcher=fetch_page, sleeper=time.sleep):
    paths = catalogue_sizes(index)
    if type(limit) is not int or not 0 <= limit <= REQUEST_LIMIT or not key or '\n' in key or '\r' in key:
        raise ValueError('Invalid Mod Archive request budget or key')
    old = index.get('modarchive')
    records = validate_snapshot(old)
    groups = defaultdict(list)
    for path in paths:
        if path in hashes:
            groups[hashes[path]].append(path)
    eligible = sorted(groups)
    if not eligible:
        return index, 0, None
    pending = set(old.get('pending', [])) & set(eligible)
    cursor, active = old.get('cursor', ''), old.get('active')
    if active and not old.get('decoded_entities', False):
        active = {**active, 'candidates': [checked_record(v, decode=True) for v in active['candidates']]}
    prefer_pending = old.get('prefer_pending', True)
    attempted, requests, error = set(), 0, None
    for _ in range(limit):
        if active is None:
            if pending and prefer_pending:
                digest = min(pending)
            else:
                digest = eligible[bisect_right(eligible, cursor) % len(eligible)]
                if digest in attempted:
                    if not pending:
                        break
                    digest = min(pending)
                else:
                    cursor = digest
            prefer_pending = not prefer_pending
            active = {'hash': digest, 'page': 1, 'candidates': []}
        digest, page = active['hash'], active['page']
        if requests:
            sleeper(1.1)
        requests += 1
        try:
            rows, total = fetcher(key, digest, page)
            rows = [checked_record(value) for value in rows]
            if any(value['md5'] != digest for value in rows) or type(total) is not int or total < 0:
                raise ValueError('Invalid Mod Archive response')
        except (HTTPError, URLError, OSError, ValueError, ET.ParseError, subprocess.SubprocessError) as exc:
            error = f'HTTP {exc.code}' if isinstance(exc, HTTPError) else 'network error or invalid XML'
            break
        if total > MAX_PAGES:
            # Incomplete pagination must not overwrite a verified older record.
            active = None
        else:
            candidates = {value['id']: value for value in active['candidates']}
            for value in rows:
                if value['id'] in candidates and candidates[value['id']] != value:
                    error = 'inconsistent Mod Archive response'
                    break
                candidates[value['id']] = value
            if error:
                break
            if page >= total:
                selected = choose(list(candidates.values()))
                for path in groups[digest]:
                    records.pop(path, None)
                    if selected and selected['size'] == paths[path]:
                        records[path] = {**selected, 'size': paths[path]}
                active = None
            else:
                active = {'hash': digest, 'page': page + 1, 'candidates': list(candidates.values())}
        if active is None:
            attempted.add(digest)
            pending.discard(digest)
    state = {**old, 'decoded_entities': True, 'records': records, 'pending': sorted(pending), 'cursor': cursor,
             'active': active, 'prefer_pending': prefer_pending}
    result={**index, 'modarchive': state}
    return {**result, 'archive_checksums': archive_checksums_from_manifest(result,hashes)}, requests, error


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    seed = commands.add_parser('seed', help='Match a historical metadata CSV to Modland checksums')
    seed.add_argument('--index', required=True)
    seed.add_argument('--hashes', required=True)
    seed.add_argument('--csv', required=True)
    seed.add_argument('--output', required=True)
    prepare = commands.add_parser('prepare', help='Carry verified matches into a rebuilt catalogue')
    prepare.add_argument('--index', required=True)
    prepare.add_argument('--hashes', required=True)
    prepare.add_argument('--seed', type=Path)
    previous = prepare.add_mutually_exclusive_group()
    previous.add_argument('--previous')
    previous.add_argument('--previous-url')
    prepare.add_argument('--min-tracks', type=int, default=1)
    sync = commands.add_parser('sync', help='Refresh matches through the official API')
    sync.add_argument('--index', required=True)
    sync.add_argument('--hashes', required=True)
    sync.add_argument('--limit', type=int, default=REQUEST_LIMIT)
    args = parser.parse_args()
    index = read_json(args.index)
    if args.command == 'seed':
        hashes = read_hashes(args.hashes, index)
        with open(args.csv, newline='', encoding='utf-8-sig') as source:
            result = seed_from_csv(index, source, hashes)
        write_seed(args.output, result)
        print(f'Seeded {len(result["records"]):,} hash matches; skipped {result["skipped_rows"]} malformed rows.')
    elif args.command == 'prepare':
        if args.min_tracks < 1:
            parser.error('--min-tracks must be positive')
        hashes = read_hashes(args.hashes, index, args.min_tracks)
        seed_path = args.seed or (SEED if SEED.is_file() else None)
        prior = fetch_json(args.previous_url) if args.previous_url else read_json(args.previous) if args.previous else None
        result = prepare_index(index, hashes, prior, read_seed(seed_path) if seed_path else None, args.min_tracks)
        write_json(args.index, result)
        print(f'Prepared {len(result["modarchive"]["records"]):,} hash matches.')
    else:
        if not 1 <= args.limit <= REQUEST_LIMIT:
            parser.error(f'--limit must be between 1 and {REQUEST_LIMIT}')
        key = os.environ.get('MODARCHIVE_API_KEY', '').strip()
        if not key:
            print('MODARCHIVE_API_KEY is unset. Skipping Mod Archive sync.')
            return
        hashes = read_hashes(args.hashes, index)
        result, requests, error = sync_index(index, hashes, key, args.limit)
        write_json(args.index, result)
        print(f'Mod Archive sync used {requests} API request(s).')
        if error:
            print(f'Mod Archive sync paused ({error}). The next run will retry.')


if __name__ == '__main__':
    main()
