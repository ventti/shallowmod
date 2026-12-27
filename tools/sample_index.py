#!/usr/bin/env python3
"""Build the optional static browser index from the private MOD metadata DB.

It contains header text and sample fingerprints, never audio bytes. The browser
loads it only for sample search or shared-sample lookup; Firestore is not used.
"""
import argparse
from contextlib import closing
import gzip
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile

from mod_metadata import connect

MAX_JSON = 256 * 1024 * 1024
FORMAT = 'shallowmod-sample-index'
HEX32 = re.compile(r'[0-9a-f]{32}\Z')
HEX64 = re.compile(r'[0-9a-f]{64}\Z')
PROBLEM = ('missing', 'pending', 'io_error', 'checksum_mismatch')


def make_index(db, allow_partial=False):
    """Read one consistent SQLite snapshot; preserve historical text verbatim."""
    db.execute('BEGIN')
    try:
        rows = db.execute("SELECT id,path,size,expected_md5,status,sample_text FROM songs WHERE substr(path,1,11)='Protracker/' ORDER BY path").fetchall()
        coverage = {}
        for _,_,_,_,status,_ in rows: coverage[status] = coverage.get(status, 0) + 1
        if not allow_partial and any(coverage.get(status, 0) for status in PROBLEM):
            raise ValueError('Index is incomplete; use --allow-partial for an explicitly labelled partial snapshot')
        info = dict(db.execute('SELECT key,value FROM info'))
        hashes, ids, songs, skipped = [], {}, [], []
        for song_id,path,size,md5,status,message in rows:
            if status in ('invalid','unsupported'):
                skipped.append([path,size,md5,status])
                continue
            if status != 'parsed': continue
            refs, slots = [], []
            for slot,length,digest in db.execute('SELECT slot,length,sha256 FROM samples WHERE song_id=? AND sha256 IS NOT NULL ORDER BY slot', (song_id,)):
                digest = digest.hex()
                if digest not in ids:
                    ids[digest] = len(hashes)
                    hashes.append(digest)
                ref = ids[digest]
                if ref not in refs: refs.append(ref)
                # The browser's sample numbers are zero-based. Length lets it
                # detect a changed header before attributing an indexed sample.
                slots.extend((slot - 1, ref, length))
            songs.append([path,size,md5,message,refs,slots])
        return {'version':2,'format':FORMAT,'catalogue_sha256':info.get('catalogue_sha256'),
                'coverage':coverage,'hashes':hashes,'songs':songs,'skipped':skipped}
    finally:
        db.rollback()



def make_status_index(data):
    """Summarize other-song occurrences without sending sample text or hashes.

    The caller must validate the static index first. Count distinct songs, not
    duplicate slots; legacy songs contribute known hashes without slot detail.
    """
    counts=[0]*len(data['hashes'])
    for row in data['songs']:
        for ref in row[4]: counts[ref]+=1
    songs=[]
    for row in data['songs']:
        if len(row)!=6 or row[5] is None: continue
        slots=[]
        for number,ref,length in zip(row[5][::3],row[5][1::3],row[5][2::3]):
            slots.extend((number,length,1 if counts[ref]>1 else 0))
        songs.append([row[0],slots])
    return {'version':1,'format':'shallowmod-sample-status','songs':songs}


def write_index(data, output):
    """Write JSON or deterministic gzip JSON atomically, based on suffix."""
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix='.sample-index-', suffix='.tmp', dir=output.parent)
    try:
        with os.fdopen(fd, 'wb') as raw:
            if output.suffix == '.gz':
                with gzip.GzipFile(fileobj=raw, mode='wb', filename='', mtime=0) as stream:
                    for part in json.JSONEncoder(ensure_ascii=False,separators=(',',':')).iterencode(data):
                        stream.write(part.encode('utf8'))
            else:
                for part in json.JSONEncoder(ensure_ascii=False,separators=(',',':')).iterencode(data):
                    raw.write(part.encode('utf8'))
        os.replace(name, output)
    finally:
        if os.path.exists(name): os.unlink(name)
    print(f'Wrote {output}: {output.stat().st_size:,} bytes; coverage {data["coverage"]}', flush=True)


def read_index(path):
    path = Path(path)
    if path.is_symlink() or not path.is_file(): raise ValueError('Unsafe sample index')
    opener = gzip.open if path.suffix == '.gz' else open
    with opener(path,'rb') as f:
        raw = f.read(MAX_JSON + 1)
    if len(raw) > MAX_JSON: raise ValueError('Sample index is too large')
    return json.loads(raw)


def validate_index(data, catalogue, checksums, allow_partial=False, require_coverage=True):
    """Reject stale, malformed or incomplete public snapshots before staging."""
    if not isinstance(data,dict) or data.get('version') not in (1,2) or data.get('format') != FORMAT:
        raise ValueError('Invalid sample index format')
    coverage, hashes, songs, skipped = (data.get(k) for k in ('coverage','hashes','songs','skipped'))
    if (not isinstance(coverage,dict) or not all(isinstance(k,str) and isinstance(v,int) and not isinstance(v,bool) and v>=0 for k,v in coverage.items())
            or not isinstance(hashes,list) or not isinstance(songs,list) or not isinstance(skipped,list)):
        raise ValueError('Invalid sample index structure')
    if set(coverage) - {'parsed','invalid','unsupported',*PROBLEM} or (require_coverage and sum(coverage.values()) != len(catalogue)):
        raise ValueError('Sample index coverage does not match the catalogue')
    if not allow_partial and any(coverage.get(s,0) for s in PROBLEM):
        raise ValueError('Sample index is incomplete')
    if coverage.get('parsed',0) != len(songs) or coverage.get('unsupported',0)+coverage.get('invalid',0) != len(skipped):
        raise ValueError('Sample index coverage does not match its rows')
    if len(hashes)>5_000_000 or any(not isinstance(h,str) or not HEX64.fullmatch(h) for h in hashes) or len(set(hashes)) != len(hashes):
        raise ValueError('Invalid sample hash dictionary')
    paths = set()
    for row in songs + skipped:
        if not isinstance(row,list) or len(row) not in (4,5,6): raise ValueError('Invalid sample index row')
        path,size,md5 = row[:3]
        if (not isinstance(path,str) or not path.startswith('Protracker/') or not path.lower().endswith('.mod')
                or len(path.split('/'))<3 or any(part in ('','.','..') for part in path.split('/'))
                or '\\' in path or any(ord(c)<32 for c in path) or path in paths
                or not isinstance(size,int) or isinstance(size,bool) or catalogue.get(path)!=size
                or not isinstance(md5,str) or not HEX32.fullmatch(md5) or checksums.get(path)!=md5):
            raise ValueError(f'Stale or invalid sample index path: {path!r}')
        paths.add(path)
        if len(row) in (5,6):
            message, refs = row[3:5]
            if not isinstance(message,str) or len(message)>31*23 or not isinstance(refs,list) or len(refs)>31 or any(not isinstance(i,int) or isinstance(i,bool) or i<0 or i>=len(hashes) for i in refs) or len(set(refs)) != len(refs):
                raise ValueError(f'Invalid sample index data: {path!r}')
            if len(row)==6 and row[5] is not None:
                slots=row[5]
                if not isinstance(slots,list) or len(slots)>31*3 or len(slots)%3:
                    raise ValueError(f'Invalid sample slots: {path!r}')
                numbers=set(); slot_refs=set()
                for number,ref,length in zip(slots[::3],slots[1::3],slots[2::3]):
                    if (any(not isinstance(n,int) or isinstance(n,bool) for n in (number,ref,length)) or
                            not 0<=number<31 or number in numbers or ref not in refs or
                            not 2<=length<=131070 or length%2):
                        raise ValueError(f'Invalid sample slots: {path!r}')
                    numbers.add(number);slot_refs.add(ref)
                if slot_refs!=set(refs): raise ValueError(f'Incomplete sample slots: {path!r}')
        elif row[3] not in ('invalid','unsupported'):
            raise ValueError(f'Invalid skipped status: {path!r}')
    expected=5 if data['version']==1 else 6
    if any(len(row)!=expected for row in songs) or any(len(row)!=4 for row in skipped):
        raise ValueError('Mixed sample index row types')
    if any(sum(1 for row in skipped if row[3]==status) != coverage.get(status,0) for status in ('unsupported','invalid')):
        raise ValueError('Sample index skipped counts do not match')
    priority=data.get('priority',[])
    if (not isinstance(priority,list) or len(priority)>5_000_000 or
            any(not isinstance(p,str) or not p.startswith('Protracker/') or not p.lower().endswith('.mod')
                or len(p.split('/'))<3 or any(part in ('','.','..') for part in p.split('/'))
                or '\\' in p or any(ord(c)<32 for c in p) or p in paths
                or (require_coverage and p not in catalogue) for p in priority) or len(set(priority))!=len(priority)):
        raise ValueError('Invalid sample priority queue')
    deferred=data.get('deferred',[])
    if not isinstance(deferred,list) or len(deferred)>5_000_000:
        raise ValueError('Invalid sample retry queue')
    deferred_paths=set()
    for row in deferred:
        if (not isinstance(row,list) or len(row)!=2 or not isinstance(row[0],str) or
                not row[0].startswith('Protracker/') or not row[0].lower().endswith('.mod') or
                len(row[0].split('/'))<3 or any(part in ('','.','..') for part in row[0].split('/')) or
                '\\' in row[0] or any(ord(c)<32 for c in row[0]) or row[0] in paths or row[0] in deferred_paths or
                not isinstance(row[1],str) or not HEX32.fullmatch(row[1]) or
                (require_coverage and (row[0] not in catalogue or checksums.get(row[0])!=row[1]))):
            raise ValueError('Invalid sample retry queue')
        deferred_paths.add(row[0])
    upgrade_deferred=data.get('upgrade_deferred',[])
    legacy={row[0]:row[2] for row in songs if len(row)==6 and row[5] is None}
    if (not isinstance(upgrade_deferred,list) or len(upgrade_deferred)>len(legacy) or
            any(not isinstance(row,list) or len(row)!=2 or not isinstance(row[0],str) or
                not isinstance(row[1],str) or legacy.get(row[0])!=row[1] for row in upgrade_deferred) or
            len({row[0] for row in upgrade_deferred})!=len(upgrade_deferred)):
        raise ValueError('Invalid sample upgrade retry queue')
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db', type=Path, default=Path('_modland-work/mod-metadata.sqlite'))
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--allow-partial', action='store_true')
    args = parser.parse_args()
    if not args.db.is_file(): raise ValueError('Metadata database does not exist')
    with closing(connect(args.db)) as db: data = make_index(db,args.allow_partial)
    write_index(data,args.output)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, sqlite3.Error) as error:
        print(f'ERROR: {error}',file=sys.stderr,flush=True)
        sys.exit(1)
