#!/usr/bin/env python3
"""Import and refresh Mod Archive metadata for the Modland catalogue."""
import argparse
from bisect import bisect_right
from collections import defaultdict
import csv
from decimal import Decimal
from html import unescape
import os
from pathlib import Path
import re
import time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import build_opener, Request
import xml.etree.ElementTree as ET

from demozoo import NoRedirect, fetch_json, index_paths, match_name, read_json, read_seed, write_json, write_seed

API_URL = 'https://api.modarchive.org/xml-tools.php'
UPLOADS_RSS = 'https://modarchive.org/rss.php?request=uploads'
USER_AGENT = 'ShallowMOD metadata sync (github.com/ventti/shallowmod)'
REQUEST_LIMIT = 20
MAX_XML_BYTES = 4 * 1024 * 1024
MAX_PAGES = 25
SEED = Path(__file__).resolve().parent.parent / 'data/modarchive-seed.json.gz'


def catalogue_sizes(index, min_tracks=1):
    index_paths(index, min_tracks)
    return {row[0]: row[1] for row in index['tracks']}


def filename(path):
    return path.rsplit('/', 1)[-1]


def clean(value):
    return ' '.join(value.split())[:255] if value else ''


def metadata(ident, size, title, genre):
    genre = clean(genre)
    if genre.casefold() in {'n/a', 'unknown', 'unclassified', 'none', 'unset', 'no genre', 'not specified'}:
        genre = ''
    return {'id': ident, 'size': size, 'title': clean(title), 'genre': genre}


def size_bounds(value):
    value = value.strip()
    if re.fullmatch(r'[0-9]+(?:\s*B)?', value, re.IGNORECASE):
        size = int(value.rstrip('Bb '))
        return size, size
    # The community CSV reports rounded binary units.
    match = re.fullmatch(r'([0-9]+\.[0-9]{2})\s*([KM])i?B', value, re.IGNORECASE)
    if not match:
        raise ValueError(f'Unsupported Mod Archive CSV size: {value!r}')
    unit = 1024 if match[2].upper() == 'K' else 1024 ** 2
    center = Decimal(match[1]) * unit
    tolerance = Decimal('0.005') * unit
    return int((center - tolerance).to_integral_value(rounding='ROUND_CEILING')), int(center + tolerance)


def seed_from_csv(index, source):
    paths = catalogue_sizes(index)
    by_name = defaultdict(list)
    for path in paths:
        by_name[filename(path).casefold()].append(path)
    dz_titles = {row[0]: row[2].get('title') for row in index['tracks'] if len(row) == 3}
    reader = csv.DictReader(source, strict=True)
    required = {'mod_id', 'mod_status', 'mod_filename', 'mod_title', 'mod_size',
                'mod_format', 'mod_channel', 'mod_genre'}
    if not required.issubset(reader.fieldnames or ()):
        raise ValueError('Mod Archive CSV is missing required columns')
    candidates = defaultdict(dict)
    seen = set()
    for row in reader:
        if row['mod_status'] == 'absent':
            continue
        if None in row or any(row[field] is None for field in required) or row['mod_status'] != 'present':
            raise ValueError(f'Invalid Mod Archive CSV row at line {reader.line_num}')
        if row['mod_format'].upper() != 'MOD' or row['mod_channel'] != '4':
            continue
        names = by_name.get(row['mod_filename'].casefold())
        if not names:
            continue
        ident = int(row['mod_id'])
        if ident <= 0 or ident in seen:
            raise ValueError(f'Invalid or repeated Mod Archive ID at line {reader.line_num}')
        seen.add(ident)
        low, high = size_bounds(row['mod_size'])
        targets = [path for path in names if low <= paths[path] <= high]
        for path in targets:
            title = match_name(row['mod_title'])
            corroborated = title and title in {match_name(dz_titles.get(path) or ''), match_name(filename(path)[:-4])}
            candidates[path][ident] = (
                metadata(ident, paths[path], row['mod_title'], row['mod_genre'])
                if len(targets) == 1 and (low == high or corroborated) else None
            )
    return {'version': 1, 'records': {
        path: next(iter(matches.values())) for path, matches in sorted(candidates.items())
        if len(matches) == 1 and next(iter(matches.values())) is not None
    }}


def prepare_index(index, previous=None, seed=None, min_tracks=1):
    paths = catalogue_sizes(index, min_tracks)
    old_paths = catalogue_sizes(previous, min_tracks) if previous is not None else paths
    prior = (previous if previous is not None else index).get('modarchive')
    if prior is None and seed is None:
        return index
    snapshot = prior if prior is not None else seed
    if any(value is not None and (value.get('version') != 1 or not isinstance(value.get('records'), dict))
           for value in (snapshot, seed)):
        raise ValueError('Invalid Mod Archive snapshot')
    include_seed = seed is not None and not snapshot.get('seeded')
    records = {**(seed['records'] if include_seed else {}), **snapshot['records']}
    # A new duplicate destination makes a previously inferred match ambiguous.
    eligible = unique_paths(paths)
    records = {path: value for path, value in records.items()
               if path in eligible and value['size'] == paths[path]}
    pending = {path for path in snapshot.get('pending', []) if path in eligible}
    pending.update(path for path in eligible if old_paths.get(path) != paths[path])
    active = snapshot.get('active')
    if active and (active['path'] not in eligible or paths[active['path']] != active['size']):
        active = None
    return {**index, 'modarchive': {
        'version': 1, 'records': records, 'pending': sorted(pending),
        'seeded': bool(include_seed or snapshot.get('seeded')), 'cursor': snapshot.get('cursor', ''), 'active': active,
        'uploads_seen': snapshot.get('uploads_seen', []), 'uploads_pending': snapshot.get('uploads_pending', []),
        'prefer_pending': snapshot.get('prefer_pending', True),
    }}


def unique_paths(paths):
    groups = defaultdict(list)
    for path, size in paths.items():
        groups[filename(path).casefold(), size].append(path)
    return {group[0] for group in groups.values() if len(group) == 1}


def parse_xml(body):
    if b'<!DOCTYPE' in body:
        raise ValueError('Unexpected Mod Archive XML document type')
    return ET.fromstring(body)


def api_xml(body):
    root = parse_xml(body)
    if root.tag != 'modarchive' or root.find('error') is not None:
        raise ValueError('Mod Archive rejected the XML request')
    return root


def xml_page(body, page):
    root = api_xml(body)
    modules = root.findall('module')
    pages = root.findtext('totalpages')
    if pages is None and not modules and root.findtext('results') == '0' and page == 1:
        return [], 0
    if pages is None or not pages.isascii() or not pages.isdecimal():
        raise ValueError('Mod Archive response has no page count')
    total = int(pages)
    if (modules and total < page) or (not modules and (page > 1 or root.findtext('results') != '0')):
        raise ValueError('Mod Archive response has inconsistent pagination')
    return xml_modules(modules), total


def xml_modules(modules, default_id=None):
    records = []
    for module in modules:
        name = module.findtext('filename')
        size = module.findtext('bytes') or module.findtext('size')
        ident = module.findtext('id') or (str(default_id) if default_id is not None else '')
        channels = module.findtext('channels')
        fmt = module.findtext('format')
        if not name or not all(value and value.isascii() and value.isdecimal() for value in (size, ident, channels)) or not fmt:
            raise ValueError('Mod Archive response has incomplete module metadata')
        if int(ident) < 1 or (default_id is not None and int(ident) != default_id):
            raise ValueError('Mod Archive response has an invalid module ID')
        if fmt.upper() == 'MOD' and int(channels) == 4:
            records.append((unescape(name), metadata(
                int(ident), int(size), unescape(module.findtext('songtitle') or module.findtext('title') or ''),
                unescape(module.findtext('genretext') or module.findtext('genrename') or ''),
            )))
    return records


def fetch_xml(url):
    request = Request(url, headers={'Accept': 'application/xml, application/rss+xml', 'User-Agent': USER_AGENT})
    # The API key is in the query string, so reject redirects.
    with build_opener(NoRedirect()).open(request, timeout=30) as response:
        body = response.read(MAX_XML_BYTES + 1)
    if len(body) > MAX_XML_BYTES:
        raise ValueError('Mod Archive response is too large')
    return body


def fetch_page(key, name, page):
    query = urlencode({'key': key, 'request': 'search', 'query': name, 'type': 'filename',
                       'format': 'MOD', 'page': page})
    return xml_page(fetch_xml(f'{API_URL}?{query}'), page)


def fetch_module(key, ident):
    query = urlencode({'key': key, 'request': 'view_by_moduleid', 'query': ident})
    try:
        modules = api_xml(fetch_xml(f'{API_URL}?{query}')).findall('module')
    except HTTPError as exc:
        if exc.code in (404, 410):
            return []
        raise
    if len(modules) != 1:
        raise ValueError('Mod Archive module lookup did not return one record')
    return xml_modules(modules, default_id=ident)


def uploads_ids(body):
    channel = parse_xml(body).find('channel')
    if channel is None:
        raise ValueError('Mod Archive uploads feed has no RSS channel')
    ids = []
    for item in channel.findall('item'):
        enclosure = item.find('enclosure')
        urls = [item.findtext(tag) for tag in ('link', 'guid')]
        if enclosure is not None:
            urls.append(enclosure.get('url'))
        for url in filter(None, urls):
            parsed = urlsplit(url)
            if parsed.hostname not in {'modarchive.org', 'api.modarchive.org', 'www.modarchive.org'}:
                continue
            query = parse_qs(parsed.query)
            ident = query.get('moduleid', [''])[0]
            if query.get('request') == ['view_by_moduleid']:
                ident = query.get('query', [''])[0]
            if re.fullmatch(r'[1-9][0-9]{0,9}', ident):
                ids.append(int(ident))
                break
    if not ids and channel.findall('item'):
        raise ValueError('Mod Archive uploads feed has no module links')
    return list(dict.fromkeys(ids))


def sync_uploads(index, key, limit, feed=fetch_xml, fetcher=fetch_module, sleeper=time.sleep):
    state = index.get('modarchive', {})
    seen = list(state.get('uploads_seen', []))
    queue = list(state.get('uploads_pending', []))
    pending = set(state.get('pending', []))
    feed_failed = False
    try:
        # Keep a rolling overlap of IDs to cover feed reordering and retried runs.
        fresh = uploads_ids(feed(UPLOADS_RSS))
        known = set(seen) | set(queue)
        queue.extend(ident for ident in reversed(fresh) if ident not in known)
    except (HTTPError, URLError, OSError, ValueError, ET.ParseError):
        feed_failed = True
    paths = catalogue_sizes(index)
    by_name_size = {(filename(path).casefold(), paths[path]): path for path in unique_paths(paths)}
    used = 0
    error = None
    for ident in queue[:limit]:
        if used:
            sleeper(1.1)
        used += 1
        try:
            rows = fetcher(key, ident)
        except (HTTPError, URLError, OSError, ValueError, ET.ParseError) as exc:
            error = f'HTTP {exc.code}' if isinstance(exc, HTTPError) else 'network error or invalid XML'
            break
        for name, value in rows:
            path = by_name_size.get((name.casefold(), value['size']))
            if path:
                # A filename lookup checks for competing IDs before publishing.
                pending.add(path)
        seen.append(ident)
    deferred = queue[used - 1:used] if error else []
    return {**index, 'modarchive': {
        **state, 'version': 1, 'records': state.get('records', {}), 'pending': sorted(pending),
        'uploads_seen': seen[-1024:], 'uploads_pending': queue[used:] + deferred,
    }}, used, feed_failed, error


def sync_index(index, key, limit=REQUEST_LIMIT, fetcher=fetch_page, sleeper=time.sleep):
    paths = catalogue_sizes(index)
    eligible = sorted(unique_paths(paths))
    old = index.get('modarchive', {})
    records = dict(old.get('records', {}))
    pending = set(old.get('pending', []))
    cursor = old.get('cursor', '')
    prefer_pending = old.get('prefer_pending', True)
    active = old.get('active')
    attempted, error, requests = set(), None, 0
    if not eligible:
        return index, requests, error

    for _ in range(limit):
        if active is None:
            position = bisect_right(eligible, cursor) % len(eligible)
            if pending and prefer_pending:
                path = min(pending)
            else:
                path = eligible[position]
                if path in attempted:
                    if not pending:
                        break
                    path = min(pending)
                else:
                    cursor = path
            prefer_pending = not prefer_pending
            active = {'path': path, 'size': paths[path], 'page': 1, 'candidate': None}

        path, size, page = active['path'], active['size'], active['page']
        if requests:
            sleeper(1.1)
        requests += 1
        try:
            rows, total = fetcher(key, filename(path), page)
        except (HTTPError, URLError, OSError, ValueError, ET.ParseError) as exc:
            # Do not log upstream bodies, request URLs, or exceptions containing the key.
            error = f'HTTP {exc.code}' if isinstance(exc, HTTPError) else 'network error or invalid XML'
            break
        if total > MAX_PAGES:
            # An incomplete search cannot establish a unique match.
            active = None
        else:
            matches = {value['id']: value for name, value in rows
                       if name.casefold() == filename(path).casefold() and value['size'] == size}
            candidate = active['candidate']
            if candidate is not None:
                matches.setdefault(candidate['id'], candidate)
            if len(matches) > 1 or page >= total:
                if len(matches) == 1:
                    records[path] = next(iter(matches.values()))
                else:
                    records.pop(path, None)
                active = None
            else:
                active = {**active, 'page': page + 1, 'candidate': next(iter(matches.values()), None)}
        if active is None:
            attempted.add(path)
            pending.discard(path)
    state = {**old, 'version': 1, 'records': records, 'pending': sorted(pending), 'cursor': cursor,
             'seeded': old.get('seeded', False),
             'active': active, 'prefer_pending': prefer_pending}
    return {**index, 'modarchive': state}, requests, error


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    seed = commands.add_parser('seed', help='Extract a seed from an existing metadata CSV')
    seed.add_argument('--index', required=True)
    seed.add_argument('--csv', required=True)
    seed.add_argument('--output', required=True)
    prepare = commands.add_parser('prepare', help='Carry forward metadata into a rebuilt catalogue')
    prepare.add_argument('--index', required=True)
    prepare.add_argument('--seed', type=Path)
    previous = prepare.add_mutually_exclusive_group()
    previous.add_argument('--previous')
    previous.add_argument('--previous-url')
    prepare.add_argument('--min-tracks', type=int, default=1)
    sync = commands.add_parser('sync', help='Refresh new and existing tracks with a bounded API budget')
    sync.add_argument('--index', required=True)
    sync.add_argument('--limit', type=int, default=REQUEST_LIMIT)
    args = parser.parse_args()
    if args.command == 'seed':
        with open(args.csv, newline='', encoding='utf-8-sig') as source:
            result = seed_from_csv(read_json(args.index), source)
        write_seed(args.output, result)
        print(f'Seeded {len(result["records"]):,} Mod Archive matches')
    elif args.command == 'prepare':
        if args.min_tracks < 1:
            parser.error('--min-tracks must be positive')
        seed_path = args.seed or (SEED if SEED.is_file() else None)
        prior = (fetch_json(args.previous_url) if args.previous_url else
                 read_json(args.previous) if args.previous else None)
        result = prepare_index(read_json(args.index), prior, read_seed(seed_path) if seed_path else None,
                               args.min_tracks)
        write_json(args.index, result)
        print(f'Prepared {len(result.get("modarchive", {}).get("records", {})):,} Mod Archive matches')
    else:
        if not 1 <= args.limit <= REQUEST_LIMIT:
            parser.error(f'--limit must be between 1 and {REQUEST_LIMIT}')
        key = os.environ.get('MODARCHIVE_API_KEY', '').strip()
        if not key:
            print('MODARCHIVE_API_KEY is unset. Skipping Mod Archive sync.')
            return
        index = read_json(args.index)
        recent_requests = 0
        upload_error = None
        if args.limit > 1:
            index, recent_requests, feed_failed, upload_error = sync_uploads(index, key, args.limit // 2)
            if feed_failed:
                print('Mod Archive uploads feed unavailable. Continuing with saved work.')
        if upload_error:
            print(f'Mod Archive deferred an upload lookup ({upload_error}).')
        if upload_error in {'HTTP 401', 'HTTP 403', 'HTTP 429'}:
            result, requests, error = index, 0, upload_error
        else:
            if recent_requests:
                time.sleep(1.1)
            result, requests, error = sync_index(index, key, args.limit - recent_requests)
        write_json(args.index, result)
        print(f'Mod Archive sync used {recent_requests + requests} API request(s).')
        if error:
            print(f'Mod Archive sync paused ({error}). The next run will retry.')


if __name__ == '__main__':
    main()
