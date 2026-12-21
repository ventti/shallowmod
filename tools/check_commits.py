#!/usr/bin/env python3
"""Check Conventional Commit subjects locally and in pull requests."""
import argparse
import re
import subprocess
import sys
from pathlib import Path

# Only the first line is checked; bodies and trailers remain unrestricted.
PATTERN = r'^[a-z][a-z0-9-]*(\([^\r\n()]+\))?!?: [^ \t\r\n][^\r\n]*'
SUBJECT = re.compile(PATTERN)
SHA = re.compile(r'[0-9a-f]{40}')
# PR #3 landed with a generated merge subject. Preserve the published history.
LEGACY_MERGE_COMMIT = '1b59e262ede4795274a417dc2a97e6cc0c183a10'


def valid(message):
    return bool(SUBJECT.match(message))


def check(label, message):
    if valid(message):
        return True
    first_line = message.splitlines()[0] if message else ''
    print(f'{label}: invalid Conventional Commit subject {first_line!r}', file=sys.stderr)
    print('Use type(scope): description, for example feat(player): add seeking', file=sys.stderr)
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--file', type=Path, help='Git commit message file')
    group.add_argument('--range', nargs=2, metavar=('BASE', 'HEAD'), help='Commit range (full Git SHAs)')
    group.add_argument('--subject', help='Pull request title')
    args = parser.parse_args()
    if args.file:
        return 0 if check('Commit', args.file.read_text(encoding='utf-8')) else 1
    if args.subject is not None:
        return 0 if check('Pull request', args.subject) else 1
    base, head = args.range
    if not SHA.fullmatch(base) or not SHA.fullmatch(head):
        parser.error('range endpoints must be full lowercase Git SHAs')
    if base == '0' * 40:
        parser.error('cannot check a new branch without a base commit')
    commits = subprocess.check_output(['git', 'rev-list', '--reverse', f'{base}..{head}'], text=True).splitlines()
    success = True
    for commit in commits:
        if commit == LEGACY_MERGE_COMMIT:
            continue
        message = subprocess.check_output(['git', 'show', '-s', '--format=%B', commit], text=True)
        if not check(commit[:12], message):
            success = False
    return 0 if success else 1


if __name__ == '__main__':
    sys.exit(main())
