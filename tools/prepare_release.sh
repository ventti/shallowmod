#!/usr/bin/env bash
set -euo pipefail

# Prepare in CI, but publish only after the production deployment succeeds.
state=${1:?usage: prepare_release.sh STATE_DIRECTORY}
: "${GITHUB_OUTPUT:?GITHUB_OUTPUT is required}"
source .release.env
source .release-scripts/lib/version.sh
latest=$(release_latest_stable_tag "${RELEASE_TAG_PREFIX-v}" || true)
if [[ -n "$latest" ]]; then
    if [[ "$(git rev-parse "${latest}^{}")" == "$(git rev-parse HEAD)" ]]; then
        exit 0
    fi
    if ! git merge-base --is-ancestor "$latest" HEAD; then
        # A rerun of a commit already covered by a later release is obsolete.
        if git merge-base --is-ancestor HEAD "$latest"; then
            echo 'This commit is already covered by a later release.'
            exit 0
        fi
        echo "Latest release $latest is not in this branch's history." >&2
        exit 1
    fi
    # Production pushes without a release-worthy type still get a patch.
    bump=$(release_recommended_bump "$latest" || printf '%s\n' patch)
else
    # The first numbered release is deliberately v0.1.0, regardless of old history.
    bump=minor
fi
.release-scripts/release --no-publish "$bump"
tag=$(git describe --tags --exact-match --match 'v[0-9]*')
sha=$(git rev-parse HEAD)
mkdir -p "$state"
git bundle create "$state/release.bundle" refs/heads/main "refs/tags/$tag"
cp ".git/release-notes-$tag.md" "$state/notes.md"
printf 'tag=%s\nsha=%s\n' "$tag" "$sha" >> "$GITHUB_OUTPUT"
