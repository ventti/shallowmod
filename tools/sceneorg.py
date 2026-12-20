#!/usr/bin/env python3
"""Enrich Modland tracks with Scene.org results and explicitly dated release notes."""
import argparse
from bisect import bisect_right
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
import gzip
from hashlib import sha256
import json
from pathlib import Path, PurePosixPath
import re
import time
from urllib.error import URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

from demozoo import fetch_json, index_paths, match_name, read_json, read_seed, write_json, write_seed

LISTING = 'https://ftp.scene.org/ls-lR.gz'
ARCHIVE = 'https://archive.scene.org/pub'
SEED = Path(__file__).resolve().parent.parent / 'data/sceneorg-seed.json.gz'
TEXT_LIMIT = 256 * 1024
RESULTS_NAME = re.compile(r'(?:[\w.-]*[-_])?results?(?:[-_][\w.-]+)?\.(?:txt|nfo|asc)', re.I)
PARTY_DIR = re.compile(r'^/parties/(\d{4})/([^/]+)(?:/|$)')
LS_FILE = re.compile(
    r'^-\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s+'
    r'((?:\d{4}-\d{2}-\d{2}\s+\S+|[A-Za-z]{3}\s+\d{1,2}\s+[\d:]+))\s+(.+)$'
)
RANK = re.compile(r'^\s*[oO]?(\d{1,4})\s*[.)]\s*(?:(\d+[.,]?\d*)\s*(?:pts?\.?|points?)\s+)?(.+?)\s+by\s+(.+)$', re.I)
TABLE_RANK = re.compile(r'^\s*[oO]?(\d{1,4})\s*\|\s*([\d.,]+)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|?\s*$')
MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split()
MONTH = r'(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)'
EXPLICIT_RELEASE = re.compile(r'^\s*(?:release\s+date|released(?:\s+on)?)\s*:\s*(.*?)\s*$', re.I | re.M)


@dataclass(frozen=True)
class ArchiveFile:
    path: str
    size: int
    stamp: str


@dataclass(frozen=True)
class Song:
    path: str
    size: int
    titles: tuple
    artists: tuple


def text(value):
    return ' '.join(value.split())[:255]


def clean_path(value):
    return value.startswith('/parties/') and all(part not in ('', '.', '..') for part in value[1:].split('/'))


def listing_files(lines):
    directory = ''
    files = {}
    for line in lines:
        line = line.rstrip('\r\n')
        if line.endswith(':') and re.match(r'^(?:\./|/|pub/|parties/)', line):
            candidate = '/' + line[:-1].removeprefix('./').lstrip('/')
            directory = re.sub(r'^/pub(?=/|$)', '', candidate).rstrip('/')
            continue
        if not PARTY_DIR.match(directory):
            continue
        match = LS_FILE.fullmatch(line)
        if not match:
            continue
        size, stamp, name = match.groups()
        path = directory + '/' + name
        if clean_path(path) and '/' not in name and '\ufffd' not in path:
            files[path] = ArchiveFile(path, int(size), stamp)
    if not any(path.lower().endswith('.mod') for path in files):
        raise ValueError('Scene.org listing contains no loose party MODs')
    return files


def normalized(value):
    return match_name(value)


def words(values):
    return tuple(sorted({normalized(value) for value in values if normalized(value)} - {'unknown'}))


def songs(index):
    index_paths(index)
    for path, size, *extra in index['tracks']:
        dz = extra[0] if extra else {}
        filename = PurePosixPath(path).stem
        folder = path.split('/')[1].lstrip('_')
        yield Song(path, size, words((filename, dz.get('title', ''))),
                   words((folder, *dz.get('authors', []))))


def music_category(value):
    return bool(re.search(r'music|tracked|tracker|^mods?$|^mmul|^4[ -]?ch|chiptune|multichannel', value, re.I))


def source_tasks(index, files):
    by_size_title = defaultdict(set)
    for song in songs(index):
        if not song.artists:
            continue
        for title in song.titles:
            for alias in (title, *(f'{artist} {title}' for artist in song.artists),
                          *(f'{title} by {artist}' for artist in song.artists)):
                by_size_title[song.size, alias].add(song)

    matches = defaultdict(list)
    tasks = {}
    notes = {path.casefold(): item for path, item in files.items() if path.lower().endswith(('.txt', '.nfo', '.diz'))}
    for path, item in files.items():
        if not path.lower().endswith('.mod') or not music_category(PurePosixPath(path).parent.name):
            continue
        options = by_size_title.get((item.size, normalized(PurePosixPath(path).stem)), set())
        if not options:
            continue
        party = PARTY_DIR.match(path).group(0).rstrip('/')
        candidates = sorted(options, key=lambda song: song.path)
        matches[party].append((item, candidates))
        if len(candidates) == 1:
            stem = path.rsplit('.', 1)[0].casefold()
            for extension in ('.txt', '.nfo', '.diz'):
                note = notes.get(stem + extension)
                if note and 0 < note.size <= TEXT_LIMIT:
                    tasks[note.path] = ('note', note, [(item, candidates)])
    for path, item in files.items():
        if not 0 < item.size <= TEXT_LIMIT or not RESULTS_NAME.fullmatch(PurePosixPath(path).name):
            continue
        party = PARTY_DIR.match(path).group(0).rstrip('/')
        if party in matches:
            tasks[path] = ('results', item, sorted(matches[party], key=lambda match: match[0].path))
    return tasks


def iso_date(year, month, day):
    try:
        return date(int(year), int(month), int(day)).isoformat()
    except ValueError:
        return None


def english_date(value, default_year=None):
    value = value.strip()
    if match := re.fullmatch(r'(\d{4})-(\d{2})-(\d{2})', value):
        return iso_date(*match.groups())
    if match := re.fullmatch(r'(\d{1,2})\.(\d{1,2})\.(\d{4})', value):
        return iso_date(match[3], match[2], match[1])
    day_first = re.fullmatch(rf'(\d{{1,2}})(?:st|nd|rd|th)?\s+({MONTH})(?:[ ,]+(\d{{4}}))?', value, re.I)
    month_first = re.fullmatch(rf'({MONTH})\s+(\d{{1,2}})(?:st|nd|rd|th)?(?:[ ,]+(\d{{4}}))?', value, re.I)
    if day_first or month_first:
        day, month, year = day_first.groups() if day_first else (month_first[2], month_first[1], month_first[3])
        if year or default_year:
            return iso_date(year or default_year, MONTHS.index(month[:3].lower()) + 1, day)
    return None


def event_dates(header, year):
    same_month = (
        rf'\b(\d{{1,2}})\s*[-–]\s*(\d{{1,2}})\s+({MONTH})\b(?:[ ,]+(\d{{4}}))?',
        rf'\b({MONTH})\s+(\d{{1,2}})\s*[-–]\s*(\d{{1,2}})\b(?:[ ,]+(\d{{4}}))?',
    )
    for i, pattern in enumerate(same_month):
        if match := re.search(pattern, header, re.I):
            start, end, month, explicit_year = match.groups() if i == 0 else (match[2], match[3], match[1], match[4])
            event_year = explicit_year or year
            dates = [english_date(f'{day} {month}', event_year) for day in (start, end)]
            if all(dates) and dates[0] <= dates[1]:
                return dates
    if match := re.search(r'^\s*(?:event date|party date|date)\s*:\s*(.+)$', header, re.I | re.M):
        value = english_date(match[1], year)
        if value:
            return [value, value]
    return [year, None]


def result_rows(value):
    section = ''
    rows = []
    first = len(value)
    offset = 0
    for line in value.splitlines(keepends=True):
        candidate = line.strip()
        if heading := re.match(r'^\s*>>(?!>)\s*(.+)$|^[-=]+\s*\[\s*([^\]]+)\s*\]\s*[-=]+$', candidate):
            section = text(heading[1] or heading[2])
        elif match := (TABLE_RANK.match(line) or RANK.match(line)):
            first = min(first, offset)
            rank, points, title, credit = match.groups()
            title = re.sub(r'\s+\([RS]\)\s*$', '', title.strip(), flags=re.I)
            rows.append((section, int(rank), points or '', text(title), text(credit)))
        offset += len(line)
    return value[:first], rows


def party_info(path):
    year, slug = PARTY_DIR.match(path).groups()
    name = re.sub(rf'[-_ ]?(?:{year}|{year[-2:]})$', '', slug, flags=re.I) or slug
    return year, slug, f'{name.replace("_", " ").replace("-", " ").title()} {year}'


def number_id(value):
    # Stable chart identifiers in a reserved safe-integer range.
    return 2 ** 48 + int(sha256(value.encode()).hexdigest()[:12], 16)


def has_credit(credit, song):
    credited = f' {normalized(credit)} '
    return any(f' {artist} ' in credited for artist in song.artists)


class UnsupportedResults(ValueError):
    pass


def records_from_task(kind, file, candidates, value):
    out = []
    if kind == 'note':
        dates = sorted({parsed for raw in EXPLICIT_RELEASE.findall(value) if (parsed := english_date(raw))})
        module, (song,) = candidates[0]
        labels = dict((label.casefold(), raw) for label, raw in re.findall(
            r'^\s*(title|name|author|artist|composer)\s*:\s*(.*?)\s*$', value, re.I | re.M))
        detail_title = normalized(labels.get('title', labels.get('name', '')))
        detail_credit = next((labels[key] for key in ('author','artist','composer') if key in labels), '')
        stem = normalized(PurePosixPath(module.path).stem)
        named_for_artist = any(stem in {f'{artist} {title}', f'{title} by {artist}'}
                               for artist in song.artists for title in song.titles)
        corroborated = detail_title in song.titles and has_credit(detail_credit, song)
        if dates and (named_for_artist or corroborated):
            out.append({'path': song.path, 'size': song.size, 'archive': module.path, 'dates': dates})
        return out

    header, rows = result_rows(value)
    if not rows:
        raise UnsupportedResults('Unrecognized Scene.org results format')
    year, slug, party = party_info(file.path)
    start, end = event_dates(header, year)
    party_id = number_id(f'{year}/{slug}')
    by_title = defaultdict(list)
    for row in rows:
        if not row[0] or music_category(row[0]):
            by_title[normalized(row[3])].append(row)
    for module, options in candidates:
        matches = {(song, row) for song in options for title in song.titles for row in by_title.get(title, [])
                   if has_credit(row[4], song)}
        if len(matches) != 1:
            continue
        song, (section, rank, points, _, _) = next(iter(matches))
        category = PurePosixPath(module.path).parent.name.replace('_', ' ').replace('-', ' ')
        # A plain results file sometimes uses ASCII-art category headers. The party folder
        # supplies the category in that case, after a unique title and credit match.
        name = section or category.title()
        out.append({'path': song.path, 'size': song.size, 'archive': module.path, 'result': {
            'id': number_id(f'{year}/{slug}/{normalized(name)}'), 'party_id': party_id,
            'party': party, 'name': name, 'ranking': str(rank), 'position': rank,
            'score': points, 'event_date': start, 'event_end': end,
        }})
    return out


def fingerprint(file, candidates):
    values = [file.size, file.stamp]
    for module, options in candidates:
        values.append([module.path, module.size, module.stamp,
                       [[song.path, song.titles, song.artists] for song in options]])
    return sha256(json.dumps(values, ensure_ascii=False).encode()).hexdigest()


def prepare_index(index, previous=None, seed=None, min_tracks=1):
    index_paths(index, min_tracks)
    if previous is not None:
        index_paths(previous, min_tracks)
    old = (previous if previous is not None else index).get('sceneorg')
    if old is None and seed is None:
        return index
    for state in (old, seed):
        if state is not None and (not isinstance(state, dict) or state.get('version') != 1
                                  or not isinstance(state.get('sources'), dict)):
            raise ValueError('Invalid Scene.org metadata state')
    state = old or seed
    import_seed = seed is not None and not state.get('seeded')
    sources = {**(seed['sources'] if import_seed else {}), **state['sources']}
    sizes = {row[0]: row[1] for row in index['tracks']}
    cleaned = {path: {**source, 'entries': [entry for entry in source['entries']
                                            if sizes.get(entry['path']) == entry['size']]}
               for path, source in sources.items()}
    return {**index, 'sceneorg': {**state, 'sources': cleaned, 'seeded': bool(import_seed or state.get('seeded'))}}


def sync_index(index, files, fetch, limit, interval=1.1, sleeper=time.sleep):
    tasks = source_tasks(index, files)
    old = index.get('sceneorg') or {'version': 1, 'sources': {}}
    sources = {}
    due = []
    for path, (kind, file, candidates) in sorted(tasks.items()):
        stamp = fingerprint(file, candidates)
        previous = old['sources'].get(path)
        if previous is not None:
            current = {(item.path, song.path, song.size) for item, options in candidates for song in options}
            sources[path] = {**previous, 'entries': [entry for entry in previous['entries']
                             if (entry['archive'], entry['path'], entry['size']) in current]}
        if previous is None or previous['fingerprint'] != stamp:
            due.append(path)
    start = bisect_right(due, old.get('cursor', ''))
    order = due[start:] + due[:start]
    cursor = old.get('cursor', '')
    requests = failures = consecutive_failures = 0
    for path in order[:limit]:
        if requests:
            sleeper(interval)
        requests += 1
        cursor = path
        kind, file, candidates = tasks[path]
        stamp = fingerprint(file, candidates)
        try:
            body = fetch(path)
            try:
                value = body.decode('utf-8-sig')
            except UnicodeDecodeError:
                value = body.decode('cp437')
            entries = records_from_task(kind, file, candidates, value)
        except UnsupportedResults:
            consecutive_failures = 0
            sources[path] = {'fingerprint': stamp, 'entries': sources.get(path, {}).get('entries', []),
                             'unparsed': True}
        except (OSError, ValueError):
            failures += 1
            consecutive_failures += 1
            if consecutive_failures >= 3:
                break
        else:
            consecutive_failures = 0
            sources[path] = {'fingerprint': stamp, 'entries': entries}
    return {**index, 'sceneorg': {**old, 'sources': sources, 'cursor': cursor}}, requests, failures, len(due)


def reset_import_state(index):
    # Source evidence is rebuildable. Track metadata and any curated layers
    # belong to their own owners and are carried through unchanged.
    previous = index.get('sceneorg', {})
    return {**index, 'sceneorg': {**previous, 'version': 1, 'sources': {}, 'cursor': '', 'seeded': True}}


def fetch_bytes(url, limit):
    request = Request(url, headers={'User-Agent': 'ShallowMOD metadata sync (github.com/ventti/shallowmod)'})
    with urlopen(request, timeout=15) as response:
        payload = response.read(limit + 1)
    if len(payload) > limit:
        raise ValueError('Scene.org response exceeds the expected size')
    return payload


def read_listing(local):
    payload = Path(local).read_bytes() if local else fetch_bytes(LISTING, 12 * 1024 * 1024)
    if payload.startswith(b'\x1f\x8b'):
        from io import BytesIO
        with gzip.GzipFile(fileobj=BytesIO(payload)) as stream:
            payload = stream.read(80 * 1024 * 1024 + 1)
    if len(payload) > 80 * 1024 * 1024:
        raise ValueError('Scene.org catalogue exceeds the expected size')
    return listing_files(payload.decode('utf-8', errors='replace').splitlines())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    for name in ('seed', 'prepare', 'sync'):
        command = commands.add_parser(name)
        command.add_argument('--index', required=True)
        if name == 'prepare':
            previous = command.add_mutually_exclusive_group()
            previous.add_argument('--previous')
            previous.add_argument('--previous-url')
            command.add_argument('--seed', type=Path)
            command.add_argument('--min-tracks', type=int, default=1)
        else:
            command.add_argument('--listing', help='Local plain or gzip ls-lR snapshot')
            command.add_argument('--mirror', type=Path, help='Local directory containing parties/')
            if name == 'sync':
                scope = command.add_mutually_exclusive_group()
                scope.add_argument('--limit', type=int, help='Maximum text requests (default 25)')
                scope.add_argument('--full', action='store_true',
                                   help='Reimport all matching Scene.org sources, committing only a complete run')
            else:
                command.add_argument('--limit', type=int)
        if name == 'seed':
            command.add_argument('--output', required=True)
    args = parser.parse_args()
    index = read_json(args.index)
    if args.command == 'prepare':
        previous = (fetch_json(args.previous_url) if args.previous_url else
                    read_json(args.previous) if args.previous else None)
        seed = args.seed or (SEED if SEED.exists() else None)
        prepared = prepare_index(index, previous, read_seed(seed) if seed else None, args.min_tracks)
        write_json(args.index, prepared)
        return
    if args.limit is not None and args.limit < 1:
        parser.error('--limit must be positive')
    full = args.command == 'sync' and args.full
    try:
        files = read_listing(args.listing)
    except (URLError, ValueError, OSError, EOFError) as error:
        if args.command != 'sync' or full or args.listing:
            raise
        print(f'Scene.org listing unavailable ({error}). Keeping previous metadata.')
        return
    if args.mirror:
        fetch = lambda path: (args.mirror / path.lstrip('/')).read_bytes()
    else:
        fetch = lambda path: fetch_bytes(ARCHIVE + quote(path), TEXT_LIMIT)
    if full:
        index = reset_import_state(index)
    limit = (args.limit or 25) if args.command == 'sync' and not full else args.limit
    result, requests, failures, due = sync_index(index, files, fetch, limit, interval=0 if args.mirror else 1.1)
    unsupported = sum(source.get('unparsed', False) for source in result['sceneorg']['sources'].values())
    print(f'Scene.org checked {requests} of {due} pending sources. '
          f'{failures} will be retried. {unsupported} results files use unsupported formats.')
    if (full or args.command == 'seed') and (failures or requests < due):
        target = 'catalogue' if full else 'seed'
        parser.exit(1, f'Scene.org import incomplete. No {target} written.\n')
    if args.command == 'seed':
        write_seed(args.output, result['sceneorg'])
    else:
        write_json(args.index, result)


if __name__ == '__main__':
    main()
