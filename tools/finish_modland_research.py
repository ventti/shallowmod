#!/usr/bin/env python3
"""Finish a running bulk import, then create a local-only metadata export.

Wait for both existing workers. Do not retry if either stopped or was throttled.
After they succeed, one paced pass fills archive mismatches and missing files.
"""
import argparse
import json
from contextlib import closing
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import time

from mod_metadata import connect, export
from sample_index import make_index, write_index

HERE = Path(__file__).resolve().parent


def active(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def completed(path, pattern):
    if not path.exists():
        return False
    with path.open('rb') as f:
        f.seek(0, os.SEEK_END)
        f.seek(max(0, f.tell() - 16384))
        text = f.read().decode('utf-8', errors='replace')
    return bool(re.search(pattern, text, re.M))


def wait_workers(root, extract_pid, remainder_pid):
    candidates = json.loads((root/'ia2014-candidates.json').read_text())
    if not isinstance(candidates, list) or not candidates:
        raise ValueError('Invalid bulk candidate list')
    count = format(len(candidates), ',')
    tasks = [
        (root/'extract.log', rf'^Bulk extraction: {count}/{count} examined:', extract_pid, 'bulk extraction'),
        (root/'download-remainder.log', r'^Total: [\d,]+/[\d,]+ verified; 0 issues$', remainder_pid, 'mirror download'),
    ]
    while tasks:
        for task in tasks[:]:
            log, pattern, pid, label = task
            if completed(log, pattern):
                print(f'{label} completed', flush=True)
                tasks.remove(task)
            elif not active(pid):
                raise RuntimeError(f'{label} stopped; inspect {log} before resuming')
        if tasks:
            time.sleep(30)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dest', type=Path, default=Path('_modland-work'))
    parser.add_argument('--extract-pid', type=int, required=True)
    parser.add_argument('--remainder-pid', type=int, required=True)
    parser.add_argument('--metadata-pid', type=int, required=True)
    args = parser.parse_args()
    root = args.dest.resolve()
    wait_workers(root, args.extract_pid, args.remainder_pid)
    print('Reconciling missing or changed files with the paced HTTPS sources', flush=True)
    result = subprocess.run([sys.executable, '-u', str(HERE/'fetch_modland.py'), '--dest', str(root)])
    if result.returncode:
        raise RuntimeError('Reconciliation stopped; inspect this log before resuming')
    dbpath = root/'mod-metadata.sqlite'
    end = time.monotonic() + 1800
    while time.monotonic() < end:
        if not active(args.metadata_pid):
            raise RuntimeError('Metadata watcher stopped; run the index build manually')
        if dbpath.exists():
            with closing(connect(dbpath)) as db:
                counts = dict(db.execute('SELECT status,count(*) FROM songs GROUP BY status'))
                if not any(counts.get(s, 0) for s in ('missing', 'pending', 'io_error', 'checksum_mismatch')):
                    export(db, root/'mod-metadata.json.gz')
                    write_index(make_index(db), root/'sample-index-seed.json.gz')
                    print('Complete local indices and exports are ready; no files were published.', flush=True)
                    return 0
        time.sleep(30)
    raise RuntimeError('Index did not complete in time; inspect metadata.log')


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, RuntimeError, sqlite3.Error) as e:
        print(f'ERROR: {e}', file=sys.stderr, flush=True)
        sys.exit(1)
