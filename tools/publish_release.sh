#!/usr/bin/env bash
set -euo pipefail

state=${1:?usage: publish_release.sh STATE_DIRECTORY TAG SOURCE_SHA RELEASE_SHA}
tag=${2:?missing release tag}
source_sha=${3:?missing source SHA}
release_sha=${4:?missing release SHA}
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo 'Invalid release tag.' >&2; exit 1; }
[[ "$source_sha" =~ ^[0-9a-f]{40}$ && "$release_sha" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid release SHA.' >&2; exit 1; }
current=$(git ls-remote --exit-code origin refs/heads/main | cut -f1)
if [[ "$current" != "$source_sha" && "$current" != "$release_sha" ]]; then
    echo 'Newer main exists; its build will publish the release.'
    exit 0
fi
# The bundle comes from the tested build, not from a later checkout of main.
git fetch "$state/release.bundle" refs/heads/main:refs/heads/ci-release "refs/tags/$tag:refs/tags/$tag"
[[ "$(git rev-parse ci-release)" == "$release_sha" && "$(git rev-parse "${tag}^{}")" == "$release_sha" ]] || {
    echo 'Prepared release does not match the tested revision.' >&2; exit 1;
}
git checkout -B main ci-release
.release-scripts/release github "$tag" "$state/notes.md"
