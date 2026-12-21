#!/usr/bin/env bash
set -euo pipefail

# Enforce all unreleased commits, including on scheduled/manual deployments.
source .release.env
source .release-scripts/lib/version.sh
head=$(git rev-parse --verify "${1:-HEAD}^{commit}")
latest=$(release_latest_stable_tag "${RELEASE_TAG_PREFIX-v}" || true)
base=${latest:-${COMMIT_POLICY_BASE:?missing initial commit-policy baseline}}
base=$(git rev-parse --verify "${base}^{commit}")
if ! git merge-base --is-ancestor "$base" "$head"; then
    if git merge-base --is-ancestor "$head" "$base"; then
        echo 'This older commit is already covered by a release.'
        exit 0
    fi
    echo 'Commit-policy baseline is not in this branch history.' >&2
    exit 1
fi
python3 tools/check_commits.py --range "$base" "$head"
