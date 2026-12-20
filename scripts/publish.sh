#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=${FRONTEND_PATH:-/opt/vibe/frontend}
umask 022
mkdir -p "$root/releases"
npm ci --prefer-offline --no-audit --no-fund
npm run build
for file in index.html onlineconf/index.html main.js service-worker.js; do
    test -s "dist/$file"
done
release=$(mktemp -d "$root/releases/$(git rev-parse --short HEAD).XXXXXXXX")
cp -R dist/. "$release/"
chmod -R u=rwX,go=rX "$release"
ln -s "releases/${release##*/}" "$release.link"
mv -Tf "$release.link" "$root/current"
