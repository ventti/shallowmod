"""Create independently versioned static chunks for the client sample database."""
import hashlib
import json


def json_bytes(data):
    return json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def bucket(path):
    value = 2166136261
    for byte in path.encode('utf-8'):
        value = ((value ^ byte) * 16777619) & 0xffffffff
    return f'{value & 255:02x}'


def make_chunks(data, full_bytes):
    """The input has already passed sample_index.validate_index."""
    chunks, dictionaries = {}, {}
    for row in data['songs']:
        key = bucket(row[0])
        if key not in chunks:
            chunks[key] = {'version': 2, 'format': 'shallowmod-sample-index',
                           'coverage': {'parsed': 0}, 'hashes': [], 'songs': []}
            dictionaries[key] = {}
        chunk, ids = chunks[key], dictionaries[key]
        refs = []
        for ref in row[4]:
            digest = data['hashes'][ref]
            if digest not in ids:
                ids[digest] = len(chunk['hashes'])
                chunk['hashes'].append(digest)
            refs.append(ids[digest])
        slots = None if len(row) == 5 or row[5] is None else [
            ids[data['hashes'][value]] if i % 3 == 1 else value for i, value in enumerate(row[5])]
        chunk['songs'].append([*row[:4], refs, slots])
        chunk['coverage']['parsed'] += 1
    files, revisions = {}, {}
    for key, chunk in sorted(chunks.items()):
        content = json_bytes(chunk)
        digest = hashlib.sha256(content).hexdigest()
        revisions[key] = digest
        files[f'{key}-{digest}.json'] = content
    manifest = {'version': 1, 'format': 'shallowmod-sample-manifest',
                'full': hashlib.sha256(full_bytes).hexdigest(),
                'coverage': data['coverage'], 'shards': revisions}
    return manifest, files


def make_label_chunks(data):
    """Produce a separate label-only snapshot and stable incremental chunks."""
    labels = {'version': 1, 'format': 'shallowmod-sample-label-index',
              'coverage': data['coverage'], 'songs': [[row[0], row[3]] for row in data['songs']]}
    full = json_bytes(labels)
    chunks = {}
    for row in labels['songs']:
        key = bucket(row[0])
        if key not in chunks:
            chunks[key] = {'version': 1, 'format': 'shallowmod-sample-label-index',
                           'coverage': {'parsed': 0}, 'songs': []}
        chunks[key]['songs'].append(row)
        chunks[key]['coverage']['parsed'] += 1
    files, revisions = {}, {}
    for key, chunk in sorted(chunks.items()):
        content = json_bytes(chunk)
        digest = hashlib.sha256(content).hexdigest()
        revisions[key] = digest
        files[f'{key}-{digest}.json'] = content
    manifest = {'version': 1, 'format': 'shallowmod-sample-label-manifest',
                'full': hashlib.sha256(full).hexdigest(),
                'coverage': data['coverage'], 'shards': revisions}
    return full, manifest, files
