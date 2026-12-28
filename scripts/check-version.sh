#!/usr/bin/env bash
# The application version has four manifests that must agree (issue #2,
# item 6's release rule): the backend workspace, the desktop host, the
# Tauri bundle config and the frontend's Settings display. Run in CI on
# every change; the release pipeline derives its tags from the frontend
# value (the single source of truth in version.ts).
set -euo pipefail
cd "$(dirname "$0")/.."

backend=$(grep -m1 '^version = ' backend/Cargo.toml | sed "s/^version = \"\(.*\)\"/\1/")
desktop=$(grep -m1 '^version = ' desktop/src-tauri/Cargo.toml | sed "s/^version = \"\(.*\)\"/\1/")
tauri=$(sed -n 's/.*"version": "\([^"]*\)".*/\1/p' desktop/src-tauri/tauri.conf.json | head -1)
frontend=$(sed -n "s/export const APP_VERSION = '\([^']*\)';/\1/p" frontend/src/app/core/version.ts)

fail=0
for v in "$backend" "$desktop" "$tauri" "$frontend"; do
  [ -n "$v" ] || { echo "check-version: empty version (manifest out of sync?)"; fail=1; }
done
if [ "$backend" != "$desktop" ] || [ "$backend" != "$tauri" ] || [ "$backend" != "$frontend" ]; then
  echo "check-version: versions disagree:"
  echo "  backend/Cargo.toml            $backend"
  echo "  desktop/src-tauri/Cargo.toml  $desktop"
  echo "  tauri.conf.json               $tauri"
  echo "  frontend version.ts           $frontend"
  fail=1
fi
if [ "$fail" -eq 0 ]; then
  echo "check-version: ok — $backend across all four manifests"
fi
exit "$fail"