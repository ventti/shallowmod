#!/usr/bin/env python3
"""Fetch a resumable section of the 2014 Internet Archive Modland ZIP.

The ZIP's entries are later matched against the frozen Modland checksums;
this temporary compressed section is not part of the public website.
"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

ARCHIVE = 'https://archive.org/download/ftp.modland.com-jan2014/ftp.modland.com.zip'
ARCHIVE_SIZE = 61797780482
ARCHIVE_ETAG = '"555b103a-e636f4c02"'
RANGE_START = 49547159381
RANGE_END = 56926809902
RANGE_SIZE = RANGE_END - RANGE_START + 1
USER_AGENT = 'ShallowMOD local research (https://github.com/ventti/shallowmod)'
STATUS = re.compile(rb'^HTTP/\S+\s+(\d{3})(?:\s|$)')
CONTENT_RANGE = re.compile(r'bytes\s+(\d+)-(\d+)/(\d+)\Z', re.I)


def read_headers(stream, start, end):
    """Read curl's included redirect headers and require the precise range."""
    for _ in range(8):
        line = stream.readline(8193)
        match = STATUS.match(line)
        if not match or len(line) > 8192:
            raise ValueError('Invalid HTTP response status')
        code = int(match[1])
        headers = {}
        for _ in range(200):
            line = stream.readline(8193)
            if not line or len(line) > 8192:
                raise ValueError('Invalid HTTP response headers')
            if line in (b'\r\n', b'\n'):
                break
            key, sep, value = line.partition(b':')
            if sep:
                headers[key.decode('ascii', 'ignore').lower()] = value.decode('latin1').strip()
        else:
            raise ValueError('Too many HTTP response headers')
        if code in (301, 302, 303, 307, 308) or (code == 200 and b'Connection established' in match.string):
            continue
        actual = CONTENT_RANGE.fullmatch(headers.get('content-range', ''))
        if code != 206 or not actual or tuple(map(int, actual.groups())) != (start, end, ARCHIVE_SIZE):
            raise ValueError(f'Server did not return the requested byte range (HTTP {code})')
        if headers.get('etag') and headers['etag'] != ARCHIVE_ETAG:
            raise ValueError('Internet Archive snapshot changed')
        if headers.get('content-encoding', 'identity').lower() != 'identity':
            raise ValueError('Unexpected content encoding')
        return
    raise ValueError('Too many HTTP redirects')


def download(root):
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    part = root / 'ia2014-range.bin.part'
    final = root / 'ia2014-range.bin'
    metadata = root / 'ia2014-range.json'
    expected = {'url': ARCHIVE, 'etag': ARCHIVE_ETAG, 'start': RANGE_START,
                'end': RANGE_END, 'archive_size': ARCHIVE_SIZE}
    if metadata.exists():
        if metadata.is_symlink() or json.loads(metadata.read_text()) != expected:
            raise ValueError('Bulk range metadata does not match the expected snapshot')
    elif part.exists() or final.exists():
        raise ValueError('Existing bulk file has no matching metadata; leaving it untouched')
    else:
        metadata.write_text(json.dumps(expected, indent=2) + '\n')
    if final.exists():
        if final.is_symlink() or final.stat().st_size != RANGE_SIZE:
            raise ValueError('Existing bulk file has the wrong size; leaving it untouched')
        print('Bulk range already downloaded:', final, flush=True)
        return final
    if part.is_symlink():
        raise ValueError('Refusing symlinked bulk file')
    have = part.stat().st_size if part.exists() else 0
    if have > RANGE_SIZE:
        raise ValueError('Partial bulk file is too large; leaving it untouched')
    if have < RANGE_SIZE:
        start = RANGE_START + have
        cmd = ['curl', '--silent', '--show-error', '--fail', '--location', '--include',
               '--proto', '=https', '--proto-redir', '=https', '--max-redirs', '3',
               '--connect-timeout', '20', '--max-time', '21600',
               '--max-filesize', str(RANGE_SIZE - have), '--user-agent', USER_AGENT,
               '--header', f'If-Range: {ARCHIVE_ETAG}', '--range', f'{start}-{RANGE_END}',
               '--output', '-', ARCHIVE]
        print(f'Fetching Internet Archive range from {start:,}; {have:,}/{RANGE_SIZE:,} bytes already saved', flush=True)
        process = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
        try:
            read_headers(process.stdout, start, RANGE_END)
            start_time = time.monotonic()
            next_report = have + 32 * 1024 * 1024
            with part.open('ab', buffering=0) as out:
                while True:
                    block = process.stdout.read(1024 * 1024)
                    if not block:
                        break
                    if have + len(block) > RANGE_SIZE:
                        raise ValueError('Server returned more data than requested')
                    out.write(block)
                    have += len(block)
                    if have >= next_report:
                        elapsed = max(time.monotonic() - start_time, 0.001)
                        print(f'Bulk transfer: {have:,}/{RANGE_SIZE:,} bytes ({100 * have / RANGE_SIZE:.1f}%)', flush=True)
                        next_report = have + 32 * 1024 * 1024
            rc = process.wait()
            error = process.stderr.read().decode('utf8', errors='replace').strip()
            if rc or have != RANGE_SIZE:
                raise RuntimeError(f'Bulk transfer interrupted ({rc}; {error}); rerun to resume')
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            process.stdout.close()
            process.stderr.close()
    os.link(part, final)  # never overwrite a complete file
    part.unlink()
    print(f'Bulk range complete: {RANGE_SIZE:,} bytes in {final}', flush=True)
    return final


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dest', type=Path, default=Path('_modland-work'))
    parser.add_argument('--download-only', action='store_true', help='fetch the range without extracting')
    args = parser.parse_args()
    root = args.dest.expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    with (root / 'bulk-download.lock').open('w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('Another bulk download is already running')
        download(root)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print('Interrupted; rerun to resume the verified byte range.', file=sys.stderr, flush=True)
        sys.exit(130)
    except (OSError, ValueError, RuntimeError, json.JSONDecodeError) as error:
        print(f'ERROR: {error}', file=sys.stderr, flush=True)
        sys.exit(1)
