#!/bin/bash
# Runs the whole past-paper compression BY ITSELF: no Claude session, no agent and no usage limit is involved. It keeps going while you are away,
# retries if the compressor dies, and when everything is done it writes the report that is audited afterwards.
#
#   start (detached; closing the terminal or hitting a Claude limit does not stop it):
#       setsid nohup bash scripts/tools/compress-papers-detached.sh start > /dev/null 2>&1 &
#   look:     bash scripts/tools/compress-papers-detached.sh status
#   stop:     bash scripts/tools/compress-papers-detached.sh stop        (safe: the next start carries on, finished files are skipped)
#   report only, from what is done so far:   bash scripts/tools/compress-papers-detached.sh report
#
# Steps, in order:  1. compress (compress-papers.mjs run, resumable, up to ATTEMPTS tries)   2. totals (compress-papers.mjs report)
#   3. pdf.js verify of a sample (compress-papers.mjs verify, the same pdf.js the reader uses)   4. an independent check of EVERY output
#   (compress-papers-check.py: page count, page size, rotation, never larger, text)   5. ~/papers-pdf-compressed/REPORT.md (REPORT-interim.md while files remain).
# Settings (environment): WORKERS (default 8), ATTEMPTS (default 6), SAMPLE (default 60), NICE (default 10).
# Reads the owner's PDFs, never changes them. Writes only under ~/papers-pdf-compressed/. Uploads and moves nothing. If the computer sleeps or
# restarts the job stops; `start` again resumes it.
export PATH="$HOME/tools/node/bin:$HOME/papers-work/tools/env-pdf/bin:$PATH"
SITE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ROOT="$HOME/papers-pdf-compressed"; OUT="$ROOT/out"; RES="$ROOT/results.jsonl"
SRC="${PAPERS_SRC_PDF:-/run/media/mclean/New Volume/MY WEBSITE PROJECTS/Mayobe Results Website/public/pdf}"
WORKERS="${WORKERS:-8}"; ATTEMPTS="${ATTEMPTS:-6}"; SAMPLE="${SAMPLE:-60}"; NICE="${NICE:-10}"
STATE="$ROOT/STATUS"; LOG="$ROOT/runner.log"
mkdir -p "$ROOT"
say() { echo "$(date '+%F %T') $*" >> "$LOG"; }
setstate() { { echo "state=$1"; echo "started=${STARTED:-}"; echo "updated=$(date '+%F %T')"; echo "files_total=$(ls "$SRC" | wc -l)"; echo "files_left=$(remaining)"; echo "workers=$WORKERS"; } > "$STATE"; }
remaining() {
  SRC="$SRC" OUT="$OUT" RES="$RES" python3 - <<'PYEOF'
import json, os, glob
src, out, res = os.environ['SRC'], os.environ['OUT'], os.environ['RES']
ids = {os.path.basename(p)[:-4] for p in glob.glob(src + '/*.pdf')}
done = set()
if os.path.exists(res):
    for line in open(res):
        try:
            r = json.loads(line)
        except Exception:
            continue
        s = f"{src}/{r['id']}.pdf"
        if os.path.exists(f"{out}/{r['id']}.pdf") and os.path.exists(s) and os.path.getsize(s) == r['orig']:
            done.add(r['id'])
        else:
            done.discard(r['id'])
print(len(ids - done))
PYEOF
}
stages_after_run() {
  say "totals"; (cd "$SITE" && node scripts/tools/compress-papers.mjs report > "$ROOT/report-numbers.txt" 2>&1)
  say "pdf.js verify of $SAMPLE files"; (cd "$SITE" && node scripts/tools/compress-papers.mjs verify --sample "$SAMPLE" > "$ROOT/verify.log" 2>&1); VERIFY_RC=$?
  say "independent check of every output"; python3 "$SITE/scripts/tools/compress-papers-check.py" --workers 4 > "$ROOT/check-all.log" 2>&1; CHECK_RC=$?
  write_report
}
write_report() {
  local left; left="$(remaining)"; local f="$ROOT/REPORT.md"; [ "$left" != "0" ] && f="$ROOT/REPORT-interim.md"
  {
    echo "# Past-paper PDF compression report"
    echo; echo "- written: $(date '+%F %T') (host $(hostname))"
    echo "- started: ${STARTED:-unknown}   workers: $WORKERS"
    echo "- originals: $SRC (read-only, untouched)   output: $OUT (same file names as the manifest ids)"
    echo "- files in the source: $(ls "$SRC" | wc -l)   still not done: $left"
    [ "$left" != "0" ] && echo "- **INTERIM: the run is not finished, the numbers below are partial**"
    echo "- pdf.js verify exit code: ${VERIFY_RC:-not run}   independent check exit code: ${CHECK_RC:-not run}"
    echo; echo "## Totals (compress-papers.mjs report)"; echo '```'; cat "$ROOT/report-numbers.txt" 2>/dev/null; echo '```'
    echo; echo "## pdf.js verify of a sample (the reader's own pdf.js 6.5.438)"; echo '```'; tail -n 80 "$ROOT/verify.log" 2>/dev/null; echo '```'
    echo; echo "## Independent check of every output (compress-papers-check.py)"; echo '```'; cat "$ROOT/check-all-summary.txt" 2>/dev/null; echo '```'
    if [ -s "$ROOT/check-all.tsv" ]; then echo; echo "Problems (id, what):"; echo '```'; head -n 100 "$ROOT/check-all.tsv"; echo '```'; fi
    echo; echo "## For the audit (what to look at)"
    echo "1. Totals add up: files compressed + kept unchanged = files in the source; before/after MB are the sums of the table rows."
    echo "2. check-all.tsv should be empty. Any line is a file to open by hand: page count, page size, rotation, text or size changed."
    echo "3. The verify log: every line should be OK; look at the lowest SSIM values and open those pages side by side with the original."
    echo "4. Every 'kept unchanged' reason is plausible (not smaller by 3%, gate failed, odd file); count how many and which exams."
    echo "5. Open the 10 largest and 10 most-shrunk outputs in the site's reader (PAPERS_PDF_DIR=$OUT node scripts/serve.mjs 8001) and read a few pages."
    echo "6. Look at the runner log for crashes and retries: $LOG"
  } > "$f"
  say "report written: $f"
}
case "${1:-start}" in
  status)
    cat "$STATE" 2>/dev/null || echo "never started"
    echo "---"; tail -n 3 "$ROOT/progress.log" 2>/dev/null; echo "---"; tail -n 3 "$LOG" 2>/dev/null
    echo "---"; echo "processes: $(pgrep -f '[c]ompress-papers.py run' | wc -l)"; ls "$ROOT"/REPORT*.md 2>/dev/null ;;
  stop)
    [ -f "$ROOT/runner.pid" ] && kill "$(cat "$ROOT/runner.pid")" 2>/dev/null
    pkill -TERM -f '[c]ompress-papers.py run'; sleep 3; STARTED="$(grep '^started=' "$STATE" 2>/dev/null | cut -d= -f2-)"; setstate stopped; say "stopped by hand"; echo "stopped; files left: $(remaining)" ;;
  report)
    STARTED="$(grep '^started=' "$STATE" 2>/dev/null | cut -d= -f2-)"; stages_after_run; echo "written: $(ls -t "$ROOT"/REPORT*.md | head -1)" ;;
  start)
    exec 9> "$ROOT/.runner.lock"; flock -n 9 || { echo "already running (see status)"; exit 1; }
    echo $$ > "$ROOT/runner.pid"; STARTED="$(date '+%F %T')"; say "start: workers $WORKERS, attempts $ATTEMPTS, $(remaining) files to do"
    ION=""; command -v ionice > /dev/null && ION="ionice -c3"
    for attempt in $(seq 1 "$ATTEMPTS"); do
      setstate running; say "attempt $attempt"
      (cd "$SITE" && $ION nice -n "$NICE" node scripts/tools/compress-papers.mjs run --workers "$WORKERS" >> "$LOG" 2>&1)
      [ "$(remaining)" = "0" ] && break
      say "attempt $attempt ended with $(remaining) files left; trying again in 30 s"; sleep 30
    done
    if [ "$(remaining)" = "0" ]; then setstate checking; stages_after_run; setstate done; say "all done"; else setstate incomplete; stages_after_run; say "INCOMPLETE after $ATTEMPTS attempts"; fi ;;
  *) echo "usage: $0 start|status|stop|report"; exit 2 ;;
esac
