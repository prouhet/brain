#!/bin/sh
# Bundles index.ts + engine.ts + bars.ts + tsp.ts into ONE file for deploying (the deploy tool takes at most 64 KB a call).
# Usage: sh build.sh [outfile]   (default /home/claude/paper-deploy/index.ts). Needs: npm i esbuild
set -e
OUT="${1:-/home/claude/paper-deploy/index.ts}"
cd "$(dirname "$0")"
ESB="${ESBUILD:-esbuild}"
"$ESB" index.ts --bundle --format=esm --platform=neutral --external:jsr:* --external:npm:* --target=esnext --legal-comments=none --minify-whitespace --outfile="$OUT"
sha256sum "$OUT"
