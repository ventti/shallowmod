#!/usr/bin/env python3
"""Refresh a static sample index with a small, paced daily MOD-download budget.

Existing records are retained only when the current Modland checksum agrees.
This runs at build time, never in a listener's browser, and uses no Firestore.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import time
from urllib.parse import quote

from fetch_modland import MODULE_URL, MIN_INTERVAL, curl_download, read_checksums
from mod_metadata import MAX_SIZE, Unsupported, parse_mod
from sample_index import FORMAT, read_index, validate_index, write_index

MAX_REQUESTS = 25


def checked_previous(previous):
    """Validate the old structure independently of a changed catalogue."""
    if not isinstance(previous,dict) or not isinstance(previous.get('songs'),list) or not isinstance(previous.get('skipped'),list):
        raise ValueError('Invalid previous sample index')
    rows = previous['songs'] + previous['skipped']
    if any(not isinstance(row,list) or len(row) not in (4,5,6) for row in rows):
        raise ValueError('Invalid previous sample row')
    try:
        catalogue = {row[0]:row[1] for row in rows}
        sums = {row[0]:row[2] for row in rows}
    except (TypeError,IndexError):
        raise ValueError('Invalid previous sample row')
    validate_index(previous,catalogue,sums,allow_partial=True,require_coverage=False)


def refresh(previous, catalogue, checksums, previous_catalogue=None, limit=0,
            transfer=curl_download, sleeper=time.sleep, clock=time.monotonic, seed=None):
    """Reuse matching rows, then index at most limit missing or changed files."""
    if not isinstance(limit,int) or not 0 <= limit <= MAX_REQUESTS:
        raise ValueError(f'Limit must be between 0 and {MAX_REQUESTS}')
    snapshots = [previous] if seed is None else [seed,previous]
    for snapshot in snapshots: checked_previous(snapshot)
    if set(catalogue) != set(checksums): raise ValueError('Catalogue and checksum paths differ')
    retained={}
    changed=set()
    for snapshot in snapshots:
        old_hashes=snapshot['hashes']
        for row in snapshot['songs']:
            path,size,md5,message,refs=row[:5]
            if catalogue.get(path)==size and checksums.get(path)==md5:
                # Version 1 has no per-slot information. Keep it searchable,
                # but never let it overwrite a more detailed version 2 seed.
                slots=None if len(row)==5 or row[5] is None else [
                    value if i%3!=1 else old_hashes[value] for i,value in enumerate(row[5])]
                candidate=[path,size,md5,message,[old_hashes[i] for i in refs],slots]
                existing=retained.get(path)
                if not existing or len(existing)==4 or existing[5] is None or slots is not None:
                    retained[path]=candidate
            elif path in catalogue: changed.add(path)
        for row in snapshot['skipped']:
            path,size,md5,status=row
            if catalogue.get(path)==size and checksums.get(path)==md5:
                # Never replace a successfully parsed record with a skipped one.
                if path not in retained or len(retained[path])==4: retained[path]=list(row)
            elif path in catalogue: changed.add(path)
    old=previous_catalogue if previous_catalogue is not None else catalogue
    missing=[path for path in catalogue if path not in retained]
    # Remember unprocessed additions across deployments. Move attempted failures
    # to the back, so a permanently unavailable file cannot block the queue.
    newly=sorted(path for path in missing if path in changed or old.get(path)!=catalogue[path])
    priority=list(dict.fromkeys(newly+[path for path in previous.get('priority',[]) if path in catalogue and path not in retained]))
    order={path:i for i,path in enumerate(priority)}
    deferred=[path for path,md5 in previous.get('deferred',[]) if path in catalogue and path not in retained and checksums[path]==md5]
    deferred_order={path:i for i,path in enumerate(deferred)}
    missing.sort(key=lambda path:(2,deferred_order[path]) if path in deferred_order else ((0,order[path]) if path in order else (1,path)))
    legacy=[path for path,row in retained.items() if len(row)==6 and row[5] is None]
    upgrade_deferred=[path for path,md5 in previous.get('upgrade_deferred',[]) if path in legacy and checksums[path]==md5]
    upgrade_order={path:i for i,path in enumerate(upgrade_deferred)}
    legacy.sort(key=lambda path:(1,upgrade_order[path]) if path in upgrade_order else (0,path))
    requests=0
    attempted=[]
    failed=[]
    next_request=0.0
    with tempfile.TemporaryDirectory(prefix='shallowmod-samples-') as temp:
        target=Path(temp)/'module.part'
        for path in missing+legacy:
            size,md5=catalogue[path],checksums[path]
            if size > MAX_SIZE or size < 1084:
                # Existing legacy metadata must not be discarded merely by an
                # attempted slot upgrade, especially when the budget is zero.
                if path not in retained: retained[path]=[path,size,md5,'unsupported']
                continue
            if requests >= limit: continue
            delay=next_request-clock()
            if delay>0:sleeper(delay)
            next_request=clock()+MIN_INTERVAL
            requests+=1
            attempted.append(path)
            ok,status,error=transfer(MODULE_URL+quote(path,safe='/'),target,size)
            if not ok:
                target.unlink(missing_ok=True)
                if status not in (404,410):
                    raise RuntimeError(f'Modland returned HTTP {status}; stopped to avoid further load ({error})')
                print(f'Unavailable HTTP {status}: {path}',flush=True)
                failed.append(path)
                continue
            try:
                data=target.read_bytes()
            finally:
                target.unlink(missing_ok=True)
            if len(data)!=size or hashlib.md5(data).hexdigest()!=md5:
                print(f'Size or checksum mismatch (not indexed): {path}',flush=True)
                failed.append(path)
                continue
            try:
                result=parse_mod(data)
            except Unsupported:
                retained[path]=[path,size,md5,'unsupported'];continue
            except ValueError:
                retained[path]=[path,size,md5,'invalid'];continue
            message='\n'.join(slot[1] for slot in result['samples'])
            digests=sorted({slot[-1].hex() for slot in result['samples'] if slot[-1] is not None})
            slots=[]
            for slot in result['samples']:
                if slot[-1] is not None: slots.extend((slot[0]-1,slot[-1].hex(),slot[2]))
            retained[path]=[path,size,md5,message,digests,slots]
    hashes=[]; ids={}; songs=[]; skipped=[]; coverage={}
    for path,row in sorted(retained.items()):
        if len(row)==4:
            skipped.append(row);status=row[3]
        else:
            refs=[]
            for digest in row[4]:
                if digest not in ids:ids[digest]=len(hashes);hashes.append(digest)
                refs.append(ids[digest])
            slots=None if row[5] is None else [value if i%3!=1 else ids[value] for i,value in enumerate(row[5])]
            songs.append([*row[:4],refs,slots]);status='parsed'
        coverage[status]=coverage.get(status,0)+1
    pending=len(catalogue)-len(retained)
    if pending:coverage['missing']=pending
    attempted_set=set(attempted)
    queued=[path for path in priority if path not in retained and path not in attempted_set]
    queued.extend(path for path in attempted if path in order and path not in retained)
    retry=[path for path in deferred if path not in retained and path not in attempted_set]
    retry.extend(path for path in failed if path not in retained)
    remaining_legacy={path for path,row in retained.items() if len(row)==6 and row[5] is None}
    upgrades=[path for path in upgrade_deferred if path in remaining_legacy and path not in attempted_set]
    upgrades.extend(path for path in failed if path in remaining_legacy)
    result={'version':2,'format':FORMAT,'catalogue_sha256':None,'coverage':coverage,
            'hashes':hashes,'songs':songs,'skipped':skipped,'priority':queued,
            'deferred':[[path,checksums[path]] for path in retry],
            'upgrade_deferred':[[path,checksums[path]] for path in upgrades]}
    validate_index(result,catalogue,checksums,allow_partial=True)
    print(f'Sample refresh: {requests} requests; coverage {coverage}',flush=True)
    return result


def load_catalogue(path):
    data=json.loads(Path(path).read_text())
    if not isinstance(data,dict) or data.get('source')!='https://modland.com/allmods.zip' or not isinstance(data.get('tracks'),list):
        raise ValueError('Invalid Modland catalogue')
    entries=[];seen=set()
    for row in data['tracks']:
        if not isinstance(row,list) or len(row)<2:raise ValueError('Invalid catalogue row')
        path,size=row[:2]
        if (not isinstance(path,str) or not path.startswith('Protracker/') or not path.lower().endswith('.mod')
                or len(path.split('/'))<3 or any(p in ('','.','..') for p in path.split('/'))
                or '\\' in path or any(ord(c)<32 for c in path) or path in seen
                or not isinstance(size,int) or isinstance(size,bool) or size<0):
            raise ValueError(f'Invalid catalogue path: {path!r}')
        seen.add(path);entries.append((path,size))
    return entries


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--previous',required=True,help='Previous complete or explicitly partial static index')
    parser.add_argument('--seed',help='Optional additional local seed; matching new rows are merged')
    parser.add_argument('--catalogue',required=True,help='Current site catalogue JSON')
    parser.add_argument('--previous-catalogue',help='Last deployed site catalogue; prioritize additions')
    parser.add_argument('--checksums',required=True,help='Current Modland checksum ZIP')
    parser.add_argument('--output',required=True,help='Output JSON or .json.gz')
    parser.add_argument('--limit',type=int,default=0,help=f'At most {MAX_REQUESTS} MOD requests (default: 0)')
    args=parser.parse_args()
    previous=read_index(args.previous)
    entries=load_catalogue(args.catalogue)
    old=dict(load_catalogue(args.previous_catalogue)) if args.previous_catalogue else None
    seed=read_index(args.seed) if args.seed else None
    result=refresh(previous,dict(entries),read_checksums(args.checksums,entries),old,args.limit,seed=seed)
    write_index(result,args.output)
    return 0


if __name__=='__main__':
    try:sys.exit(main())
    except (OSError,ValueError,RuntimeError) as e:
        print(f'ERROR: {e}',file=sys.stderr,flush=True);sys.exit(1)
