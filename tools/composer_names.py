#!/usr/bin/env python3
"""Handle optional public composer names separately from the cached catalogue."""
import argparse
import datetime as dt
import json
import os
import subprocess
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
from collections import defaultdict
from pathlib import Path

import demozoo as dz

RELEASERS = 'https://demozoo.org/api/v1/releasers/'
MAX_PAGES_PER_RUN = 10


def name_key(value):
    return unicodedata.normalize('NFKC', value).strip().casefold()


def text(value, maximum=511):
    return isinstance(value, str) and bool(value.strip()) and len(value) <= maximum and not any(ord(c) < 32 or ord(c) == 127 for c in value)


def empty():
    return {'version': 1, 'cursor': None, 'verified': None, 'names': {}}


def validate(data):
    if not isinstance(data, dict) or data.get('version') != 1 or not isinstance(data.get('names'), dict):
        raise ValueError('Invalid composer-name snapshot')
    cursor, verified = data.get('cursor'), data.get('verified')
    if cursor is not None: dz.utc_time(cursor)
    if verified is not None: dz.utc_time(verified)
    if (cursor is None) != (verified is None):
        raise ValueError('Invalid composer-name checkpoint')
    names = {}
    for folder, item in data['names'].items():
        if (not text(folder, 255) or '/' in folder or folder in ('.', '..') or not isinstance(item, list)
                or len(item) != 2 or type(item[0]) is not int or item[0] < 1 or not text(item[1])):
            raise ValueError('Invalid composer-name entry')
        names[folder] = [item[0], item[1]]
    if cursor is None and names:
        raise ValueError('Unverified composer names')
    result = {'version': 1, 'cursor': cursor, 'verified': verified, 'names': names}
    if 'window' in data:
        w = data['window']
        if (cursor is None or not isinstance(w, dict) or type(w.get('page')) is not int
                or not 1 <= w['page'] <= 1000000):
            raise ValueError('Invalid composer-name change window')
        since, until = dz.utc_time(w.get('since')), dz.utc_time(w.get('until'))
        if since > dz.utc_time(cursor) or until <= dz.utc_time(cursor):
            raise ValueError('Invalid composer-name change interval')
        result['window'] = {'since': dz.time_text(since), 'until': dz.time_text(until), 'page': w['page']}
    return result


def prepare(data, index, exclusions):
    result = validate(data)
    dz.index_paths(index)
    if (not isinstance(exclusions, dict) or exclusions.get('version') != 1
            or not isinstance(exclusions.get('folders'), list)
            or any(not text(s, 255) or '/' in s or s in ('.', '..') for s in exclusions['folders'])
            or len(set(exclusions['folders'])) != len(exclusions['folders'])):
        raise ValueError('Invalid composer-name exclusions')
    folders = {row[0].split('/')[1] for row in index['tracks'] if len(row) == 3
               and any(name_key(a) == name_key(row[0].split('/')[1]) for a in row[2]['authors'])}
    excluded = set(exclusions['folders'])
    result['names'] = {k: v for k, v in result['names'].items() if k in folders and k not in excluded}
    return result


def from_dump(index, stream, stamp):
    """Require an exact, unique MOD link and an author nick equal to the folder."""
    dz.index_paths(index)
    wanted = {row[0]: row[2] for row in index['tracks'] if len(row) == 3}
    ids = {str(row['id']) for row in wanted.values()}
    required = {'demoscene_releaser', 'demoscene_nick', 'productions_production_author_nicks', 'productions_productionlink'}
    found, people, nicks, authors, links = set(), {}, {}, defaultdict(list), defaultdict(set)
    for line in stream:
        match = dz.COPY.match(line)
        if not match or match.group(1) not in required:
            continue
        table, columns = match.group(1), match.group(2).split(', ')
        if table in found: raise ValueError('Duplicate composer-name COPY table')
        found.add(table)
        pos = {name: columns.index(name) for name in columns}
        for line in stream:
            if line.rstrip('\r\n') == r'\.': break
            v = line.rstrip('\r\n').split('\t')
            if len(v) != len(columns): raise ValueError('Malformed composer-name COPY row')
            if table == 'demoscene_releaser':
                if v[pos['is_group']] == 'f':
                    first, last = dz.copy_text(v[pos['first_name']]) or '', dz.copy_text(v[pos['surname']]) or ''
                    real = (first + ' ' + last).strip()
                    if text(real): people[v[pos['id']]] = real
            elif table == 'demoscene_nick':
                nicks[v[pos['id']]] = (v[pos['releaser_id']], dz.copy_text(v[pos['name']]) or '')
            elif table == 'productions_production_author_nicks':
                if v[pos['production_id']] in ids:
                    authors[v[pos['production_id']]].append(v[pos['nick_id']])
            elif v[pos['link_class']] == 'ModlandFile':
                path = dz.copy_text(v[pos['parameter']]) or ''
                if path.startswith('/pub/modules/') and path[13:] in wanted:
                    links[path[13:]].add(v[pos['production_id']])
        else: raise ValueError('Truncated composer-name COPY table')
    if found != required: raise ValueError('Demozoo dump is missing composer-name COPY tables')
    candidates = defaultdict(set)
    for path, record in wanted.items():
        prod, folder = str(record['id']), path.split('/')[1]
        if links[path] != {prod}: continue
        credited = {name_key(s) for s in record['authors']}
        for nick_id in authors[prod]:
            owner, nick = nicks.get(nick_id, ('', ''))
            if owner and name_key(nick) == name_key(folder) and name_key(nick) in credited:
                candidates[folder].add(owner)
    names = {}
    for folder, owners in candidates.items():
        if len(owners) != 1: continue
        ident = next(iter(owners)); real = people.get(ident)
        if real and ident.isdigit() and int(ident) > 0 and name_key(real) != name_key(folder):
            names[folder] = [int(ident), real]
    # Look back over the export interval before declaring a snapshot current.
    cursor = dz.time_text(stamp - dt.timedelta(days=1))
    return validate({'version': 1, 'cursor': cursor, 'verified': cursor, 'names': names})


def changed_page(data, page):
    if (not isinstance(data, dict) or type(data.get('count')) is not int or data['count'] < 0
            or not isinstance(data.get('results'), list) or len(data['results']) > 100
            or data['count'] < len(data['results']) or 'next' not in data
            or (data['next'] is not None and (not isinstance(data['next'], str) or not data['next']))
            or (not data['results'] and (data['count'] or data['next']))
            or (data['next'] is not None and (len(data['results']) != 100 or page * 100 >= data['count']))
            or (data['next'] is None and (page-1)*100 + len(data['results']) < data['count'])):
        raise ValueError('Invalid composer-name change page')
    ids = set()
    for item in data['results']:
        if not isinstance(item, dict) or type(item.get('id')) is not int or item['id'] < 1:
            raise ValueError('Invalid changed composer')
        ids.add(item['id'])
    return ids, data['next'] is not None


def sync(index, data, key, now=None, limit=dz.API_DAILY_LIMIT, interval=1.1, fetcher=dz.fetch_json, sleeper=time.sleep):
    paths = dz.index_paths(index)
    raw = index.get('demozoo')
    if not isinstance(raw, dict) or 'reconciled' not in raw: raise ValueError('Prepare metadata first')
    state = dz.state_data(raw, set(paths), raw['reconciled'])
    data = validate(data)
    if type(limit) is not int or not 0 <= limit <= dz.API_DAILY_LIMIT or interval < 1: raise ValueError('Invalid request limit')
    if not key or data['cursor'] is None:
        return index, data, 0, False
    if '\n' in key or '\r' in key: raise ValueError('Invalid key')
    now = dz.utc_time(dz.time_text(now or dt.datetime.now(dt.timezone.utc)))
    today = now.date().isoformat()
    budget = state.get('budget', {})
    if budget.get('day', today) > today: raise ValueError('Future request budget')
    used = budget.get('used', 0) if budget.get('day') == today else 0
    state['budget'] = {'day': today, 'used': used}
    if 'window' not in data:
        until = now - dz.CHANGE_DELAY
        cursor = dz.utc_time(data['cursor'])
        if until > cursor:
            data['window'] = {'since': dz.time_text(cursor - dz.CHANGE_OVERLAP), 'until': dz.time_text(until), 'page': 1}
    elif dz.utc_time(data['window']['until']) > now:
        raise ValueError('Future change window')
    attempts, failed = 0, False
    while 'window' in data and attempts < min(MAX_PAGES_PER_RUN, max(0, limit-used)):
        w = data['window']
        url = RELEASERS + '?' + urllib.parse.urlencode({'updated_since': w['since'],
                'updated_before': w['until'], 'ordering': 'id', 'fields': 'id', 'page': w['page']})
        sleeper(interval); attempts += 1; state['budget']['used'] += 1
        try:
            changed, more = changed_page(fetcher(url, key), w['page'])
        except (ValueError, OSError, subprocess.SubprocessError, json.JSONDecodeError) as error:
            if isinstance(error, urllib.error.HTTPError) and error.code == 404 and w['page'] > 1: w['page'] = 1
            failed = True; break
        # The API does not expose names: suppress changed entries until a fresh export.
        data['names'] = {folder: item for folder, item in data['names'].items() if item[0] not in changed}
        if more: w['page'] += 1
        else:
            data['cursor'] = data['verified'] = w['until']
            del data['window']
    index['demozoo'] = state
    return index, data, attempts, failed


def main():
    p = argparse.ArgumentParser(description=__doc__); sub = p.add_subparsers(dest='command', required=True)
    prep = sub.add_parser('prepare'); prep.add_argument('--index', required=True); prep.add_argument('--previous-url'); prep.add_argument('--previous'); prep.add_argument('--output', required=True); prep.add_argument('--exclusions', required=True)
    update = sub.add_parser('sync'); update.add_argument('--index', required=True); update.add_argument('--names', required=True)
    args = p.parse_args(); index = dz.read_json(args.index)
    if args.command == 'prepare':
        if args.previous and args.previous_url: p.error('Choose either --previous or --previous-url')
        try: old = dz.fetch_json(args.previous_url) if args.previous_url else dz.read_json(args.previous) if args.previous else empty()
        except urllib.error.HTTPError as error:
            if error.code != 404: raise
            old = empty()
        result = prepare(old, index, dz.read_json(args.exclusions)); dz.write_json(args.output, result)
        print(f'Prepared {len(result["names"]):,} public composer names')
    else:
        result, names, count, failed = sync(index, dz.read_json(args.names), os.environ.get('DEMOZOO_API_KEY', '').strip())
        dz.write_json(args.index, result); dz.write_json(args.names, names)
        print(f'Checked composer changes with {count} requests; {len(names["names"]):,} names remain')
        if failed: print('Composer-name changes incomplete; existing verification time is unchanged', file=sys.stderr)


if __name__ == '__main__': main()
