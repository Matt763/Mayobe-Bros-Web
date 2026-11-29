#!/usr/bin/env python3
"""Independent check of EVERY compressed past-paper PDF (it does not trust the compressor's own gate).

For each id in results.jsonl whose file exists in out/ it compares the output with the original (read-only) and writes one line per
problem to <root>/check-all.tsv and a summary to <root>/check-all-summary.txt:
  - the output does not open, or is encrypted / has no pages
  - a different number of pages, a different page size (more than 0.5 pt) or a different rotation
  - the output is LARGER than the original (a kept original must be byte-identical in size)
  - text: the number of characters on the first 3 pages differs by more than 2% (retyped papers carry real text)
It reads PDFs only; nothing is written next to them. Run:  python3 compress-papers-check.py [--root DIR] [--src DIR] [--workers 4]
"""
import argparse, json, os, sys, time
from multiprocessing import Pool
from pathlib import Path

import pymupdf

pymupdf.TOOLS.mupdf_display_errors(False)


def pages_of(path):
    d = pymupdf.open(path)
    if d.needs_pass or d.is_encrypted:
        return None, 'encrypted'
    n = len(d)
    if n == 0:
        return None, 'no pages'
    sizes = [(round(p.rect.width * 2) / 2, round(p.rect.height * 2) / 2, p.rotation) for p in d]
    text = sum(len(d[i].get_text()) for i in range(min(3, n)))
    return (n, sizes, text), ''


def check(args):
    pid, src, out, orig = args
    problems = []
    if os.path.exists(src) and os.path.getsize(src) != orig:
        return pid, [f'SOURCE CHANGED after it was compressed ({orig} -> {os.path.getsize(src)} bytes): compress it again']
    try:
        a, ea = pages_of(src)
    except Exception as e:  # an original that does not open is not our fault, but say so
        return pid, [f'original does not open: {str(e)[:80]}']
    try:
        b, eb = pages_of(out)
    except Exception as e:
        return pid, [f'OUTPUT DOES NOT OPEN: {str(e)[:80]}']
    if eb:
        problems.append(f'output {eb}')
    if a is None or b is None:
        return pid, problems
    if a[0] != b[0]:
        problems.append(f'pages {a[0]} -> {b[0]}')
    else:
        bad = [i + 1 for i, (x, y) in enumerate(zip(a[1], b[1])) if abs(x[0] - y[0]) > 0.5 or abs(x[1] - y[1]) > 0.5 or x[2] != y[2]]
        if bad:
            problems.append(f'page size or rotation differs on pages {bad[:6]}')
    if os.path.getsize(out) > os.path.getsize(src):
        problems.append(f'output larger: {os.path.getsize(src)} -> {os.path.getsize(out)}')
    if a[2] > 50 and abs(a[2] - b[2]) > 0.02 * a[2]:
        problems.append(f'text on first 3 pages {a[2]} -> {b[2]} characters')
    return pid, problems


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default=str(Path.home() / 'papers-pdf-compressed'))
    ap.add_argument('--src', default='/run/media/mclean/New Volume/MY WEBSITE PROJECTS/Mayobe Results Website/public/pdf')
    ap.add_argument('--workers', type=int, default=4)
    a = ap.parse_args()
    root, src = Path(a.root), Path(a.src)
    ids = []
    orig = {}
    seen = set()
    for line in open(root / 'results.jsonl'):
        try:
            r = json.loads(line)
        except Exception:
            continue
        if r['id'] not in seen and (root / 'out' / f"{r['id']}.pdf").exists():
            seen.add(r['id'])
            ids.append(r['id'])
        if r['id'] in seen:
            orig[r['id']] = r['orig']  # the last line for an id wins
    t0 = time.time()
    bad = 0
    with Pool(a.workers) as pool, open(root / 'check-all.tsv', 'w') as tsv:
        for pid, problems in pool.imap_unordered(check, [(i, str(src / f'{i}.pdf'), str(root / 'out' / f'{i}.pdf'), orig[i]) for i in ids], chunksize=8):
            if problems:
                bad += 1
                tsv.write(pid + '\t' + '; '.join(problems) + '\n')
    summary = f'checked {len(ids)} compressed-run files in {time.time() - t0:.0f} s: {bad} with a problem (see check-all.tsv)'
    (root / 'check-all-summary.txt').write_text(summary + '\n')
    print(summary)
    sys.exit(0 if bad == 0 else 2)


if __name__ == '__main__':
    main()
