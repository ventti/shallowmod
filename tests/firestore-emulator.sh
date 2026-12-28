#!/usr/bin/env bash
# Run the browser flow and access-rule checks on a local demo project.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d "${TMPDIR:-/tmp}/shallowmod-firestore.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
cp "$ROOT/firestore.rules" "$TMP/firestore.rules"
cat > "$TMP/firebase.json" <<'JSON'
{"firestore":{"rules":"firestore.rules"},"emulators":{"firestore":{"host":"127.0.0.1","port":8089},"ui":{"enabled":false},"singleProjectMode":true}}
JSON
export SHALLOWMOD_ROOT="$ROOT"
cd "$TMP"
firebase emulators:exec --project demo-shallowmod --only firestore --config firebase.json 'cd "$SHALLOWMOD_ROOT" && SHALLOWMOD_EMULATOR=http://127.0.0.1:8089 npm run test:sync-browser && SHALLOWMOD_EMULATOR=http://127.0.0.1:8089 node tests/tags-rules.mjs'
