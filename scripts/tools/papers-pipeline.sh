#!/usr/bin/env bash
# The whole retyped-papers pipeline, in order (docs/past-papers-publishing.md). Resumable: every step skips what is already done.
# Needs Node (~/tools/node/bin), Chromium (~/.cache/ms-playwright), Python 3. Writes only inside ~/papers-site and this repository's generated files.
# It never touches the owner's papers project except to READ it, and it never uploads or pushes anything.
#
#   bash scripts/tools/papers-pipeline.sh [sync|compress|stamp|manifest|build|all]     (default: all)
#
#   sync      the owner's published solutions (data/papers/solved, checker said PASS) are copied to src/solved: his own files only, a file that names
#             TETEA or Maktaba anywhere stops the run
#   compress  retyped papers and solutions (src/retyped, src/solved) -> compressed clean files (data/retyped, data/solved); a file whose source has not
#             changed is skipped, so files that are already on the host never change  [gates: text layer identical, SSIM >= 0.985]
#   stamp     compressed clean files      ->  dist/pdf/<hash>.pdf (watermark + QR to the page of that exam, subject and year; a solution has the same
#             address as its paper) and dist/view/<hash>.mbv (patch)
#   manifest  stamped.json + facts.json   ->  content/papers-manifest.json, dist/registry.json
#   build     node scripts/build.mjs and the papers tests
set -euo pipefail
export PATH="$HOME/tools/node/bin:$PATH"
export PLAYWRIGHT_BROWSERS_PATH="$HOME/.cache/ms-playwright"
SITE="${PAPERS_SITE:-$HOME/papers-site}"
OWNER="${PAPERS_OWNER:-/run/media/mclean/New Volume/MY WEBSITE PROJECTS/Mayobe Results Website}"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
step="${1:-all}"

# held_out <published.json> <out>: the list without the solutions of content/papers-solutions-hold.json (used by sync and again right before stamping)
held_out() {
  python3 - "$1" "$REPO/content/papers-solutions-hold.json" "$2" <<'PY'
import json, os, sys
src, hold = json.load(open(sys.argv[1])), json.load(open(sys.argv[2]))['hold']
src['docs'] = {k: v for k, v in src['docs'].items() if k not in hold}
json.dump(src, open(sys.argv[3] + '.tmp', 'w'), indent=1); os.replace(sys.argv[3] + '.tmp', sys.argv[3]); print(f"{len(src['docs'])} solutions to publish, {len(hold)} held back")
PY
}
sync() {
  echo "== sync the owner's own solutions (read only on his side)"
  local FROM="$OWNER/data/papers/solved" TO="$SITE/src/solved" BIN="$HOME/papers-work/tools/env-pdf/bin" n=0 id
  mkdir -p "$TO"
  python3 -c 'import json,sys; print("\n".join(json.load(open(sys.argv[1]))["docs"]))' "$FROM/published.json" > "$SITE/solved-ids.txt"
  while read -r id; do
    [[ "$id" =~ ^[a-z0-9]+(-[a-z0-9]+)*-solution$ ]] || { echo "bad solution id: $id"; exit 1; }
    head -1 "$FROM/$id/VERIFY.md" | grep -q '^VERDICT: PASS' || { echo "$id: listed, but its check does not say PASS"; exit 1; }
    if ! cmp -s "$FROM/$id/$id.pdf" "$TO/$id/$id.pdf"; then
      # into a file first: `| grep -q` under pipefail stops at the first hit and would report the hit as "nothing found"; set -e stops here when a tool fails
      "$BIN/pdftotext" -q "$FROM/$id/$id.pdf" "$SITE/scan.txt"; "$BIN/pdfinfo" "$FROM/$id/$id.pdf" >> "$SITE/scan.txt"; strings -n 5 "$FROM/$id/$id.pdf" >> "$SITE/scan.txt"
      if grep -qaiE 'tetea|maktaba\.' "$SITE/scan.txt"; then echo "$id: names TETEA or Maktaba, not taken"; exit 1; fi
      mkdir -p "$TO/$id"; cp "$FROM/$id/$id.pdf" "$TO/$id/$id.pdf"; n=$((n + 1))
    fi
  done < "$SITE/solved-ids.txt"
  # the ones held back (content/papers-solutions-hold.json, each with its reason) are left out of the list the stamper and the manifest read
  held_out "$FROM/published.json" "$TO/published.json"
  echo "$(wc -l < "$SITE/solved-ids.txt") solutions passed the owner's check, $n copied now"
}
# compress_set <retyped|solved>: only the files that are new or whose source changed (compressed-src.tsv remembers the source of every finished file)
compress_set() {
  local set="$1" PY="$HOME/papers-work/tools/env-pdf/bin/python" T="$SITE/tools/compress" STATE="$SITE/compressed-src.tsv" ids="$SITE/compress-ids-$1.txt" id sum was part
  [ -d "$SITE/src/$set" ] || return 0
  mkdir -p "$SITE/compress-src" "$SITE/compressed" "$SITE/data/$set"; touch "$STATE"; : > "$ids"
  for d in "$SITE/src/$set"/*/; do
    id="$(basename "$d")"; sum="$(sha256sum "$d$id.pdf" | cut -c1-64)"; was="$(awk -v i="$id" '$1==i{s=$2} END{print s}' "$STATE")"
    if [ -f "$SITE/compressed/$id.pdf" ] && [ "$was" = "$sum" ]; then continue; fi
    ln -sfn "$d$id.pdf" "$SITE/compress-src/$id.pdf"; echo "$id" >> "$ids"
  done
  echo "$set: $(wc -l < "$ids") to compress"
  # in chunks, each remembered when it is finished, so a run that is stopped goes on from the last finished chunk
  rm -f "$ids".part-*; [ -s "$ids" ] && split -l 192 -d "$ids" "$ids.part-"
  for part in "$ids".part-*; do
    [ -f "$part" ] || continue
    MBC_FIXEDQ=1 "$PY" "$T/driver.py" "$SITE/compress-src" "$SITE/compressed" "$part" "final-$set-${part##*-}" "${PAPERS_WORKERS:-16}" "${PAPERS_SHARDS:-6}"
    while read -r id; do printf '%s\t%s\n' "$id" "$(sha256sum "$SITE/src/$set/$id/$id.pdf" | cut -c1-64)" >> "$STATE"; done < "$part"
  done
  # the stamper reads data/<set>/<id>/<id>.pdf: put the compressed files there (the clean originals stay in src/)
  cp "$SITE/src/$set/published.json" "$SITE/data/$set/published.json"
  for d in "$SITE/src/$set"/*/; do id="$(basename "$d")"; cmp -s "$SITE/compressed/$id.pdf" "$SITE/data/$set/$id/$id.pdf" || { mkdir -p "$SITE/data/$set/$id"; cp "$SITE/compressed/$id.pdf" "$SITE/data/$set/$id/$id.pdf"; }; done
}
compress() {
  echo "== compress (gates: pdf.js text identical, every page SSIM >= 0.985, fonts and structure identical)"
  compress_set retyped
  compress_set solved
}
stamp_run() { (cd "$OWNER" && STAMP_CONFIG="$SITE/stamp.config.json" PAPERS_DATA="$1" PAPERS_PDF_DIR="$SITE/dist/pdf" PAPERS_VIEW_DIR="$SITE/dist/view" node scripts/stamp-papers.js "${@:2}"); }
# Papers first, one process. Solutions run one process per exam: each has its own copy of stamped.json (one file cannot be written by several processes),
# and the solution records are joined into data/stamped.json when every process has finished without an error.
stamp() {
  echo "== stamp"
  mkdir -p "$SITE/dist/pdf" "$SITE/dist/view" "$SITE/logs"
  stamp_run "$SITE/data" --kind paper
  [ -f "$SITE/data/solved/published.json" ] || return 0
  held_out "$SITE/data/solved/published.json" "$SITE/data/solved/published.json"
  local lv sh pids=() ok=1
  for lv in acsee csee ftna psle dsee gatce dtee; do
    sh="$SITE/shards/$lv"; mkdir -p "$sh"
    for f in catalog.json processed.json excluded.json retyped solved; do ln -sfn "$SITE/data/$f" "$sh/$f"; done
    cp "$SITE/data/stamped.json" "$sh/stamped.json"
    stamp_run "$sh" --kind solution --level "$lv" > "$SITE/logs/stamp-$lv.log" 2>&1 & pids+=("$!")
  done
  for p in "${pids[@]}"; do wait "$p" || ok=0; done
  tail -n 3 "$SITE"/logs/stamp-*.log
  [ "$ok" = 1 ] || { echo "a stamping process failed (see $SITE/logs); nothing was joined"; exit 1; }
  python3 - "$SITE" <<'PY'
import json, os, sys
site = sys.argv[1]; main = f'{site}/data/stamped.json'
out = json.load(open(main)); before = {k: v for k, v in out['docs'].items() if not k.split(':')[0].endswith('-solution')}
out['docs'] = dict(before); out['failed'] = {k: v for k, v in (out.get('failed') or {}).items() if not k.split(':')[0].endswith('-solution')}; retired = set(out.get('retired') or [])
for lv in ['acsee', 'csee', 'ftna', 'psle', 'dsee', 'gatce', 'dtee']:
    s = json.load(open(f'{site}/shards/{lv}/stamped.json')); mine = lambda k: k.startswith(lv + '-') and k.split(':')[0].endswith('-solution')
    out['docs'].update({k: v for k, v in s['docs'].items() if mine(k)}); out['failed'].update({k: v for k, v in (s.get('failed') or {}).items() if mine(k)}); retired |= set(s.get('retired') or [])
out['retired'] = sorted(retired)
json.dump(out, open(main + '.tmp', 'w'), indent=1); os.replace(main + '.tmp', main)
print(f"joined: {len(before)} papers, {len(out['docs']) - len(before)} solutions, {len(out['failed'])} failed")
want = json.load(open(f'{site}/data/solved/published.json'))['docs']; missing = [k for k in want if f'{k}:served' not in out['docs']]
if missing or out['failed']: sys.exit(f"NOT COMPLETE: {len(missing)} solutions not stamped {missing[:10]}, failed {list(out['failed'])[:10]}")
PY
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
  sync) sync ;; compress) compress ;; stamp) stamp ;; manifest) manifest ;; build) build ;;
  all) sync; compress; stamp; manifest; build ;;
  *) echo "usage: $0 [sync|compress|stamp|manifest|build|all]"; exit 2 ;;
esac
