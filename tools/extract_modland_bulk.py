#!/usr/bin/env python3
"""Extract current Modland candidates from the locally downloaded 2014 ZIP range.

Only publish a candidate if its size, ZIP CRC and current Modland MD5 agree.
Existing files are never overwritten. --watch reads while the range is growing.
"""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import time
import zlib

from fetch_modland import read_catalogue, read_checksums, target_path, digest_file
from fetch_modland_bulk import RANGE_START, RANGE_END

HEADER = struct.Struct('<IHHHHHIIIHH')


def extract_entry(stream, candidate, expected_md5, root, start=RANGE_START):
    """Extract one complete entry; return its outcome without replacing a file."""
    name = candidate['target']
    target = target_path(root, name)
    if os.path.lexists(target):
        return 'present' if target.is_file() and target.stat().st_size == candidate['size'] and digest_file(target) == expected_md5 else 'existing-mismatch'
    stream.seek(candidate['offset'] - start)
    raw = stream.read(HEADER.size)
    if len(raw) != HEADER.size:
        raise ValueError('Incomplete local ZIP header')
    magic, version, flags, method, _, _, _, _, _, name_size, extra_size = HEADER.unpack(raw)
    if magic != 0x04034b50 or flags & 1 or flags != candidate['flags'] or method != 8:
        raise ValueError('Unexpected local ZIP header')
    raw_name = stream.read(name_size)
    archive_name = raw_name.decode('utf-8' if flags & 0x800 else 'cp437')
    if archive_name != candidate['archive']:
        raise ValueError('Local ZIP path disagrees with central directory')
    stream.seek(extra_size, 1)
    packed = stream.read(candidate['compressed'])
    if len(packed) != candidate['compressed']:
        raise ValueError('Incomplete compressed data')
    decomp = zlib.decompressobj(-15)
    data = decomp.decompress(packed, candidate['size'] + 1)
    if (len(data) != candidate['size'] or not decomp.eof or decomp.unused_data
            or zlib.crc32(data) != candidate['crc'] or hashlib.md5(data).hexdigest() != expected_md5):
        return 'archive-mismatch'
    target.parent.mkdir(parents=True, exist_ok=True)
    target = target_path(root, name)
    fd, tmp = tempfile.mkstemp(prefix='.shallowmod-bulk-', suffix='.part', dir=target.parent)
    try:
        with os.fdopen(fd, 'wb') as out:
            out.write(data)
        try:
            os.link(tmp, target)
        except FileExistsError:
            return 'race'
    finally:
        os.unlink(tmp)
    return 'extracted'


def run(root, watch=False, bulk_pid=None):
    root = Path(root)
    candidates = json.loads((root / 'ia2014-candidates.json').read_text())
    entries = read_catalogue(root / 'allmods.zip')
    sizes = dict(entries)
    checksums = read_checksums(root / 'allmods_md5.zip', entries)
    if not isinstance(candidates, list):
        raise ValueError('Invalid candidate list')
    seen = set()
    for c in candidates:
        n, off = c['target'], c['offset']
        if (n in seen or sizes.get(n) != c['size'] or c['method'] != 8 or c['flags'] & 1
                or not isinstance(off, int) or off < RANGE_START or off > RANGE_END
                or not isinstance(c['compressed'], int) or c['compressed'] < 0
                or not c['archive'].startswith('ftp.modland.com/pub/modules/')):
            raise ValueError(f'Invalid candidate {n!r}')
        seen.add(n)
    candidates.sort(key=lambda c: c['offset'])
    counts = {}
    i = 0
    while i < len(candidates):
        path = root / 'ia2014-range.bin'
        if not path.exists():
            path = root / 'ia2014-range.bin.part'
        if path.is_symlink():
            raise ValueError('Refusing symlinked bulk range')
        available = path.stat().st_size if path.exists() else 0
        if available:
            try:
                stream = path.open('rb')
            except FileNotFoundError:  # atomic rename between stat and open
                continue
            with stream:
                while i < len(candidates):
                    c = candidates[i]
                    # A local ZIP header can include up to 65535 bytes each of name and extra.
                    # The next entry's offset, if present, provides a precise complete bound.
                    boundary = (candidates[i + 1]['offset'] if i + 1 < len(candidates)
                                else RANGE_END + 1) - RANGE_START
                    if boundary > available:
                        break
                    try:
                        result = extract_entry(stream, c, checksums[c['target']], root / 'modules')
                    except (ValueError, UnicodeError, zlib.error) as error:
                        result = 'invalid-archive-entry'
                        print(f'INVALID {c["target"]}: {error}', flush=True)
                    counts[result] = counts.get(result, 0) + 1
                    i += 1
                    if i % 1000 == 0:
                        print(f'Bulk candidates {i:,}/{len(candidates):,}: {counts}', flush=True)
        if i >= len(candidates):
            break
        if not watch:
            break
        if bulk_pid:
            try:
                os.kill(bulk_pid, 0)
            except ProcessLookupError:
                raise RuntimeError('Bulk transfer stopped before extraction completed; rerun both to resume')
        time.sleep(3)
    print(f'Bulk extraction: {i:,}/{len(candidates):,} examined: {counts}', flush=True)
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dest', type=Path, default=Path('_modland-work'))
    parser.add_argument('--watch', action='store_true')
    parser.add_argument('--bulk-pid', type=int)
    args = parser.parse_args()
    args.dest.mkdir(parents=True, exist_ok=True)
    with (args.dest / 'bulk-extract.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return run(args.dest, args.watch, args.bulk_pid)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, RuntimeError, KeyError, json.JSONDecodeError) as e:
        print(f'ERROR: {e}', file=sys.stderr, flush=True)
        sys.exit(1)
