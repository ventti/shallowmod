#!/usr/bin/env python3
"""Download a local, checksum-verified copy of Modland's .mod files.

Files are for local research only; the public site never contains this folder.
The first run freezes the official catalogue and checksum manifests in the work
folder. Rerun the same command to resume; existing files are never overwritten.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
from urllib.parse import quote
import zipfile

CATALOGUE_URL = 'https://modland.com/allmods.zip'
CHECKSUM_URL = 'https://modland.com/pub/documents/allmods_md5.zip'
MODULE_URL = 'https://modland.com/pub/modules/'
MIRRORS = {
    'antarctica': ('https://modland.antarctica.no/pub/modules/',
                   'https://modland.antarctica.no/allmods.zip'),
    'modland': (MODULE_URL, CATALOGUE_URL),
}
USER_AGENT = 'ShallowMOD local research (https://github.com/ventti/shallowmod)'
MAX_MANIFEST = 256 * 1024 * 1024
MIN_INTERVAL = 1.1
DIGEST = re.compile(r'[0-9a-f]{32}\Z')


def read_catalogue(filename):
    entries = []
    seen = set()
    with zipfile.ZipFile(filename) as archive:
        info = archive.getinfo('allmods.txt')
        if info.file_size > MAX_MANIFEST:
            raise ValueError('Catalogue is too large')
        with archive.open(info) as raw:
            for line in io.TextIOWrapper(raw, encoding='utf-8'):
                size, sep, name = line.rstrip('\r\n').partition('\t')
                if not sep or not size.isdecimal():
                    raise ValueError('Malformed catalogue entry')
                if not name.lower().endswith('.mod'):
                    continue
                parts = name.split('/')
                if (len(parts) < 3 or any(p in ('', '.', '..') for p in parts)
                        or any(ord(c) < 32 or c == '\\' for c in name)):
                    raise ValueError(f'Unsafe catalogue path: {name!r}')
                key = unicodedata.normalize('NFD', name).casefold()
                if key in seen:
                    raise ValueError(f'Colliding catalogue path: {name!r}')
                seen.add(key)
                entries.append((name, int(size)))
    if not entries:
        raise ValueError('No .mod files in catalogue')
    return entries


def read_checksums(filename, entries):
    wanted = {name for name, _ in entries}
    checksums = {}
    with zipfile.ZipFile(filename) as archive:
        info = archive.getinfo('allmods_md5.txt')
        if info.file_size > MAX_MANIFEST:
            raise ValueError('Checksum manifest is too large')
        with archive.open(info) as raw:
            for line in io.TextIOWrapper(raw, encoding='utf-8'):
                digest, sep, name = line.rstrip('\r\n').partition(' ')
                digest = digest.lower()
                if not sep or not DIGEST.fullmatch(digest) or not name:
                    raise ValueError('Malformed checksum entry')
                if name in wanted:
                    if name in checksums and checksums[name] != digest:
                        raise ValueError(f'Conflicting checksum for {name}')
                    checksums[name] = digest
    if len(checksums) != len(wanted):
        raise ValueError(f'Checksum manifest missing {len(wanted) - len(checksums)} .mod files; '
                         'the two snapshots may be from different updates')
    return checksums


def curl_download(url, destination, max_size):
    """Use macOS's system TLS trust, as in the catalogue builder."""
    result = subprocess.run([
        'curl', '--silent', '--show-error', '--location', '--fail',
        '--proto', '=https', '--proto-redir', '=https', '--max-redirs', '3',
        '--connect-timeout', '20', '--max-time', '180', '--max-filesize', str(max_size),
        '--user-agent', USER_AGENT, '--output', str(destination), '--write-out', '%{http_code}', url,
    ], text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        status = int(result.stdout[-3:])
    except ValueError:
        status = 0
    return result.returncode == 0 and status == 200, status, result.stderr.strip()


def snapshot(url, dest):
    if dest.exists():
        if not dest.is_file() or dest.is_symlink():
            raise ValueError(f'Unsafe snapshot: {dest}')
        return
    part = dest.with_name(dest.name + '.part')
    if part.exists() or part.is_symlink():
        raise ValueError(f'Remove interrupted snapshot manually: {part}')
    try:
        ok, status, error = curl_download(url, part, 64 * 1024 * 1024)
        if not ok:
            raise RuntimeError(f'Could not download {url} (HTTP {status}): {error}')
        os.link(part, dest)  # never overwrite an existing snapshot
    finally:
        part.unlink(missing_ok=True)


def digest_file(path):
    # The published MD5 identifies accidental corruption, not adversarial tampering.
    digest = hashlib.md5()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def target_path(root, name):
    root = root.resolve()
    target = root.joinpath(*name.split('/'))
    if not target.parent.resolve().is_relative_to(root):
        raise ValueError(f'Path escapes workspace: {name}')
    if target.is_symlink():
        raise ValueError(f'Refusing symlink: {target}')
    return target


def download_files(root, entries, checksums, interval=MIN_INTERVAL, limit=None,
                   transfer=curl_download, sleeper=time.sleep, clock=time.monotonic,
                   logger=print, stop_event=None, issues=None):
    """Verify existing files and download missing files without overwriting."""
    root = Path(root)
    if root.is_symlink():
        raise ValueError(f'Refusing symlinked modules folder: {root}')
    root.mkdir(parents=True, exist_ok=True)
    ok_count = failed = attempts = started = 0
    next_request = 0
    total = len(entries)
    for name, size in entries:
        if stop_event is not None and stop_event.is_set():
            raise RuntimeError('Stopped because another source encountered an error')
        target = target_path(root, name)
        if os.path.lexists(target):
            if target.is_file() and target.stat().st_size == size and digest_file(target) == checksums[name]:
                ok_count += 1
            else:
                failed += 1
                logger(f'EXISTS BUT DOES NOT MATCH (left untouched): {name}', flush=True)
            continue
        if limit is not None and started >= limit:
            break
        started += 1
        target.parent.mkdir(parents=True, exist_ok=True)
        # Recheck after making parents, including pre-existing symlinks.
        target = target_path(root, name)
        fd, temp_name = tempfile.mkstemp(prefix='.shallowmod-', suffix='.part', dir=target.parent)
        os.close(fd)
        part = Path(temp_name)
        try:
            url = MODULE_URL + quote(name, safe='/')
            success = False
            for retry in range(3):
                delay = next_request - clock()
                if delay > 0:
                    if stop_event is not None:
                        if stop_event.wait(delay):
                            raise RuntimeError('Stopped because another source encountered an error')
                    else:
                        sleeper(delay)
                if stop_event is not None and stop_event.is_set():
                    raise RuntimeError('Stopped because another source encountered an error')
                next_request = clock() + interval
                attempts += 1
                success, status, error = transfer(url, part, size)
                if success:
                    break
                if status in (403, 429) or 500 <= status < 600:
                    raise RuntimeError(f'Server returned HTTP {status}; stopped to avoid further load')
                if status in (404, 410):
                    break
                logger(f'RETRY {retry + 1}/3: {name} (HTTP {status}; {error})', flush=True)
            if not success:
                if status not in (404, 410):
                    raise RuntimeError(f'Download failed repeatedly for {name}; stopped')
                failed += 1
                logger(f'UNAVAILABLE HTTP {status}: {name}', flush=True)
                if issues is not None:
                    issues.append((name, size))
                continue
            if part.stat().st_size != size or digest_file(part) != checksums[name]:
                failed += 1
                logger(f'SIZE OR CHECKSUM MISMATCH (not saved): {name}', flush=True)
                if issues is not None:
                    issues.append((name, size))
                continue
            os.link(part, target)  # atomic and refuses to overwrite
            ok_count += 1
            logger(f'{ok_count:,}/{total:,} verified: {name}', flush=True)
        finally:
            part.unlink(missing_ok=True)
    logger(f'Stopped: {ok_count:,}/{total:,} verified; {failed:,} issues; '
           f'{attempts:,} requests this run', flush=True)
    return ok_count, failed, attempts


def required_bytes(root, entries):
    """Estimate remaining file bytes without deleting or modifying anything."""
    root = Path(root)
    if root.is_symlink():
        raise ValueError(f'Refusing symlinked modules folder: {root}')
    if not root.exists():
        return sum(size for _, size in entries)
    remaining = 0
    for name, size in entries:
        target = root.joinpath(*name.split('/'))
        if target.is_symlink() or not target.is_file() or target.stat().st_size != size:
            remaining += size
    return remaining


def allocate_mirrors(entries, catalogues):
    """Split work evenly, only assigning a path to an indexed, same-size source."""
    names = list(catalogues)
    assignments = {name: [] for name in names}
    unavailable = []
    for path, size in entries:
        candidates = [name for name in names if catalogues[name].get(path) == size]
        if not candidates:
            unavailable.append((path, size))
            continue
        source = min(candidates, key=lambda name: len(assignments[name]))
        assignments[source].append((path, size))
    if unavailable:
        raise ValueError(f'{len(unavailable)} files are absent or have different sizes in all selected source indexes')
    return assignments


def download_mirrors(root, entries, checksums, catalogues, interval=MIN_INTERVAL, limit=None,
                     transfer=curl_download):
    assignments = allocate_mirrors(entries, catalogues)
    stop = threading.Event()
    print_lock = threading.Lock()
    issues = {name: [] for name in assignments}
    names = list(assignments)

    def logger(source):
        def write(message, **kwargs):
            with print_lock:
                print(f'[{source}] {message}', **kwargs)
        return write

    def run(source, selected, source_limit=None):
        base = MIRRORS[source][0]
        def fetch(url, dest, size):
            if not url.startswith(MODULE_URL):
                raise ValueError('Unexpected module URL')
            return transfer(base + url[len(MODULE_URL):], dest, size)
        try:
            return download_files(root, selected, checksums, interval=interval, limit=source_limit,
                                  transfer=fetch, logger=logger(source), stop_event=stop,
                                  issues=issues[source])
        except BaseException as error:
            logger(source)(f'ERROR: {error}', flush=True)
            stop.set()
            raise

    print('Source allocations: ' + ', '.join(f'{name} {len(assignments[name]):,}' for name in names), flush=True)
    limits = {name: None for name in names}
    if limit is not None:
        # Trial limit is split across sources; retries may make additional requests.
        limits = {name: limit // len(names) + (i < limit % len(names)) for i, name in enumerate(names)}
    results = {}
    with ThreadPoolExecutor(max_workers=len(names)) as pool:
        futures = {pool.submit(run, name, assignments[name], limits[name]): name for name in names}
        try:
            for future in as_completed(futures):
                results[futures[future]] = future.result()
        except BaseException:
            stop.set()
            raise
    verified = sum(result[0] for result in results.values())
    failed = sum(result[1] for result in results.values())
    # Retry missing or mismatching remote files once on an alternate indexed source.
    if limit is None and len(names) > 1:
        for source in names:
            for alternate in names:
                if alternate == source:
                    continue
                retry = [(path, size) for path, size in issues[source]
                         if catalogues[alternate].get(path) == size]
                if retry:
                    print(f'Retrying {len(retry):,} {source} issues via {alternate}', flush=True)
                    # Preserve the per-host gap across the main and retry phases.
                    if interval > 0:
                        time.sleep(interval)
                    old_count = len(issues[alternate])
                    recovered, _, _ = run(alternate, retry)
                    verified += recovered
                    failed -= recovered
                    # Do not retry these new issues again during this pass.
                    del issues[alternate][old_count:]
    print(f'Total: {verified:,}/{len(entries):,} verified; {failed:,} issues', flush=True)
    return verified, failed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dest', type=Path, default=Path('_modland-work'), help='local work directory')
    parser.add_argument('--interval', type=float, default=MIN_INTERVAL, help='seconds between request starts (minimum 1.1)')
    parser.add_argument('--limit', type=int, help='stop after this many missing files (retries may add requests)')
    parser.add_argument('--exclude', type=Path, help='JSON array of catalogue paths to skip during this pass')
    parser.add_argument('--sources', nargs='+', choices=list(MIRRORS), default=['antarctica', 'modland'],
                        help='HTTPS sources, each with one paced connection (default: antarctica modland)')
    args = parser.parse_args()
    if args.interval < MIN_INTERVAL or not args.interval < float('inf'):
        parser.error('interval must be at least 1.1 seconds')
    if args.limit is not None and args.limit < 1:
        parser.error('limit must be positive')
    if len(set(args.sources)) != len(args.sources):
        parser.error('sources must not be repeated')
    root = args.dest.expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    with (root / 'download.lock').open('w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('Another download is already using this workspace')
        snapshot(CATALOGUE_URL, root / 'allmods.zip')
        snapshot(CHECKSUM_URL, root / 'allmods_md5.zip')
        entries = read_catalogue(root / 'allmods.zip')
        checksums = read_checksums(root / 'allmods_md5.zip', entries)
        if args.exclude:
            excluded = json.loads(args.exclude.read_text())
            if not isinstance(excluded, list) or not all(isinstance(p, str) for p in excluded):
                raise ValueError('Exclude file must be a JSON array of paths')
            excluded = set(excluded)
            entries = [(name, size) for name, size in entries if name not in excluded]
            print(f'Skipping {len(excluded):,} paths assigned to bulk extraction', flush=True)
        free = shutil.disk_usage(root).free
        remaining = required_bytes(root / 'modules', entries)
        if free < remaining + 1024**3:
            raise RuntimeError(f'Not enough free space: need about {remaining:,} bytes plus 1 GiB reserve')
        print(f'Frozen snapshot: {len(entries):,} files, {sum(s for _, s in entries):,} bytes; '
              f'about {remaining:,} bytes remaining; {free:,} bytes free', flush=True)
        catalogues = {}
        for source in args.sources:
            if source == 'modland':
                source_entries = entries
            else:
                source_index = root / f'{source}-allmods.zip'
                snapshot(MIRRORS[source][1], source_index)
                source_entries = read_catalogue(source_index)
            catalogues[source] = dict(source_entries)
        ok, failed = download_mirrors(root / 'modules', entries, checksums, catalogues, args.interval, args.limit)
        return 1 if failed or (args.limit is None and ok != len(entries)) else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print('\nInterrupted; rerun the command to resume.', file=sys.stderr)
        sys.exit(130)
    except (OSError, ValueError, RuntimeError, zipfile.BadZipFile, KeyError) as error:
        print(f'ERROR: {error}', file=sys.stderr, flush=True)
        sys.exit(1)
