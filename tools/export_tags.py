#!/usr/bin/env python3
"""Export ShallowMOD curator choices as a static site index, including removals."""
import argparse
import json
import re
from pathlib import Path
from firestore_admin import Firestore, value


def export(documents, previous=None):
    tunes, removed = {}, {}
    for doc in documents:
        fields = doc.get('fields', {})
        path, song, tags = (value(fields.get(k)) for k in ('p', 's', 't'))
        if (not isinstance(path, str) or len(path) > 1000 or not path.startswith('Protracker/')
                or not path.lower().endswith('.mod') or len(path.split('/')) < 3
                or any(part in ('', '.', '..') for part in path.split('/'))
                or type(song) is not int or song != 0 or not isinstance(tags, list)
                or len(tags) > 12 or any(not isinstance(t, str) or not re.fullmatch(r'[a-z0-9-]{1,24}', t) for t in tags)):
            raise ValueError('Invalid tag document; refusing an incomplete export')
        if path in tunes:
            raise ValueError('Duplicate tag document')
        tunes[path] = {'0': tags}
        if 'r' in fields:
            exclusions = value(fields['r'])
            if (not isinstance(exclusions, list) or len(exclusions) > 512
                    or any(not isinstance(t, str) or not re.fullmatch(r'[a-z0-9-]{1,24}', t) for t in exclusions)
                    or set(tags) & set(exclusions)):
                raise ValueError('Invalid tag removals; refusing an incomplete export')
            removed[path] = {'0': exclusions}
    if previous is not None:
        if not isinstance(previous, dict) or previous.get('v') != 1 or not isinstance(previous.get('tunes'), dict):
            raise ValueError('Invalid previous tag index')
        old_removed = previous.get('removed', {})
        if not isinstance(old_removed, dict) or set(old_removed) - set(previous['tunes']):
            raise ValueError('Invalid previous tag removals')
        if set(previous['tunes']) - set(tunes):
            raise ValueError('Previously exported tag documents are missing; refusing an incomplete export')
        if set(old_removed) - set(removed):
            raise ValueError('Previously exported tag removals are missing; refusing an incomplete export')
    return {'v': 1, 'tunes': tunes, 'removed': removed}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', default='_site')
    parser.add_argument('--project', help='Firebase project (default: ShallowMOD)')
    args = parser.parse_args()
    out = Path(args.out) / 'data' / 'tags-index.json'
    previous = json.loads(out.read_text()) if out.exists() else None
    data = export(Firestore(args.project).list('tags'), previous)
    out.parent.mkdir(parents=True, exist_ok=True)
    temp = out.with_suffix('.tmp')
    temp.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':'), sort_keys=True) + '\n')
    temp.replace(out)
    print(f'{out}: {len(data["tunes"])} curator choices')


if __name__ == '__main__':
    main()
