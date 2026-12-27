#!/usr/bin/env python3
"""Prepare a checksum-validated sample index for an independent static site.

Reuse the deployed index and merge the checked-in seed. Only a scheduled run
with an explicit budget fetches modules; a failed prior-site fetch never deploys
an accidentally older or empty index.
"""
import argparse
import json
from pathlib import Path
import sys
import tempfile

from fetch_modland import curl_download, read_checksums
from refresh_sample_index import load_catalogue, refresh
from sample_index import MAX_JSON, read_index, write_index

PREVIOUS_URL='https://shallowmod.web.app/data/sample-index.json'


def prepare(index, previous_index, checksums, seed, output, limit=0, fetch=curl_download, transfer=curl_download):
    index=Path(index);previous_index=Path(previous_index);output=Path(output)
    if output.resolve() in {index.resolve(),previous_index.resolve(),Path(checksums).resolve(),Path(seed).resolve()}:
        raise ValueError('Output cannot overwrite an input file')
    current=json.loads(index.read_text())
    previous_catalogue=json.loads(previous_index.read_text())
    entries=load_catalogue(index)
    old=dict(load_catalogue(previous_index))
    sums=read_checksums(checksums,entries)
    seed_data=read_index(seed)
    with tempfile.TemporaryDirectory(prefix='shallowmod-previous-samples-') as temp:
        path=Path(temp)/'previous.json'
        ok,status,error=fetch(PREVIOUS_URL,path,MAX_JSON)
        if ok:
            previous=read_index(path)
        elif status==404 and not previous_catalogue.get('sample_index'):
            previous=seed_data
        else:
            raise RuntimeError(f'Could not read the previous sample index (HTTP {status}): {error}')
        result=refresh(previous,dict(entries),sums,old,limit,transfer=transfer,seed=seed_data)
    write_index(result,output)
    current['sample_index']={'version':1}
    index.write_text(json.dumps(current,ensure_ascii=False,separators=(',',':'))+'\n')
    return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--index',required=True)
    parser.add_argument('--previous-index',required=True)
    parser.add_argument('--checksums',required=True)
    parser.add_argument('--seed',required=True)
    parser.add_argument('--output',required=True)
    parser.add_argument('--limit',type=int,default=0)
    args=parser.parse_args()
    prepare(args.index,args.previous_index,args.checksums,args.seed,args.output,args.limit)
    return 0


if __name__=='__main__':
    try:sys.exit(main())
    except (OSError,ValueError,RuntimeError) as error:
        print(f'ERROR: {error}',file=sys.stderr,flush=True);sys.exit(1)
