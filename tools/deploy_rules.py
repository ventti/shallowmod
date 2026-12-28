#!/usr/bin/env python3
"""Compile and atomically release the ShallowMOD Firestore rules, if changed."""
import argparse
import difflib
import json
import os
import re
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_rules import ids_in_rules

ROOT = Path(__file__).resolve().parent.parent
API = 'https://firebaserules.googleapis.com/v1'


def request(method, url, token, body=None, quota=None):
    headers = {'Authorization': f'Bearer {token}', 'Content-Type': 'application/json'}
    if quota:
        headers['X-Goog-User-Project'] = quota
    data = json.dumps(body).encode() if body is not None else None
    # The system bundle on macOS works even if a python.org install has no CA setup.
    cafile = '/etc/ssl/cert.pem' if sys.platform == 'darwin' and not os.environ.get('SSL_CERT_FILE') else None
    context = ssl.create_default_context(cafile=cafile)
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, data=data, method=method, headers=headers)
            with urllib.request.urlopen(req, context=context, timeout=60) as res:
                return json.load(res)
        except urllib.error.HTTPError as err:
            if method == 'GET' and err.code == 404:
                return None
            if err.code >= 500 and attempt < 2:
                time.sleep(5 * 2**attempt)
                continue
            raise SystemExit(f'{method} {url}: HTTP {err.code} {err.read().decode(errors="replace")}')
        except urllib.error.URLError as err:
            if attempt < 2:
                time.sleep(5 * 2**attempt)
                continue
            raise SystemExit(f'{method} {url}: {err}')


def deploy(project, token, content, *, quota=None, dry_run=False):
    name = f'projects/{project}/releases/cloud.firestore'
    release = request('GET', f'{API}/{name}', token, quota=quota)
    if release:
        ruleset = request('GET', f'{API}/{release["rulesetName"]}', token, quota=quota)
        if not ruleset:
            raise SystemExit('The currently released ruleset could not be read')
        live = '\n'.join(f['content'] for f in ruleset['source']['files'])
    else:
        live = ''
    old_ids = ids_in_rules(live)
    new_ids = ids_in_rules(content)
    if old_ids is not None and (new_ids is None or set(old_ids) - set(new_ids)):
        raise SystemExit('Refusing to remove tag IDs accepted by the deployed rules')
    if live == content:
        print('Firestore rules are already up to date.')
        return False
    source = {'files': [{'name': 'firestore.rules', 'content': content}]}
    result = request('POST', f'{API}/projects/{project}:test', token, {'source': source}, quota) or {}
    errors = [x for x in result.get('issues', []) if x.get('severity') == 'ERROR']
    if errors:
        raise SystemExit('Firestore rules failed to compile:\n' + '\n'.join(x.get('description', '') for x in errors))
    diff = ''.join(difflib.unified_diff(live.splitlines(True), content.splitlines(True), 'deployed', 'firestore.rules'))
    print(('Dry run: ' if dry_run else '') + 'Firestore rules diff:\n' + diff)
    if dry_run:
        return False
    ruleset = request('POST', f'{API}/projects/{project}/rulesets', token, {'source': source}, quota)
    if release:
        request('PATCH', f'{API}/{name}', token, {'release': {'name': name, 'rulesetName': ruleset['name']}}, quota)
    else:
        request('POST', f'{API}/projects/{project}/releases', token, {'name': name, 'rulesetName': ruleset['name']}, quota)
    print(f'Released {ruleset["name"]}; previous: {release["rulesetName"] if release else "none"}.')
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', required=True, help='Firebase project ID')
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    if not re.fullmatch(r'[a-z][a-z0-9-]{4,28}[a-z0-9]', args.project):
        parser.error('Invalid Firebase project ID')
    token = os.environ.get('GOOGLE_OAUTH_ACCESS_TOKEN')
    quota = None
    if not token:
        token = subprocess.run(['gcloud', 'auth', 'print-access-token'], check=True, capture_output=True, text=True).stdout.strip()
        quota = args.project
    content = (ROOT / 'firestore.rules').read_text(encoding='utf-8')
    changed = deploy(args.project, token, content, quota=quota, dry_run=args.dry_run)
    if os.environ.get('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as f:
            f.write(f'changed={str(changed).lower()}\n')


if __name__ == '__main__':
    main()
