#!/usr/bin/env bash
# The whole retyped-papers pipeline, in order (docs/past-papers-publishing.md). Resumable: every step skips what is already done.
# Needs Node (~/tools/node/bin), Chromium (~/.cache/ms-playwright), Python 3. Writes only inside ~/papers-site and this repository's generated files.
# It never touches the owner's papers project except to READ it, and it never uploads or pushes anything.
#
#   bash scripts/tools/papers-pipeline.sh [compress|stamp|manifest|build|all]     (default: all)
#
#   compress  retyped PDFs (src/retyped)  ->  compressed pristine files (data/retyped)           [about 1 hour; gates: text layer identical, SSIM >= 0.985]
#   stamp     compressed pristine         ->  dist/pdf/<hash>.pdf (watermark + QR to the paper's own page) and dist/view/<hash>.mbv (patch)  [about 35 min]
#   manifest  stamped.json + facts.json   ->  content/papers-manifest.json, dist/registry.json
#   build     node scripts/build.mjs and the papers tests
set -euo pipefail
export PATH="$HOME/tools/node/bin:$PATH"
export PLAYWRIGHT_BROWSERS_PATH="$HOME/.cache/ms-playwright"
SITE="${PAPERS_SITE:-$HOME/papers-site}"
OWNER="${PAPERS_OWNER:-/run/media/mclean/New Volume/MY WEBSITE PROJECTS/Mayobe Results Website}"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
step="${1:-all}"

compress() {
  echo "== compress (about 1 hour for 1,759 files on 20 cores; gates: pdf.js text identical, every page SSIM >= 0.985, fonts and structure identical)"
  local PY="$HOME/papers-work/tools/env-pdf/bin/python" T="$SITE/tools/compress"
  mkdir -p "$SITE/compress-src" "$SITE/compressed"
  : > "$SITE/compress-ids.txt"
  for d in "$SITE"/src/retyped/*/; do
    id="$(basename "$d")"
    ln -sfn "$d$id.pdf" "$SITE/compress-src/$id.pdf"
    echo "$id" >> "$SITE/compress-ids.txt"
  done
  MBC_FIXEDQ=1 "$PY" "$T/driver.py" "$SITE/compress-src" "$SITE/compressed" "$SITE/compress-ids.txt" final 18 8
  # the stamper reads data/retyped/<id>/<id>.pdf: put the compressed files there (the clean originals stay in src/)
  mkdir -p "$SITE/data/retyped"
  cp "$SITE/src/retyped/published.json" "$SITE/data/retyped/published.json"
  while read -r id; do mkdir -p "$SITE/data/retyped/$id"; cp "$SITE/compressed/$id.pdf" "$SITE/data/retyped/$id/$id.pdf"; done < "$SITE/compress-ids.txt"
}
stamp() {
  echo "== stamp"
  mkdir -p "$SITE/dist/pdf" "$SITE/dist/view"
  (cd "$OWNER" && STAMP_CONFIG="$SITE/stamp.config.json" PAPERS_DATA="$SITE/data" PAPERS_PDF_DIR="$SITE/dist/pdf" PAPERS_VIEW_DIR="$SITE/dist/view" node scripts/stamp-papers.js)
}
manifest() {
  echo "== manifest and registry"
  (cd "$REPO" && PAPERS_SITE="$SITE" node scripts/papers-manifest.mjs && PAPERS_SITE="$SITE" node scripts/tools/papers-registry.mjs && node scripts/tools/papers-excerpts.mjs)
}
build() {
  echo "== build and tests"
  (cd "$REPO" && node scripts/build.mjs && node --no-warnings --test scripts/tests/papers.test.mjs scripts/tests/papers-pages.test.mjs scripts/tests/papers-search.test.mjs scripts/tests/papers-reader.test.mjs scripts/tests/papers-worker.test.mjs)
}
case "$step" in
  compress) compress ;; stamp) stamp ;; manifest) manifest ;; build) build ;;
  all) compress; stamp; manifest; build ;;
  *) echo "usage: $0 [compress|stamp|manifest|build|all]"; exit 2 ;;
esac
