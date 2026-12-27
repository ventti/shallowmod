#!/usr/bin/env python3
"""Extract current Modland fingerprints for historical archive fallback."""
import re

HASH = re.compile(r'[0-9a-f]{32}\Z')


def archive_checksums_from_manifest(catalogue, checksums):
    """Record current fingerprints not covered by a verified Mod Archive ID."""
    source=catalogue.get('modarchive')
    modarchive=source.get('records',{}) if isinstance(source,dict) else {}
    if not isinstance(modarchive,dict): modarchive={}
    records={}
    for row in catalogue.get('tracks',[]):
        path,size=row[:2]
        checksum=checksums.get(path)
        if not isinstance(checksum,str) or not HASH.fullmatch(checksum): continue
        match=modarchive.get(path)
        if (isinstance(match,dict) and type(match.get('id')) is int and 0<match['id']<=2**53-1
                and match.get('size')==size and match.get('md5')==checksum):
            continue
        records[path]=checksum
    return {'version':1,'records':records}
