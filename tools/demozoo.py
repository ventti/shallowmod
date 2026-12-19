#!/usr/bin/env python3
"""Seed and incrementally enrich the Modland index with Demozoo metadata.

The seed is built from Demozoo's public PostgreSQL COPY export. Scheduled
updates query changed music and verify matching Modland paths. No music is downloaded.
"""
import argparse
import calendar
import datetime as dt
import gzip
import email.utils
import json
import re
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import unicodedata
import zlib
from collections import defaultdict
from pathlib import Path

SOURCE = 'https://modland.com/allmods.zip'
DUMP_SOURCE = 'https://data.demozoo.org/demozoo-export.sql.gz'
API = 'https://demozoo.org/api/v1/productions/'
USER_AGENT = 'ShallowMOD/1.0 (https://github.com/ventti/shallowmod)'
MAX_JSON_BYTES = 32 * 1024 * 1024
MAX_DUMP_BYTES = 512 * 1024 * 1024
API_DAILY_LIMIT = 40
CHANGE_OVERLAP = dt.timedelta(hours=1)
CHANGE_DELAY = dt.timedelta(minutes=5)
COPY = re.compile(r'^COPY public\.(\w+) \((.*?)\) FROM stdin;')
ESCAPE = re.compile(r'\\([\\bfnrtv]|[0-7]{1,3}|x[0-9a-fA-F]{1,2})')
ESCAPES = {'\\': '\\', 'b': '\b', 'f': '\f', 'n': '\n', 'r': '\r', 't': '\t', 'v': '\v'}


def archive_path(path):
    return (isinstance(path, str) and path.startswith('Protracker/')
            and path.lower().endswith('.mod') and len(path.split('/')) >= 3
            and all(p not in ('', '.', '..') for p in path.split('/')))


def date_string(value, precision=None):
    if value is None or value == r'\N' or not isinstance(value, str):
        return None
    try:
        if precision is not None:
            parsed = dt.date.fromisoformat(value)
            return {'y': parsed.isoformat()[:4], 'm': parsed.isoformat()[:7],
                    'd': parsed.isoformat()}.get(precision)
        if re.fullmatch(r'\d{4}', value):
            dt.date(int(value), 1, 1)
        elif re.fullmatch(r'\d{4}-\d{2}', value):
            dt.date.fromisoformat(value + '-01')
        elif re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
            dt.date.fromisoformat(value)
        else:
            return None
        return value
    except ValueError:
        return None


def record(value):
    """Accept only the small, public set of fields ShallowMOD uses."""
    if not isinstance(value, dict) or type(value.get('id')) is not int or value['id'] < 1:
        raise ValueError('Invalid Demozoo record')
    title, authors, date = value.get('title'), value.get('authors'), value.get('date')
    if not isinstance(title, str) or len(title) > 255 or not isinstance(authors, list):
        raise ValueError('Invalid Demozoo title or artists')
    if len(authors) > 100 or any(not isinstance(a, str) or len(a) > 255 for a in authors):
        raise ValueError('Invalid Demozoo artists')
    if date is not None and date_string(date) != date:
        raise ValueError('Invalid Demozoo release date')
    result = {'id': value['id'], 'title': title, 'authors': authors, 'date': date}
    # Missing means an older snapshot that did not yet capture affiliations;
    # an empty list means the production explicitly has none.
    if 'groups' in value:
        groups = value['groups']
        if (not isinstance(groups, list) or len(groups) > 100
                or any(not isinstance(g, str) or len(g) > 255 for g in groups)):
            raise ValueError('Invalid Demozoo affiliations')
        result['groups'] = groups
    if 'tags' in value:
        tags = value['tags']
        if (not isinstance(tags, list) or len(tags) > 100
                or any(not isinstance(t, str) or len(t) > 255 for t in tags)):
            raise ValueError('Invalid Demozoo tags')
        result['tags'] = tags
    if 'competitions' in value:
        competitions = value['competitions']
        if not isinstance(competitions, list) or len(competitions) > 100:
            raise ValueError('Invalid competition placings')
        cleaned = []
        for c in competitions:
            if (not isinstance(c, dict) or type(c.get('id')) is not int or c['id'] < 1
                    or type(c.get('party_id')) is not int or c['party_id'] < 1
                    or not isinstance(c.get('party'), str) or len(c['party']) > 255
                    or not isinstance(c.get('name'), str) or len(c['name']) > 255
                    or type(c.get('position')) is not int
                    or not isinstance(c.get('ranking'), str) or len(c['ranking']) > 32
                    or not isinstance(c.get('score'), str) or len(c['score']) > 32):
                raise ValueError('Invalid competition placing')
            entry = {k: c[k] for k in ('id', 'party_id', 'party', 'name', 'position', 'ranking', 'score')}
            if 'event_date' in c:
                event_date = c['event_date']
                if event_date is not None and date_string(event_date) != event_date:
                    raise ValueError('Invalid competition event date')
                entry['event_date'] = event_date
            cleaned.append(entry)
        result['competitions'] = cleaned
    if 'match' in value:
        match = value['match']
        if (not isinstance(match, dict) or match.get('kind') != 'sceneorg'
                or not valid_scene_path(match.get('path')) or type(match.get('size')) is not int or match['size'] <= 1084):
            raise ValueError('Invalid cross-archive match')
        result['match'] = {'kind': 'sceneorg', 'path': match['path'], 'size': match['size']}
    return result


def valid_scene_path(path):
    return (isinstance(path, str) and 1 < len(path) <= 1023 and path.startswith('/')
            and path.lower().endswith('.mod') and all(part not in ('', '.', '..') for part in path[1:].split('/'))
            and all(ord(c) >= 32 and ord(c) != 127 for c in path))


def match_name(value):
    return ' '.join(re.findall(r'[^\W_]+', unicodedata.normalize('NFKC', value).casefold(), re.UNICODE))


def matches_credit(path, value):
    folder = path.split('/')[1]
    filename = re.sub(r'\.mod$', '', path.rsplit('/', 1)[-1], flags=re.I)
    title = match_name(filename)
    return (len(title) >= 4 and title == match_name(value['title'])
            and any(unicodedata.normalize('NFKC', a).casefold() == unicodedata.normalize('NFKC', folder).casefold()
                    for a in value['authors']))


def index_paths(data, min_tracks=1):
    if (not isinstance(data, dict) or data.get('source') != SOURCE
            or not isinstance(data.get('tracks'), list) or len(data['tracks']) < min_tracks):
        raise ValueError('Invalid or incomplete Modland index')
    paths = []
    for row in data['tracks']:
        if (not isinstance(row, list) or len(row) not in (2, 3) or not archive_path(row[0])
                or type(row[1]) is not int or row[1] < 0):
            raise ValueError('Invalid Modland index entry')
        if len(row) == 3:
            record(row[2])
        paths.append(row[0])
    if len(set(paths)) != len(paths):
        raise ValueError('Duplicate Modland paths')
    return paths


def copy_text(value):
    if value == r'\N':
        return None
    def replace(match):
        char = match.group(1)
        if char in ESCAPES:
            return ESCAPES[char]
        return chr(int(char[1:], 16) if char.startswith('x') else int(char, 8))
    return ESCAPE.sub(replace, value)


def seed_from_dump(index, stream, exported):
    """Extract direct links and unambiguous title/size/artist matches with tags."""
    paths = index_paths(index)
    wanted = set(paths)
    candidates_by_title = defaultdict(list)
    for path, size, *_ in index['tracks']:
        title = match_name(re.sub(r'\.mod$', '', path.rsplit('/', 1)[-1], flags=re.I))
        if len(title) >= 4 and size > 1084: candidates_by_title[(size, title)].append(path)
    nicks, music, tag_names, scene_files, competitions, parties = {}, {}, {}, {}, {}, {}
    authors, groups, links, tagged, scene_links, placings = defaultdict(list), defaultdict(list), defaultdict(set), defaultdict(list), defaultdict(set), defaultdict(list)
    required = {'demoscene_nick', 'productions_production', 'productions_production_author_nicks',
                'productions_production_author_affiliation_nicks', 'productions_productionlink',
                'django_content_type', 'taggit_tag', 'taggit_taggeditem', 'sceneorg_file',
                'parties_party', 'parties_competition', 'parties_competitionplacing'}
    found, production_type = set(), None
    for line in stream:
        match = COPY.match(line)
        if not match or match.group(1) not in required:
            continue
        table, columns = match.group(1), match.group(2).split(', ')
        if table in {'productions_production_author_nicks', 'productions_production_author_affiliation_nicks',
                     'productions_productionlink', 'taggit_taggeditem'} and 'productions_production' not in found:
            raise ValueError('Demozoo COPY tables are out of order')
        if table == 'sceneorg_file' and 'productions_productionlink' not in found:
            raise ValueError('Demozoo file table is out of order')
        if table == 'taggit_taggeditem' and ('django_content_type' not in found or 'taggit_tag' not in found):
            raise ValueError('Demozoo tag tables are out of order')
        if table in found:
            raise ValueError('Duplicate Demozoo COPY table')
        found.add(table)
        pos = {name.strip('\"'): i for i, name in enumerate(columns)}
        for line in stream:
            if line.rstrip('\r\n') == r'\.':
                break
            values = line.rstrip('\r\n').split('\t')
            if len(values) != len(columns):
                raise ValueError('Malformed Demozoo COPY row')
            if table == 'django_content_type':
                if values[pos['app_label']] == 'productions' and values[pos['model']] == 'production':
                    if production_type is not None: raise ValueError('Duplicate production content type')
                    production_type = values[pos['id']]
            elif table == 'parties_party':
                parties[values[pos['id']]] = (copy_text(values[pos['name']]) or '',
                    date_string(values[pos['start_date_date']], values[pos['start_date_precision']]))
            elif table == 'parties_competition':
                competitions[values[pos['id']]] = (values[pos['party_id']], copy_text(values[pos['name']]) or '')
            elif table == 'parties_competitionplacing':
                pos_value = values[pos['position']]
                if not re.fullmatch(r'-?\d+', pos_value): raise ValueError('Invalid competition position')
                placings[values[pos['production_id']]].append((values[pos['competition_id']], int(pos_value),
                    copy_text(values[pos['ranking']]) or '', copy_text(values[pos['score']]) or ''))
            elif table == 'demoscene_nick':
                nicks[values[pos['id']]] = copy_text(values[pos['name']]) or ''
            elif table == 'productions_production':
                if values[pos['supertype']] == 'music':
                    ident = values[pos['id']]
                    music[ident] = (copy_text(values[pos['title']]) or '',
                                    date_string(values[pos['release_date_date']], values[pos['release_date_precision']]))
            elif table in ('productions_production_author_nicks', 'productions_production_author_affiliation_nicks'):
                ident = values[pos['production_id']]
                if ident in music:
                    (authors if table.endswith('_author_nicks') else groups)[ident].append(values[pos['nick_id']])
            elif table == 'productions_productionlink':
                ident = values[pos['production_id']]
                if ident not in music: continue
                parameter = copy_text(values[pos['parameter']]) or ''
                kind = values[pos['link_class']]
                if kind == 'ModlandFile' and parameter.startswith('/pub/modules/') and parameter[13:] in wanted:
                    links[parameter[13:]].add(ident)
                elif kind == 'SceneOrgFile' and valid_scene_path(parameter):
                    scene_links[parameter].add(ident)
            elif table == 'sceneorg_file':
                path = copy_text(values[pos['path']]) or ''
                size = values[pos['size']]
                if path in scene_links and values[pos['is_deleted']] == 'f' and size.isdecimal():
                    scene_files[path] = int(size)
            elif table == 'taggit_tag':
                tag_names[values[pos['id']]] = copy_text(values[pos['name']]) or ''
            elif table == 'taggit_taggeditem':
                ident = values[pos['object_id']]
                if values[pos['content_type_id']] == production_type and ident in music:
                    tagged[ident].append(values[pos['tag_id']])
        else:
            raise ValueError('Truncated Demozoo COPY table')
    if found != required or production_type is None:
        raise ValueError('Demozoo dump is missing required COPY tables')
    # Require unique source and destination candidates; a direct Modland link
    # and a disagreeing inferred link make the path ambiguous too.
    direct = {path: set(ids) for path, ids in links.items()}
    inferred, targets = defaultdict(set), defaultdict(set)
    for scene_path, ids in scene_links.items():
        if len(ids) != 1 or scene_path not in scene_files: continue
        ident = next(iter(ids))
        title, _ = music[ident]
        credit = {'title': title, 'authors': [nicks[n] for n in authors[ident] if nicks.get(n)]}
        for path in candidates_by_title.get((scene_files[scene_path], match_name(title)), []):
            if matches_credit(path, credit):
                inferred[path].add((ident, scene_path))
                targets[ident].add(path)
    matches = {}
    for path, options in inferred.items():
        if len(options) != 1: continue
        ident, scene_path = next(iter(options))
        if len(targets[ident]) != 1: continue
        matches[path] = {'kind': 'sceneorg', 'path': scene_path, 'size': scene_files[scene_path]}
        links[path].add(ident)
    records = {}
    for path, ids in links.items():
        if len(ids) != 1:
            continue
        ident = next(iter(ids))
        title, date = music[ident]
        names = list(dict.fromkeys(nicks[n] for n in authors[ident] if nicks.get(n)))
        affiliations = list(dict.fromkeys(nicks[n] for n in groups[ident] if nicks.get(n)))
        tags = list(dict.fromkeys(tag_names[t] for t in tagged[ident] if tag_names.get(t)))
        results = []
        for comp_id, position, ranking, score in placings[ident]:
            if comp_id not in competitions: raise ValueError('Missing competition')
            party_id, comp_name = competitions[comp_id]
            if party_id not in parties: raise ValueError('Missing competition party')
            party_name, event_date = parties[party_id]
            results.append({'id': int(comp_id), 'party_id': int(party_id), 'party': party_name,
                            'name': comp_name, 'position': position, 'ranking': ranking, 'score': score,
                            'event_date': event_date})
        value = {'id': int(ident), 'title': title, 'authors': names,
                 'date': date, 'groups': affiliations, 'tags': tags, 'competitions': results}
        if path in matches and ident not in direct.get(path, set()):
            value['match'] = matches[path]
        records[path] = record(value)
    return {'version': 1, 'credit_schema': 1, 'tag_schema': 1, 'competition_schema': 1, 'event_date_schema': 1, 'source': DUMP_SOURCE, 'exported': exported,
            'known': paths, 'records': records}


def seed_data(seed):
    if (not isinstance(seed, dict) or seed.get('version') != 1 or seed.get('source') != DUMP_SOURCE
            or not isinstance(seed.get('known'), list) or not isinstance(seed.get('records'), dict)):
        raise ValueError('Invalid Demozoo seed')
    known = seed['known']
    if any(not archive_path(path) for path in known) or len(set(known)) != len(known):
        raise ValueError('Invalid Demozoo seed paths')
    known_set = set(known)
    records = seed['records']
    if any(path not in known_set for path in records):
        raise ValueError('Demozoo seed record is not in its baseline')
    if 'credit_schema' in seed:
        if seed['credit_schema'] != 1 or any(not isinstance(value, dict) or 'groups' not in value for value in records.values()):
            raise ValueError('Invalid Demozoo seed credit schema')
    if 'tag_schema' in seed:
        if seed['tag_schema'] != 1 or any(not isinstance(value, dict) or 'tags' not in value for value in records.values()):
            raise ValueError('Invalid Demozoo seed tag schema')
    if 'competition_schema' in seed:
        if seed['competition_schema'] != 1 or any(not isinstance(value, dict) or 'competitions' not in value for value in records.values()):
            raise ValueError('Invalid Demozoo seed competition schema')
    if 'event_date_schema' in seed:
        if (seed['event_date_schema'] != 1 or any(not isinstance(value, dict)
                or not isinstance(value.get('competitions'), list)
                or any(not isinstance(c, dict) or 'event_date' not in c for c in value['competitions'])
                for value in records.values())):
            raise ValueError('Invalid Demozoo seed event-date schema')
    return known_set, {path: record(value) for path, value in records.items()}


def utc_time(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", value):
        raise ValueError('Invalid Demozoo timestamp')
    try:
        return dt.datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=dt.timezone.utc)
    except ValueError as error:
        raise ValueError('Invalid Demozoo timestamp') from error


def time_text(value):
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError('Expected a timezone-aware timestamp')
    return value.astimezone(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def day_value(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise ValueError('Invalid Demozoo date')
    try:
        return dt.date.fromisoformat(value)
    except ValueError as error:
        raise ValueError('Invalid Demozoo date') from error


def state_data(state, valid_paths, seed_date):
    """Validate and migrate the public, non-secret metadata state."""
    if (not isinstance(state, dict) or state.get('version') != 1
            or not isinstance(state.get('pending'), list)
            or any(not archive_path(p) for p in state['pending'])
            or len(set(state['pending'])) != len(state['pending'])
            or not set(state['pending']).issubset(valid_paths)):
        raise ValueError('Invalid published Demozoo state')
    seed_date = day_value(seed_date).isoformat()
    cursor = state.get('cursor', seed_date + 'T00:00:00Z')
    utc_time(cursor)
    reconciled = state.get('reconciled', seed_date)
    day_value(reconciled)
    result = {'version': 1, 'pending': list(state['pending']),
              'cursor': cursor, 'reconciled': reconciled}
    if 'excluded' in state:
        excluded = state['excluded']
        if (not isinstance(excluded, list) or any(not archive_path(p) for p in excluded)
                or len(set(excluded)) != len(excluded) or not set(excluded).issubset(valid_paths)
                or set(excluded).intersection(state['pending'])):
            raise ValueError('Invalid Demozoo exclusions')
        result['excluded'] = list(excluded)
    if 'candidate_seed' in state:
        result['candidate_seed'] = day_value(state['candidate_seed']).isoformat()
    if 'candidates' in state:
        candidates = state['candidates']
        if not isinstance(candidates, dict) or not set(candidates).issubset(state['pending']):
            raise ValueError('Invalid cross-archive candidates')
        result['candidates'] = {}
        for path, candidate in candidates.items():
            if not isinstance(candidate, dict): raise ValueError('Invalid cross-archive candidate')
            checked = record({'id': candidate.get('id'), 'title': '', 'authors': [], 'date': None, 'match': candidate.get('match')})
            result['candidates'][path] = {'id': checked['id'], 'match': checked['match']}
    if 'window' in state:
        window = state['window']
        if not isinstance(window, dict):
            raise ValueError('Invalid Demozoo change window')
        since, until = utc_time(window.get('since')), utc_time(window.get('until'))
        if (since > utc_time(cursor) or until <= utc_time(cursor)
                or window.get('phase') not in ('updated', 'added')
                or type(window.get('page')) is not int or not 1 <= window['page'] <= 1000000):
            raise ValueError('Invalid Demozoo change window')
        result['window'] = {'since': time_text(since), 'until': time_text(until),
                            'phase': window['phase'], 'page': window['page']}
    if 'retry_after' in state:
        day_value(state['retry_after'])
        result['retry_after'] = state['retry_after']
    if 'budget' in state:
        budget = state['budget']
        if (not isinstance(budget, dict) or type(budget.get('used')) is not int
                or not 0 <= budget['used'] <= API_DAILY_LIMIT):
            raise ValueError('Invalid Demozoo request budget')
        day_value(budget.get('day'))
        result['budget'] = {'day': budget['day'], 'used': budget['used']}
    return result


def prepare_index(index, seed, previous=None, min_tracks=1):
    """Carry forward published state; queue paths not previously indexed."""
    current = index_paths(index, min_tracks)
    baseline, seeded = seed_data(seed)
    seed_date = day_value(seed.get('exported')).isoformat()
    state = state_data({'version': 1, 'pending': []}, baseline, seed_date)
    metadata, known = seeded, baseline
    backfill = set()
    changed_inferred_size = set()
    if previous is not None:
        old_paths = index_paths(previous, min_tracks)
        if previous.get('demozoo') is not None:
            state = state_data(previous['demozoo'], set(old_paths), seed_date)
            known = set(old_paths)
            metadata = {row[0]: record(row[2]) for row in previous['tracks'] if len(row) == 3}
            old_sizes = {row[0]: row[1] for row in previous['tracks']}
            changed_inferred_size = {row[0] for row in index['tracks'] if row[0] in metadata
                                     and 'match' in metadata[row[0]] and old_sizes.get(row[0]) != row[1]}
            for path in changed_inferred_size:
                metadata.pop(path, None)
            if seed.get('credit_schema') == 1:
                legacy = False
                for path, value in list(metadata.items()):
                    if 'groups' in value:
                        continue
                    legacy = True
                    candidate = seeded.get(path)
                    if candidate and all(candidate[k] == value[k] for k in ('id', 'title', 'authors', 'date')):
                        metadata[path] = {**value, 'groups': candidate['groups']}
                    else:
                        # Do not apply older affiliations to a changed byline.
                        backfill.add(path)
                if legacy:
                    # Older published indexes may have consumed changes without
                    # recording groups. Replay from the snapshot to catch them.
                    snapshot = utc_time(seed_date + 'T00:00:00Z')
                    state['cursor'] = time_text(min(utc_time(state['cursor']), snapshot))
                    state.pop('window', None)
            for field, schema in (('tags', 'tag_schema'), ('competitions', 'competition_schema')):
                if seed.get(schema) != 1: continue
                for path, value in list(metadata.items()):
                    if field in value: continue
                    candidate = seeded.get(path)
                    if candidate and all(candidate.get(k) == value.get(k) for k in ('id', 'title', 'authors', 'date', 'groups', 'match')):
                        metadata[path] = {**value, field: candidate[field]}
                    else:
                        backfill.add(path)
            if seed.get('event_date_schema') == 1:
                for path, value in list(metadata.items()):
                    competitions = value.get('competitions', [])
                    if not any('event_date' not in c for c in competitions): continue
                    candidate = seeded.get(path)
                    source = {(c['id'], c['party_id']): c for c in candidate.get('competitions', [])} if candidate and candidate['id'] == value['id'] else {}
                    updated, missing = [], False
                    for c in competitions:
                        if 'event_date' in c:
                            updated.append(c)
                        elif (c['id'], c['party_id']) in source:
                            updated.append({**c, 'event_date': source[(c['id'], c['party_id'])]['event_date']})
                        else:
                            updated.append(c)
                            missing = True
                    metadata[path] = {**value, 'competitions': updated}
                    if missing: backfill.add(path)
    current_set = set(current)
    excluded = set(state.get('excluded', []))
    current_sizes = {row[0]: row[1] for row in index['tracks']}
    if seed.get('tag_schema') == 1 and state.get('candidate_seed') != seed_date:
        for path, value in seeded.items():
            if (path in current_set and path not in excluded and path not in metadata and value.get('match')
                    and current_sizes[path] == value['match']['size']):
                backfill.add(path)
        state['candidate_seed'] = seed_date
    pending = [path for path in state['pending'] if path in current_set]
    queued = set(pending)
    excluded = set(state.get('excluded', []))
    for path in current:
        if (path not in known or path in backfill or path in changed_inferred_size) and path not in queued and path not in excluded:
            pending.append(path)
            queued.add(path)
    state['pending'] = pending
    if 'excluded' in state:
        state['excluded'] = [path for path in state['excluded'] if path in current_set]
    candidates = {path: value for path, value in state.get('candidates', {}).items() if path in queued}
    for path in pending:
        candidate = seeded.get(path)
        if (path not in metadata and candidate and candidate.get('match')
                and current_sizes[path] == candidate['match']['size']):
            candidates[path] = {'id': candidate['id'], 'match': candidate['match']}
    if candidates: state['candidates'] = candidates
    else: state.pop('candidates', None)
    tracks = []
    for row in index['tracks']:
        path, size = row[:2]
        # An existing record remains visible while its recheck is pending.
        value = metadata.get(path) if path in known else None
        tracks.append([path, size, value] if value is not None else [path, size])
    return {'source': SOURCE, 'tracks': tracks, 'demozoo': state}


def api_record(data):
    if (not isinstance(data, dict) or type(data.get('count')) is not int or data['count'] < 0
            or not isinstance(data.get('results'), list)):
        raise ValueError('Invalid Demozoo response')
    if data['count'] != 1:
        if (data['count'] == 0) != (not data['results']):
            raise ValueError('Invalid Demozoo result count')
        return None
    if len(data['results']) != 1 or not isinstance(data['results'][0], dict):
        raise ValueError('Invalid Demozoo result')
    item = data['results'][0]
    nicks, affiliations = item.get('author_nicks'), item.get('author_affiliation_nicks')
    tags, raw_competitions = item.get('tags'), item.get('competition_placings')
    if not isinstance(tags, list) or any(not isinstance(t, str) for t in tags):
        raise ValueError('Invalid Demozoo tags')
    if not isinstance(raw_competitions, list): raise ValueError('Invalid competition placings')
    competitions = []
    for placing in raw_competitions:
        if not isinstance(placing, dict) or not isinstance(placing.get('competition'), dict):
            raise ValueError('Invalid competition placing')
        comp = placing['competition']; party = comp.get('party')
        if not isinstance(party, dict) or 'start_date' not in party: raise ValueError('Invalid competition party')
        competitions.append({'id': comp.get('id'), 'party_id': party.get('id'), 'party': party.get('name'),
                             'name': comp.get('name'), 'position': placing.get('position'),
                             'ranking': placing.get('ranking'), 'score': placing.get('score'),
                             'event_date': party.get('start_date')})
    for values in (nicks, affiliations):
        if not isinstance(values, list) or any(not isinstance(n, dict) or not isinstance(n.get('name'), str) for n in values):
            raise ValueError('Invalid Demozoo byline')
    date = item.get('release_date')
    if date is not None and date_string(date) != date:
        raise ValueError('Invalid Demozoo date')
    return record({'id': item.get('id'), 'title': item.get('title'),
                   'authors': list(dict.fromkeys(n['name'] for n in nicks if n['name'])),
                   'groups': list(dict.fromkeys(n['name'] for n in affiliations if n['name'])), 'date': date,
                   'tags': list(dict.fromkeys(t for t in tags if t)), 'competitions': competitions})


def query_url(path, match=None):
    if not archive_path(path):
        raise ValueError('Invalid Modland path')
    # Demozoo compares the decoded link text to its stored path. Encoding the
    # path here as well as encoding the query makes paths with spaces miss.
    if match is not None and (not isinstance(match, dict) or match.get('kind') != 'sceneorg' or not valid_scene_path(match.get('path'))):
        raise ValueError('Invalid cross-archive match')
    url = 'https://files.scene.org/view' + urllib.parse.quote(match['path'], safe='/') if match else 'https://modland.com/pub/modules/' + path
    params = {'supertype': 'music', 'link_url': url, 'fields': 'id,title,author_nicks,author_affiliation_nicks,release_date,tags,competition_placings'}
    return API + '?' + urllib.parse.urlencode(params)


def lookup_row(row, fetcher, key, candidate=None):
    """Revalidate the recorded evidence without downloading music."""
    path, size = row[:2]
    old = row[2] if len(row) == 3 else candidate
    match = old.get('match') if old else None
    if match and match['size'] != size:
        match = None
    value = api_record(fetcher(query_url(path, match), key))
    if value is not None and match:
        if value['id'] != old['id'] or not matches_credit(path, value):
            return None
        value['match'] = match
    return value


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Never forward a credential to a redirect target.
        return None


def fetch_json(url, key=None):
    headers = {'User-Agent': USER_AGENT, 'Accept': 'application/json'}
    if key is not None:
        if not key or '\n' in key or '\r' in key:
            raise ValueError('Invalid Demozoo key')
        headers['Authorization'] = 'Api-Key ' + key
    req = urllib.request.Request(url, headers=headers)
    try:
        if key is None:
            response = urllib.request.urlopen(req, timeout=40)
        else:
            response = urllib.request.build_opener(NoRedirect()).open(req, timeout=40)
        with response:
            body = response.read(MAX_JSON_BYTES + 1)
    except urllib.error.URLError as error:
        if not isinstance(error.reason, ssl.SSLCertVerificationError):
            raise
        # Some python.org macOS installs lack a CA bundle. Pass headers on stdin,
        # not in the process arguments; system curl still verifies TLS.
        config = ''.join('header = "' + (name + ': ' + value).replace('\\', '\\\\').replace('"', '\\"') + '"\n'
                         for name, value in headers.items())
        args = ['curl', '-fsSL', '--max-time', '40', '--max-filesize', str(MAX_JSON_BYTES)]
        if key is not None:
            args.extend(['--max-redirs', '0'])
        result = subprocess.run([*args, '--config', '-', url], input=config.encode(),
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True)
        body = result.stdout
    if len(body) > MAX_JSON_BYTES:
        raise ValueError('JSON response is too large')
    return json.loads(body)


def update_index(index, key, limit=40, interval=1.1, fetcher=fetch_json, sleeper=time.sleep):
    index_paths(index)
    state = index.get('demozoo')
    if (not isinstance(state, dict) or state.get('version') != 1 or not isinstance(state.get('pending'), list)
            or len(set(state['pending'])) != len(state['pending'])):
        raise ValueError('Invalid Demozoo update state')
    rows = {row[0]: row for row in index['tracks']}
    if any(not archive_path(path) or path not in rows for path in state['pending']):
        raise ValueError('Invalid pending Modland paths')
    if limit < 0 or interval < 1:
        raise ValueError('Invalid request budget or interval')
    if not key:
        return index, 0, False
    if '\n' in key or '\r' in key:
        raise ValueError('Invalid Demozoo key')
    pending = list(state['pending'])
    completed = 0
    failed = False
    for path in pending[:limit]:
        if completed:
            sleeper(interval)
        try:
            value = lookup_row(rows[path], fetcher, key, state.get('candidates', {}).get(path))
        except (ValueError, OSError, subprocess.SubprocessError, json.JSONDecodeError):
            failed = True
            break
        row = rows[path]
        del row[2:]
        if value is not None:
            row.append(value)
        state.get('candidates', {}).pop(path, None)
        completed += 1
    if not state.get('candidates'): state.pop('candidates', None)
    state['pending'] = pending[completed:]
    return index, completed, failed




def apply_exclusions(index, config):
    """Omit selected metadata promptly; queue a path if it is re-enabled."""
    paths = index_paths(index)
    raw_state = index.get('demozoo')
    if not isinstance(raw_state, dict) or 'cursor' not in raw_state or 'reconciled' not in raw_state:
        raise ValueError('Prepare the Demozoo state before applying exclusions')
    state = state_data(raw_state, set(paths), raw_state['reconciled'])
    if (not isinstance(config, dict) or config.get('version') != 1
            or not isinstance(config.get('paths'), list)
            or any(not archive_path(p) for p in config['paths'])
            or len(set(config['paths'])) != len(config['paths'])):
        raise ValueError('Invalid Demozoo exclusion list')
    current = set(paths)
    excluded = set(config['paths']).intersection(current)
    reenabled = set(state.get('excluded', [])).difference(excluded)
    pending = [path for path in state['pending'] if path not in excluded]
    queued = set(pending)
    for path in paths:
        if path in reenabled and path not in queued:
            pending.append(path)
            queued.add(path)
    state['pending'] = pending
    if 'candidates' in state:
        state['candidates'] = {path: value for path, value in state['candidates'].items() if path in queued}
        if not state['candidates']: state.pop('candidates')
    state['excluded'] = [path for path in paths if path in excluded]
    tracks = [[row[0], row[1]] if row[0] in excluded else list(row) for row in index['tracks']]
    return {'source': SOURCE, 'tracks': tracks, 'demozoo': state}

def change_url(window):
    """Build a trusted, bounded change-feed URL; never follow the API's next URL."""
    phase = window['phase']
    params = {'supertype': 'music', phase + '_since': window['since'],
              phase + '_before': window['until'], 'ordering': 'id',
              'fields': 'id,download_links,external_links', 'page': window['page']}
    return API + '?' + urllib.parse.urlencode(params)


def changed_paths(data, rows, page=1):
    """Select local MOD paths from music edits, including previously linked paths."""
    if (not isinstance(data, dict) or type(data.get('count')) is not int or data['count'] < 0
            or type(page) is not int or page < 1 or 'next' not in data
            or not isinstance(data.get('results'), list) or len(data['results']) > 100
            or data['count'] < len(data['results'])
            or (data['next'] is not None and (not isinstance(data['next'], str) or not data['next']))
            or (not data['results'] and (data['count'] or data['next']))
            or (data['next'] is not None and (len(data['results']) != 100 or page * 100 >= data['count']))
            or (data['next'] is None and (page - 1) * 100 + len(data['results']) < data['count'])):
        raise ValueError('Invalid Demozoo change page')
    paths = set(rows)
    by_id = defaultdict(list)
    for path, row in rows.items():
        if len(row) == 3:
            by_id[row[2]['id']].append(path)
    result = []
    seen = set()
    def add(path):
        if path in paths and path not in seen:
            result.append(path)
            seen.add(path)
    prefixes = ('https://ftp.modland.com/pub/modules/', 'https://modland.com/pub/modules/',
                'http://ftp.modland.com/pub/modules/', 'http://modland.com/pub/modules/',
                'ftp://ftp.modland.com/pub/modules/', 'ftp://modland.com/pub/modules/')
    for item in data['results']:
        if not isinstance(item, dict) or type(item.get('id')) is not int or item['id'] < 1:
            raise ValueError('Invalid Demozoo change record')
        for path in by_id.get(item['id'], []):
            add(path)
        for kind in ('download_links', 'external_links'):
            links = item.get(kind)
            if not isinstance(links, list):
                raise ValueError('Invalid Demozoo links')
            for link in links:
                if (not isinstance(link, dict) or not isinstance(link.get('link_class'), str)
                        or not isinstance(link.get('url'), str)):
                    raise ValueError('Invalid Demozoo link')
                if link['link_class'] != 'ModlandFile':
                    continue
                for prefix in prefixes:
                    if link['url'].startswith(prefix):
                        raw = link['url'][len(prefix):]
                        # Some stored paths contain literal % sequences; check both
                        # forms against our own index, then verify via exact lookup.
                        add(raw)
                        add(urllib.parse.unquote(raw))
                        break
    return result, data.get('next') is not None


def sync_index(index, key, now=None, limit=API_DAILY_LIMIT, interval=1.1,
               fetcher=fetch_json, sleeper=time.sleep):
    """Consume bounded change pages and verify queued paths under one daily cap."""
    paths = index_paths(index)
    raw_state = index.get('demozoo')
    if not isinstance(raw_state, dict) or 'cursor' not in raw_state or 'reconciled' not in raw_state:
        raise ValueError('Prepare the Demozoo state before syncing')
    state = state_data(raw_state, set(paths), raw_state['reconciled'])
    if type(limit) is not int or not 0 <= limit <= API_DAILY_LIMIT or interval < 1:
        raise ValueError('Invalid request budget or interval')
    now = now or dt.datetime.now(dt.timezone.utc)
    today = time_text(now)[:10]
    now = utc_time(time_text(now))
    if not key:
        index['demozoo'] = state
        return index, 0, False
    if '\n' in key or '\r' in key:
        raise ValueError('Invalid Demozoo key')
    previous_budget = state.get('budget', {})
    if previous_budget.get('day', today) > today:
        raise ValueError('Demozoo budget is dated in the future')
    used = previous_budget.get('used', 0) if previous_budget.get('day') == today else 0
    state['budget'] = {'day': today, 'used': used}
    rows = {row[0]: row for row in index['tracks']}
    excluded = set(state.get('excluded', []))
    searchable = {path: row for path, row in rows.items() if path not in excluded}
    pending = list(state['pending'])
    queued = set(pending)
    attempted = 0
    failed = False
    if 'window' not in state:
        cursor = utc_time(state['cursor'])
        until = now - CHANGE_DELAY
        if until > cursor:
            state['window'] = {'since': time_text(cursor - CHANGE_OVERLAP),
                               'until': time_text(until), 'phase': 'updated', 'page': 1}
    elif utc_time(state['window']['until']) > now:
        raise ValueError('Demozoo change window is dated in the future')

    def request(url):
        nonlocal attempted
        # Waiting before every request also spaces consecutive scheduled reruns.
        sleeper(interval)
        attempted += 1
        state['budget']['used'] += 1
        return fetcher(url, key)

    available = max(0, limit - used)
    # If paths are waiting, reserve half the budget for exact verification.
    while 'window' in state and attempted < available and (not pending or attempted < max(1, available // 2)):
        window = state['window']
        try:
            selected, more = changed_paths(request(change_url(window)), searchable, window['page'])
        except (ValueError, OSError, subprocess.SubprocessError, json.JSONDecodeError) as error:
            if isinstance(error, urllib.error.HTTPError) and error.code == 404 and window['page'] > 1:
                # Offset pages can disappear when records change; retry this
                # bounded phase from the beginning rather than losing edits.
                window['page'] = 1
            failed = True
            break
        for path in selected:
            if path not in queued:
                pending.append(path)
                queued.add(path)
        if more:
            window['page'] += 1
        elif window['phase'] == 'updated':
            window['phase'], window['page'] = 'added', 1
        else:
            state['cursor'] = window['until']
            del state['window']

    while pending and attempted < available and not failed:
        path = pending[0]
        try:
            value = lookup_row(rows[path], lambda url, _key: request(url), key, state.get('candidates', {}).get(path))
        except (ValueError, OSError, subprocess.SubprocessError, json.JSONDecodeError):
            # Do not let one problematic path block the rest forever.
            pending.append(pending.pop(0))
            failed = True
            break
        row = rows[path]
        del row[2:]
        if value is not None:
            row.append(value)
        pending.pop(0)
        queued.remove(path)
        state.get('candidates', {}).pop(path, None)
    if not state.get('candidates'): state.pop('candidates', None)
    state['pending'] = pending
    index['demozoo'] = state
    return index, attempted, failed


def months_after(day, months):
    """Advance calendar months, clamping dates such as January 31."""
    number = day.year * 12 + day.month - 1 + months
    year, month0 = divmod(number, 12)
    month = month0 + 1
    return dt.date(year, month, min(day.day, calendar.monthrange(year, month)[1]))


def download_export(path):
    """Download the public export without an API key, retaining its timestamp."""
    headers = path.with_name(path.name + '.headers')
    try:
        subprocess.run(['curl', '-fsSL', '--proto', '=https', '--proto-redir', '=https',
                        '--max-time', '240', '--max-filesize', str(MAX_DUMP_BYTES),
                        '-D', str(headers), '-o', str(path), DUMP_SOURCE],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        modified = None
        for line in headers.read_text(encoding='iso-8859-1').splitlines():
            if re.match(r'^HTTP/\d(?:\.\d)?\s+\d{3}', line, re.I):
                modified = None  # Only trust headers from the final response.
            elif line.lower().startswith('last-modified:'):
                modified = line.split(':', 1)[1].strip()
        if not modified:
            raise ValueError('Demozoo export has no Last-Modified header')
        stamp = email.utils.parsedate_to_datetime(modified)
        if stamp.tzinfo is None:
            raise ValueError('Demozoo export timestamp has no timezone')
        return stamp.astimezone(dt.timezone.utc)
    finally:
        headers.unlink(missing_ok=True)


def reconciliation_due(state, now):
    last = day_value(state['reconciled'])
    if last > now.date():
        raise ValueError('Demozoo reconciliation is dated in the future')
    return (now.date() >= months_after(last, 2)
            and ('retry_after' not in state or now.date() >= day_value(state['retry_after'])))


def attempt_due(path, now):
    """Avoid retrying a full download within seven days after an aborted build."""
    if not path.exists():
        return True
    previous = utc_time(path.read_text(encoding='utf-8').strip())
    if previous > now:
        raise ValueError('Demozoo attempt marker is dated in the future')
    return now >= previous + dt.timedelta(days=7)


def reconcile_index(index, now=None, downloader=download_export, snapshot_consumer=None, force_names=False):
    """Refresh matching MOD metadata when two calendar months have elapsed.

    A failed or suspicious snapshot leaves existing metadata intact and backs off
    for seven days. The full export exists only temporarily.
    """
    paths = index_paths(index)
    raw_state = index.get('demozoo')
    if not isinstance(raw_state, dict) or 'cursor' not in raw_state or 'reconciled' not in raw_state:
        raise ValueError('Prepare the Demozoo state before reconciling')
    state = state_data(raw_state, set(paths), raw_state['reconciled'])
    now = utc_time(time_text(now or dt.datetime.now(dt.timezone.utc)))
    due = reconciliation_due(state, now)
    names_due = force_names and ('retry_after' not in state or now.date() >= day_value(state['retry_after']))
    if not due and not names_due:
        return index, 'not-due'
    try:
        with tempfile.TemporaryDirectory(prefix='shallowmod-demozoo-') as directory:
            path = Path(directory) / 'export.sql.gz'
            stamp = downloader(path)
            if not isinstance(stamp, dt.datetime) or stamp.tzinfo is None or stamp.utcoffset() is None:
                raise ValueError('Invalid Demozoo export timestamp')
            stamp = utc_time(time_text(stamp))
            if stamp > now + dt.timedelta(minutes=5) or stamp < now - dt.timedelta(days=30):
                raise ValueError('Demozoo export timestamp is not recent')
            if path.stat().st_size > MAX_DUMP_BYTES:
                raise ValueError('Demozoo export is too large')
            with gzip.open(path, 'rt', encoding='utf-8') as dump:
                fresh = seed_from_dump(index, dump, stamp.date().isoformat())
            excluded = set(state.get('excluded', []))
            records = {name: value for name, value in fresh['records'].items() if name not in excluded}
            old_count = sum(len(row) == 3 for row in index['tracks'])
            if ((old_count >= 100 and len(records) * 10 < old_count * 7)
                    or (len(paths) >= 50000 and len(records) < 1000)):
                raise ValueError('Demozoo export contains suspiciously few matches')
            if snapshot_consumer:
                snapshot_consumer(path, stamp)
        if not due:
            state.pop('retry_after', None)
            return {'source': SOURCE, 'tracks': index['tracks'], 'demozoo': state}, 'names-updated'
        tracks = []
        for path, size, *_ in index['tracks']:
            tracks.append([path, size, records[path]] if path in records else [path, size])
        # The snapshot supersedes older checkpoints. Start one day before its
        # timestamp so edits made during export are revisited without replaying
        # an arbitrarily old backlog after a successful full reconciliation.
        state['cursor'] = time_text(stamp - dt.timedelta(days=1))
        state.pop('window', None)
        state.pop('retry_after', None)
        state.pop('candidates', None)
        state['reconciled'] = now.date().isoformat()
        return {'source': SOURCE, 'tracks': tracks, 'demozoo': state}, 'updated'
    except (OSError, ValueError, KeyError, IndexError, EOFError, zlib.error, subprocess.SubprocessError):
        # A persistent upstream failure must not trigger a large download daily.
        state['retry_after'] = (now.date() + dt.timedelta(days=7)).isoformat()
        return {'source': SOURCE, 'tracks': index['tracks'], 'demozoo': state}, 'failed'

def read_json(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def read_seed(path):
    with gzip.open(path, 'rt', encoding='utf-8') as f:
        return json.load(f)


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    temporary.replace(path)


def write_seed(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.tmp')
    with open(temporary, 'wb') as raw:
        with gzip.GzipFile(filename='', mode='wb', fileobj=raw, mtime=0) as compressed:
            compressed.write((json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8'))
    temporary.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    seed_parser = commands.add_parser('seed', help='Create the one-time seed from a public SQL dump')
    seed_parser.add_argument('--index', required=True)
    seed_parser.add_argument('--dump', required=True)
    seed_parser.add_argument('--exported', required=True, help='Dump date, YYYY-MM-DD')
    seed_parser.add_argument('--output', required=True)
    prepare = commands.add_parser('prepare', help='Merge the seed or previous deployed metadata')
    prepare.add_argument('--index', required=True)
    prepare.add_argument('--seed', required=True)
    prepare.add_argument('--previous-url')
    prepare.add_argument('--previous')
    prepare.add_argument('--min-tracks', type=int, default=1)
    prepare.add_argument('--output', required=True)
    update = commands.add_parser('update', help='Check a bounded number of new paths')
    update.add_argument('--index', required=True)
    update.add_argument('--limit', type=int, default=40)
    sync = commands.add_parser('sync', help='Check changed music and queued MOD paths')
    sync.add_argument('--index', required=True)
    sync.add_argument('--limit', type=int, default=API_DAILY_LIMIT)
    reconcile = commands.add_parser('reconcile', help='Refresh the matching metadata when due')
    reconcile.add_argument('--index', required=True)
    reconcile.add_argument('--names', help='Optional separate composer-name snapshot')
    reconcile.add_argument('--name-exclusions', default='data/composer-exclusions.json')
    exclude = commands.add_parser('exclude', help='Apply the metadata exclusion list')
    exclude.add_argument('--index', required=True)
    exclude.add_argument('--file', required=True)
    check = commands.add_parser('check-reconcile', help='Check the schedule and optional recent-attempt marker')
    check.add_argument('--index', required=True)
    check.add_argument('--marker')
    check.add_argument('--names', help='Bootstrap names when no snapshot has been published')
    args = parser.parse_args()
    if args.command == 'seed':
        if date_string(args.exported) != args.exported or len(args.exported) != 10:
            parser.error('--exported must be a valid YYYY-MM-DD date')
        with gzip.open(args.dump, 'rt', encoding='utf-8') as dump:
            seed = seed_from_dump(read_json(args.index), dump, args.exported)
        write_seed(args.output, seed)
        print(f'Seeded {len(seed["records"]):,} unambiguous MOD records from {len(seed["known"]):,} paths')
    elif args.command == 'prepare':
        if args.previous and args.previous_url:
            parser.error('Choose either --previous or --previous-url')
        previous = fetch_json(args.previous_url) if args.previous_url else read_json(args.previous) if args.previous else None
        result = prepare_index(read_json(args.index), read_seed(args.seed), previous, args.min_tracks)
        write_json(args.output, result)
        print(f'Prepared {sum(len(row) == 3 for row in result["tracks"]):,} Demozoo records; '
              f'{len(result["demozoo"]["pending"]):,} new paths pending')
    elif args.command == 'exclude':
        result = apply_exclusions(read_json(args.index), read_json(args.file))
        write_json(args.index, result)
        print(f'Excluded metadata for {len(result["demozoo"]["excluded"]):,} paths')
    elif args.command == 'check-reconcile':
        index = read_json(args.index)
        paths = index_paths(index)
        raw_state = index.get('demozoo')
        if not isinstance(raw_state, dict) or 'cursor' not in raw_state or 'reconciled' not in raw_state:
            raise ValueError('Prepare the Demozoo state before checking reconciliation')
        state = state_data(raw_state, set(paths), raw_state['reconciled'])
        now = utc_time(time_text(dt.datetime.now(dt.timezone.utc)))
        due = reconciliation_due(state, now)
        if args.names:
            import composer_names
            names = composer_names.validate(read_json(args.names))
            due = due or (names['cursor'] is None and ('retry_after' not in state or now.date() >= day_value(state['retry_after'])))
        if due and args.marker:
            due = attempt_due(Path(args.marker), now)
        print('due=' + str(due).lower())
    elif args.command == 'reconcile':
        index = read_json(args.index)
        captured = {}
        force_names = False
        consumer = None
        if args.names:
            import composer_names
            existing = composer_names.validate(read_json(args.names))
            force_names = existing['cursor'] is None
            def consumer(path, stamp):
                with gzip.open(path, 'rt', encoding='utf-8') as dump:
                    names = composer_names.from_dump(index, dump, stamp)
                captured['names'] = composer_names.prepare(names, index, read_json(args.name_exclusions))
        result, status = reconcile_index(index, snapshot_consumer=consumer, force_names=force_names)
        if status != 'not-due':
            write_json(args.index, result)
        if status in ('updated', 'names-updated') and 'names' in captured:
            write_json(args.names, captured['names'])
            print(f'Extracted {len(captured["names"]["names"]):,} public composer names')
        if status == 'failed':
            print('Demozoo reconciliation failed; retaining metadata and retrying after seven days', file=sys.stderr)
        elif status == 'updated':
            print(f'Reconciled {sum(len(row) == 3 for row in result["tracks"]):,} Demozoo records')
        elif status == 'names-updated':
            print('Initial composer-name snapshot extracted')
        else:
            print('Demozoo reconciliation is not due')
    else:
        import os
        key = os.environ.get('DEMOZOO_API_KEY', '').strip()
        if args.command == 'sync':
            result, completed, failed = sync_index(read_json(args.index), key, limit=args.limit)
        else:
            result, completed, failed = update_index(read_json(args.index), key, args.limit)
        write_json(args.index, result)
        if not key:
            print('No Demozoo key configured; changes and paths remain pending')
        elif failed:
            print('Demozoo lookup failed; remaining changes and paths stay pending', file=sys.stderr)
        print(f'Made {completed} Demozoo requests; {len(result["demozoo"]["pending"]):,} paths remain pending')


if __name__ == '__main__':
    main()
