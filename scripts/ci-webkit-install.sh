#!/usr/bin/env bash
# #3113: puts Playwright's WebKit in ~/playwright-webkit/browsers and installs the system libraries it needs, keeping their
# .deb files in ~/playwright-webkit/debs. ci.yml caches that folder, so a run that finds it downloads neither.
# A damaged file in the cache would be reused: raise v1 in both playwright-webkit keys in ci.yml to clear it.
set -euo pipefail
dir=~/playwright-webkit
mkdir -p "$dir/debs"
sudo cp "$dir"/debs/*.deb /var/cache/apt/archives/ 2>/dev/null || true
PLAYWRIGHT_BROWSERS_PATH="$dir/browsers" npx playwright install --with-deps webkit
cp -n /var/cache/apt/archives/*.deb "$dir/debs/" 2>/dev/null || true
du -sh "$dir"/*
