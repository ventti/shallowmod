#!/usr/bin/env python3
"""Build a metadata-only Modland catalogue. No module bytes are downloaded."""
import argparse, io, json, ssl, subprocess, time, urllib.error, urllib.request, zipfile
from pathlib import Path

def parse_catalogue(lines):
    entries = {}
    for line in lines:
        size, sep, path = line.rstrip('\r\n').partition('\t')
        if not sep or not size.isdecimal() or not path.startswith('Protracker/') or not path.lower().endswith('.mod'):
            continue
        parts = path.split('/')
        if len(parts) < 3 or any(p in ('', '.', '..') for p in parts):
            continue
        entries[path] = int(size)
    return sorted(entries.items(), key=lambda item: item[0].casefold())

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--zip', help='Use a previously downloaded allmods.zip')
    parser.add_argument('--output', default='data/index.json')
    args = parser.parse_args()
    start = time.monotonic()
    if args.zip:
        source = Path(args.zip).read_bytes()
    else:
        url = 'https://modland.com/allmods.zip'
        try:
            with urllib.request.urlopen(url, timeout=120) as response:
                source = response.read()
        except urllib.error.URLError as error:
            # Some python.org macOS installs lack a configured CA bundle.
            # System curl uses the OS trust store and still verifies TLS.
            if not isinstance(error.reason, ssl.SSLCertVerificationError):
                raise
            source = subprocess.run(['curl', '-fsSL', '--max-time', '120', url], check=True, stdout=subprocess.PIPE).stdout
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        with archive.open('allmods.txt') as raw:
            entries = parse_catalogue(io.TextIOWrapper(raw, encoding='utf-8'))
    if not entries:
        raise SystemExit('No Protracker .mod entries found; index not written')
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({'source':'https://modland.com/allmods.zip', 'tracks':entries}, ensure_ascii=False, separators=(',',':')) + '\n', encoding='utf-8')
    print(f'{len(entries):,} entries, {out.stat().st_size:,} bytes; build wall-clock {time.monotonic()-start:.2f}s')

if __name__ == '__main__': main()
