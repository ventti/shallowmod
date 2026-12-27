#!/usr/bin/env python3
"""Build and query a private local MOD metadata index; no Firebase access.

Only classic four-channel, 31-sample MODs supported by ShallowMOD are parsed.
Sample hashes identify exact raw sample bytes, not sound-alike samples.
"""
import argparse
from contextlib import closing
import fcntl
import gzip
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import time

from fetch_modland import read_catalogue, read_checksums, target_path, digest_file

PARSER_VERSION = 'classic-pt-1'
SIGNATURES = (b'M.K.', b'M!K!', b'M&K!', b'N.T.')
MAX_SIZE = 1024 * 1024
SCHEMA = '''
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS info (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS songs (
 id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, size INTEGER NOT NULL,
 expected_md5 TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'missing', error TEXT,
 observed_size INTEGER, observed_mtime_ns INTEGER, parser_version TEXT,
 title TEXT, signature TEXT, positions INTEGER, patterns INTEGER,
 sample_text TEXT, sample_text_fold TEXT
);
CREATE TABLE IF NOT EXISTS samples (
 song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
 slot INTEGER NOT NULL, name TEXT NOT NULL, length INTEGER NOT NULL,
 finetune INTEGER NOT NULL, volume INTEGER NOT NULL,
 loop_start INTEGER NOT NULL, loop_length INTEGER NOT NULL, sha256 BLOB,
 PRIMARY KEY (song_id, slot)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS samples_sha256 ON samples(sha256) WHERE sha256 IS NOT NULL;
'''


class Unsupported(ValueError):
    pass


def text(data):
    data = data.split(b'\0', 1)[0]
    return ''.join(' ' if ord(c) < 32 or 127 <= ord(c) <= 159 else c
                   for c in data.decode('latin-1'))


def parse_mod(data):
    """Match js/mod.js validation and js/module-info.js text interpretation."""
    if len(data) < 1084:
        raise Unsupported('not a 31-instrument MOD')
    sig = data[1080:1084]
    if sig not in SIGNATURES:
        raise Unsupported('unsupported signature ' + repr(sig))
    if len(data) > MAX_SIZE:
        raise Unsupported('file exceeds replay engine limit')
    positions = data[950]
    if not 1 <= positions <= 128:
        raise ValueError('invalid song length')
    maximum = max(data[952:1080])
    if maximum > 127:
        raise ValueError('invalid pattern number')
    offset = 1084 + (maximum + 1) * 1024
    samples = []
    def word(p):
        return int.from_bytes(data[p:p+2], 'big') * 2
    for i in range(31):
        p = 20 + i * 30
        length, fine, volume = word(p + 22), data[p + 24], data[p + 25]
        if fine > 15 or volume > 64:
            raise ValueError('invalid sample header')
        if offset + length > len(data):
            raise ValueError('truncated patterns or samples')
        digest = hashlib.sha256(data[offset:offset+length]).digest() if length else None
        samples.append((i + 1, text(data[p:p+22]), length, fine if fine < 8 else fine - 16,
                        volume, word(p + 26), word(p + 28), digest))
        offset += length
    # A MOD with no sample data still needs the declared patterns to exist.
    if offset > len(data):
        raise ValueError('truncated patterns or samples')
    return {'title': text(data[:20]).strip(), 'signature': sig.decode('ascii'),
            'positions': positions, 'patterns': maximum + 1, 'samples': samples}


def connect(path):
    db = sqlite3.connect(path, timeout=30)
    db.execute('PRAGMA foreign_keys=ON')
    return db


def build(root, dbpath):
    root, dbpath = Path(root), Path(dbpath)
    entries = read_catalogue(root / 'allmods.zip')
    checksums = read_checksums(root / 'allmods_md5.zip', entries)
    manifest_hash = hashlib.sha256((root / 'allmods.zip').read_bytes()).hexdigest()
    dbpath.parent.mkdir(parents=True, exist_ok=True)
    with closing(connect(dbpath)) as db:
        db.execute('PRAGMA journal_mode=WAL')
        db.executescript(SCHEMA)
        db.execute('CREATE TEMP TABLE current_paths (path TEXT PRIMARY KEY) WITHOUT ROWID')
        db.executemany('INSERT INTO current_paths VALUES (?)', ((p,) for p, _ in entries))
        db.execute('DELETE FROM songs WHERE path NOT IN (SELECT path FROM current_paths)')
        for path, size in entries:
            checksum = checksums[path]
            db.execute('''INSERT INTO songs(path,size,expected_md5) VALUES(?,?,?)
                ON CONFLICT(path) DO UPDATE SET size=excluded.size, expected_md5=excluded.expected_md5,
                status=CASE WHEN songs.expected_md5 != excluded.expected_md5 OR songs.size != excluded.size
                            THEN 'pending' ELSE songs.status END''', (path, size, checksum))
        db.execute("INSERT OR REPLACE INTO info VALUES ('catalogue_sha256', ?)", (manifest_hash,))
        db.execute("INSERT OR REPLACE INTO info VALUES ('parser_version', ?)", (PARSER_VERSION,))
        db.commit()
        changed = 0
        for num, (path, size) in enumerate(entries, 1):
            row = db.execute('SELECT id,status,observed_size,observed_mtime_ns,parser_version FROM songs WHERE path=?', (path,)).fetchone()
            song_id, old_status, old_size, old_mtime, version = row
            file = target_path(root / 'modules', path)
            try:
                st = file.stat()
            except FileNotFoundError:
                if old_status != 'missing':
                    db.execute('DELETE FROM samples WHERE song_id=?', (song_id,))
                    db.execute("UPDATE songs SET status='missing',error=NULL,observed_size=NULL,observed_mtime_ns=NULL,parser_version=NULL,title=NULL,signature=NULL,positions=NULL,patterns=NULL,sample_text=NULL,sample_text_fold=NULL WHERE id=?", (song_id,))
                    changed += 1
                continue
            if (old_status not in ('pending', 'missing', 'io_error') and old_size == st.st_size
                    and old_mtime == st.st_mtime_ns and version == PARSER_VERSION):
                continue
            result = None
            try:
                if not file.is_file() or st.st_size != size or digest_file(file) != checksums[path]:
                    status, error = 'checksum_mismatch', 'file size or checksum does not match catalogue'
                elif size > MAX_SIZE:
                    status, error = 'unsupported', 'file exceeds replay engine limit'
                else:
                    data = file.read_bytes()
                    after = file.stat()
                    if after.st_size != st.st_size or after.st_mtime_ns != st.st_mtime_ns:
                        raise OSError('file changed while reading')
                    try:
                        result = parse_mod(data)
                        status, error = 'parsed', None
                    except Unsupported as e:
                        status, error = 'unsupported', str(e)
                    except ValueError as e:
                        status, error = 'invalid', str(e)
            except OSError as e:
                status, error = 'io_error', str(e)
            db.execute('DELETE FROM samples WHERE song_id=?', (song_id,))
            if result:
                message = '\n'.join(sample[1] for sample in result['samples'])
                db.execute('''UPDATE songs SET status=?,error=?,observed_size=?,observed_mtime_ns=?,parser_version=?,
                           title=?,signature=?,positions=?,patterns=?,sample_text=?,sample_text_fold=? WHERE id=?''',
                           (status,error,st.st_size,st.st_mtime_ns,PARSER_VERSION,result['title'],result['signature'],
                            result['positions'],result['patterns'],message,message.casefold(),song_id))
                db.executemany('INSERT INTO samples VALUES (?,?,?,?,?,?,?,?,?)',
                               ((song_id, *sample) for sample in result['samples']))
            else:
                db.execute('''UPDATE songs SET status=?,error=?,observed_size=?,observed_mtime_ns=?,parser_version=?,
                           title=NULL,signature=NULL,positions=NULL,patterns=NULL,sample_text=NULL,sample_text_fold=NULL WHERE id=?''',
                           (status,error,st.st_size,st.st_mtime_ns,PARSER_VERSION,song_id))
            changed += 1
            if changed % 500 == 0:
                db.commit()
                print(f'Index: {num:,}/{len(entries):,} paths examined, {changed:,} updated', flush=True)
        db.commit()
        stats = dict(db.execute('SELECT status,count(*) FROM songs GROUP BY status'))
        print('Index coverage:', json.dumps(stats, sort_keys=True), flush=True)
        return stats


def search(db, query, limit):
    return db.execute('''SELECT path,title,sample_text FROM songs
        WHERE status='parsed' AND instr(sample_text_fold,?) > 0 ORDER BY path LIMIT ?''',
        (query.casefold(), limit)).fetchall()


def shared(db, path, limit):
    song = db.execute("SELECT id FROM songs WHERE path=? AND status='parsed'", (path,)).fetchone()
    if not song:
        raise ValueError('Path is not in the parsed index')
    return db.execute('''SELECT other.path, other.title, count(DISTINCT s.sha256),
        group_concat(DISTINCT hex(s.sha256)) FROM samples s JOIN songs other ON other.id=s.song_id
        WHERE s.sha256 IN (SELECT sha256 FROM samples WHERE song_id=? AND sha256 IS NOT NULL)
          AND s.song_id != ? AND other.status='parsed'
        GROUP BY other.id ORDER BY count(DISTINCT s.sha256) DESC,other.path LIMIT ?''',
        (song[0], song[0], limit)).fetchall()


def export(db, output, allow_partial=False):
    # A consistent read snapshot prevents coverage and rows from different scans.
    started = not db.in_transaction
    if started: db.execute('BEGIN')
    try:
        return export_snapshot(db, output, allow_partial)
    finally:
        if started: db.rollback()


def export_snapshot(db, output, allow_partial=False):
    stats = dict(db.execute('SELECT status,count(*) FROM songs GROUP BY status'))
    if not allow_partial and any(stats.get(s, 0) for s in ('missing', 'pending', 'io_error', 'checksum_mismatch')):
        raise ValueError('Index is incomplete; use --allow-partial only for local experiments')
    meta = dict(db.execute('SELECT key,value FROM info'))
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix='.mod-metadata-', suffix='.tmp', dir=output.parent)
    try:
        with os.fdopen(fd, 'wb') as raw, gzip.GzipFile(fileobj=raw, mode='wb', filename='', mtime=0) as gz:
            def write(value):
                gz.write(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))
            gz.write(b'{"version":1,"catalogue_sha256":'); write(meta.get('catalogue_sha256'))
            gz.write(b',"coverage":'); write(stats)
            gz.write(b',"columns":["path","title","signature","positions","patterns","samples"],')
            gz.write(b'"sample_columns":["slot","name","length","finetune","volume","loop_start","loop_length","sha256"],"songs":[')
            first = True
            for song in db.execute("SELECT id,path,title,signature,positions,patterns FROM songs WHERE status='parsed' ORDER BY path"):
                samples = [[*row[:-1], row[-1].hex() if row[-1] is not None else None]
                           for row in db.execute('SELECT slot,name,length,finetune,volume,loop_start,loop_length,sha256 FROM samples WHERE song_id=? ORDER BY slot', (song[0],))]
                if not first: gz.write(b',')
                first = False
                write([*song[1:], samples])
            gz.write(b']}')
        os.replace(tmp, output)
    finally:
        if os.path.exists(tmp): os.unlink(tmp)
    print(f'Exported {output}: {output.stat().st_size:,} bytes; coverage {stats}', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    b = sub.add_parser('build', help='incrementally verify and index the frozen local catalogue')
    b.add_argument('--dest', type=Path, default=Path('_modland-work'))
    b.add_argument('--db', type=Path)
    b.add_argument('--watch', action='store_true', help='rescan as files arrive')
    b.add_argument('--interval', type=int, default=300)
    for command in ('search', 'shared', 'show', 'stats', 'export'):
        p = sub.add_parser(command)
        p.add_argument('--db', type=Path, default=Path('_modland-work/mod-metadata.sqlite'))
        if command in ('search', 'shared', 'show'):
            p.add_argument('query' if command == 'search' else 'path')
            if command != 'show': p.add_argument('--limit', type=int, default=20)
        if command == 'export':
            p.add_argument('output', type=Path)
            p.add_argument('--allow-partial', action='store_true')
    args = parser.parse_args()
    if args.command == 'build':
        if args.interval < 10: parser.error('interval must be at least 10 seconds')
        root = args.dest.resolve()
        dbpath = args.db or root / 'mod-metadata.sqlite'
        root.mkdir(parents=True, exist_ok=True)
        with (root / 'metadata-build.lock').open('w') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            while True:
                build(root, dbpath)
                if not args.watch: break
                time.sleep(args.interval)
    else:
        if not args.db.is_file(): raise ValueError('Metadata database does not exist; run build first')
        with closing(connect(args.db)) as db:
            if args.command == 'search':
                if not args.query or args.limit < 1: raise ValueError('Query and positive limit required')
                rows = search(db, args.query, args.limit)
                for path, title, message in rows:
                    print(json.dumps({'path':path,'title':title,'sample_text':message}, ensure_ascii=False))
            elif args.command == 'shared':
                if args.limit < 1: raise ValueError('Positive limit required')
                for path,title,count,hashes in shared(db,args.path,args.limit):
                    print(json.dumps({'path':path,'title':title,'shared_samples':count,'sha256':hashes.lower().split(',')}, ensure_ascii=False))
            elif args.command == 'show':
                row = db.execute("SELECT id,title,signature,positions,patterns FROM songs WHERE path=? AND status='parsed'", (args.path,)).fetchone()
                if not row: raise ValueError('Path is not in the parsed index')
                slots = db.execute('SELECT slot,name,length,finetune,volume,loop_start,loop_length,hex(sha256) FROM samples WHERE song_id=? ORDER BY slot', (row[0],))
                keys = ('slot','name','length','finetune','volume','loop_start','loop_length','sha256')
                samples = [dict(zip(keys, (*s[:-1], s[-1].lower() if s[-1] else None))) for s in slots]
                print(json.dumps({'path':args.path,'title':row[1],'signature':row[2],'positions':row[3],'patterns':row[4],'samples':samples}, ensure_ascii=False, indent=2))
            elif args.command == 'stats':
                print(json.dumps({'songs':dict(db.execute('SELECT status,count(*) FROM songs GROUP BY status')),
                    'sample_slots':db.execute('SELECT count(*) FROM samples').fetchone()[0],
                    'nonempty_samples':db.execute('SELECT count(*) FROM samples WHERE sha256 IS NOT NULL').fetchone()[0],
                    'distinct_sample_hashes':db.execute('SELECT count(DISTINCT sha256) FROM samples WHERE sha256 IS NOT NULL').fetchone()[0],
                    'database_bytes':args.db.stat().st_size,
                    'database_wal_bytes':(Path(str(args.db) + '-wal').stat().st_size if Path(str(args.db) + '-wal').exists() else 0)}, indent=2))
            else: export(db,args.output,args.allow_partial)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print('Stopped.', file=sys.stderr)
        sys.exit(130)
    except (OSError, ValueError, sqlite3.Error) as error:
        print(f'ERROR: {error}', file=sys.stderr, flush=True)
        sys.exit(1)
