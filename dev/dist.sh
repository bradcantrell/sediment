#!/bin/bash
# Build the packages: gather the pages, build into a scratch folder, copy the finished files to dist/.
#   bash dev/dist.sh            (BUILD names the scratch folder, default sediment-desktop-build in the temporary folder)
# The working folders of a build are large, so they stay out of this folder. The finished files
# are written with cat so they take this folder's permissions.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 002
BUILD="${BUILD:-${TMPDIR:-/tmp}/sediment-desktop-build}"
node dev/collect_pages.js
npx electron-builder --linux --win --mac -c.directories.output="$BUILD"
mkdir -p dist
rm -f dist/Sediment-*-mac-*.zip dist/Sediment-*-win-x64.exe dist/Sediment-*-linux-amd64.deb     # one version in dist/: the old files are rebuilt from their commit if ever wanted
V=$(node -p "require('./package.json').version")
for f in "$BUILD"/Sediment-"$V"-mac-arm64.zip "$BUILD"/Sediment-"$V"-mac-x64.zip "$BUILD"/Sediment-"$V"-win-x64.exe "$BUILD"/Sediment-"$V"-linux-amd64.deb; do
  cat "$f" > dist/"$(basename "$f")"
done
( cd dist && sha256sum Sediment-"$V"-* > SHA256SUMS.txt && cat SHA256SUMS.txt )
