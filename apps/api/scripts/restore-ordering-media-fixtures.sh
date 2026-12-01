#!/usr/bin/env bash
# Copy committed fixtures into the live ordering-media dir (local or ORDERING_MEDIA_DIR).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/fixtures/ordering-media"
DEST="${ORDERING_MEDIA_DIR:-$ROOT/data/ordering-media}"
mkdir -p "$DEST"
cp -f "$SRC"/* "$DEST"/
echo "Restored $(ls "$SRC" | wc -l | tr -d ' ') file(s) into $DEST"
ls -la "$DEST"
