# Past papers: publishing the retyped papers (design and contracts, 2026-11-29)

Owner's request (2026-11-29): publish the **retyped** past papers of every level. The reader **views** a paper without the watermark, anything
**downloaded** (also by a download manager) carries the watermark, the QR code is on the paper in both cases, neither can be taken off easily,
no "Original scan" button, no "Solution" button (the solutions are still being written), each exam + subject + year is a page search engines can
index, a QR leads to the page of **that** paper, PDFs are as small as possible with no visible loss, and each year stays its own post.

This file is the contract between the parts. The long history of the owner's stamping pipeline is in
`/run/media/mclean/New Volume/MY WEBSITE PROJECTS/Mayobe Results Website/docs/pdf-stamping.md` (read "View vs download").

## Solutions (added 2026-12-23; this block overrides the older "no solution" lines below)
Owner's request: his own solutions (2020 onward) are read exactly like the papers; nothing from TETEA or Maktaba; the QR of a solution works like the QR of a paper. Design and contracts:
`docs/superpowers/specs/2026-12-23-past-paper-solutions-design.md`.
- **Source:** the owner's project `data/papers/solved/` (`published.json` + `<id>/<id>.pdf`), only read. `papers-pipeline.sh sync` copies them to `~/papers-site/src/solved` and stops when a file's check does not
  say `VERDICT: PASS` or when its text, metadata or bytes name TETEA or Maktaba. The manifest takes a solution only when the stamped file's `base` is the hash of `data/solved/<id>/<id>.pdf`, so a file from
  anywhere else can never be listed.
- **Held back:** `content/papers-solutions-hold.json` (id and reason). Delete a line and run the pipeline to publish that one.
- **Same page, same QR:** a solution is listed on the page of its exam, subject and year, next to its paper, and its QR carries that same address. Exam years and subjects that have only solutions get their
  pages too (the row then has only View solution; a solution goes question by question, but may shorten a question or leave out options and passages, so never write that it repeats them).
- **Same files:** compress (same gates), stamp (watermark + QR), view patch, registry, R2. Files that are already on the host never change: a source that did not change is not compressed or stamped again.
- **Facts** of a row without a paper come from the solution's own copy of the heading (`facts-solutions.json`).
- **Words:** "solutions" / "majibu"; never "marking scheme" as a claim, never "official"; credit "Solutions by Mayobe Bros. They are not NECTA's marking scheme; an open question can have other correct answers."

## What gets published
- Only papers in that project's `data/papers/retyped/published.json` (1,759 papers: CSEE, ACSEE, FTNA, PSLE, GATCE, DSEE, DTEE, QT).
  Cleaned scans, TETEA solutions and "original scan" files are NOT published. When the owner publishes more retyped papers, the pipeline is run again.
- Exam-years with no retyped paper (43 of 209, e.g. dtee 2000-2018) have no papers page; their year post is `draft: true` until a paper exists.

## URL scheme (also what the QR codes carry)
| page | URL | indexable when |
|---|---|---|
| year post (exists) | `/post/educational/examination-past-papers/necta-<exam>-past-papers-<year>/` | has papers |
| subject hub (new) | `/past-papers/<exam>/<subject>/` (all years of one subject) | 3 or more years |
| subject-year page (new, **the QR target**) | `/past-papers/<exam>/<subject>/<year>/` (every paper of that subject and year: Paper 1, Paper 2, practicals, language versions) | enough real facts (see below) |
| `/past-papers/` and `/past-papers/<exam>/` | redirect stubs to the label page and the exam section page | never indexed |
`<subject>` is the catalog slug of the owner's project (`physics`, `basic-mathematics`, `civic-and-moral-education`, `kiswahili`). Slugs never change once a QR has
been printed (they are on every paper). The QR text is `https://mayobebros.com/past-papers/<exam>/<subject>/<year>/` (about 55 characters, QR version 5 or 6
instead of 8, so the dots are bigger and scan better).

## Files and where they live
Work folder `~/papers-site/` (outside both repositories, never in git):
```
~/papers-site/
  src/            retyped PDFs copied from the owner's project (read-only source), data layout of PAPERS_DATA below
  data/           PAPERS_DATA for the stamper: catalog.json, retyped/<id>/<id>.pdf (the COMPRESSED pristine), retyped/published.json, stamped.json
  stamp.config.json   copy of the owner's config with pathTemplate /past-papers/{level}/{subject}/{year}/, minYear 1900, kinds [paper, solution], onlyRetyped true (solutions: only the owner's own)
  dist/pdf/<hash16>.pdf        the stamped files (watermark + QR) = what is hosted at /pdf/
  dist/view/<hash16>.mbv       view patches (200 to 300 bytes) = what is hosted at /view/
  dist/registry.json           { "<hash16>": "/past-papers/<exam>/<subject>/<year>/" } for the host (canonical Link header, redirect)
  facts.json      facts read from each paper's own text (see below)
  reports/        compression and stamping reports
```
Run order: compress pristine -> stamp (QR URL per subject-year) -> view patch -> `node scripts/papers-manifest.mjs` (this repo) -> build.
Hash = first 16 hex of sha256 of the STAMPED file. The stamper writes `view` into `stamped.json` for every file that has a patch.
Never upload `data/` (clean pristine files). Only `dist/` goes to the host.

## Manifest v2 (`content/papers-manifest.json`, written by `scripts/papers-manifest.mjs`)
```
{ "v": 2,
  "subjects": { "<exam>/<slug>": "Name as printed on the site, e.g. Civic and Moral Education / Uraia na Maadili" },
  "years": { "csee-2019": { "subjects": [ { "slug": "additional-mathematics", "name": "Additional Mathematics",
        "papers": [ { "id": "csee-2019-additional-mathematics-paper", "chip": "Paper", "file": "<hash16>", "pages": 4, "bytes": 121429, "view": 1,
                      "facts": { "lang": "en", "code": "042", "time": "3 Hours", "date": "Monday, 11 November 2019", "ins": ["..."], "sections": ["A","B"], "questions": 14 } } ] } ] } } }
```
`chip` = the row label ("Paper", "Paper 1", "Practical 2A", "Paper (Nov)", language word). A row may also have `sol: { id, file, pages, bytes, view, date }` (its solution); `file` is absent when only the solution is published. No original scans.
`facts` come only from the paper's own text (`facts.json`); a field that cannot be read with confidence is left out.

## Reader contract (`js/papers-reader.js`)
`openReader({ docs: [{ label, url, patchUrl? }], index, title, subtitle, trust })`: `docs` are the papers of ONE subject and year (Paper 1 | Paper 2 switch only when
there is more than one). `url` = `/pdf/<hash>.pdf` (the public watermarked file), `patchUrl` = `/view/<hash>.mbv` (same hash).
1. The reader fetches `url` completely (progress from Content-Length) and `patchUrl`, applies the patch IN MEMORY (`js/pdf-view.js`, port of the owner's
   `public/assets/js/pdf-view.js`) and gives the result to pdf.js: the reader shows the paper **without the watermark, with the QR**. If the patch is missing, wrong, damaged, slow
   (8 s) or pdf.js refuses the patched bytes, it opens the published file as it is (watermark); never an error card.
2. **Download PDF** (button and Ctrl/Cmd+S) hands over the PUBLISHED bytes (watermark + QR), never the patched ones, as a file named after the paper. No `<a href>` to a PDF is ever put in the page.
3. **Print** (button and Ctrl/Cmd+P) draws the chosen pages from the PUBLISHED file (watermark + QR), at 150 dpi (110 on phones), so a printout or "Save as PDF" through
   the print dialog also carries the watermark.
4. Nothing else changes: zoom, find, thumbnails, dark mode, gestures, focus trap, back gesture, a11y, the `mayobebros-reader` storage key.
5. `docs` may hold a paper and its solution (Paper | Solution, or Paper 1 | Paper 1 solution | ...). No "original scan" wording or buttons anywhere.

## Host contract (`papers-worker/`)
A Cloudflare Worker on `mayobebros.com/pdf/*` and `mayobebros.com/view/*`, bucket binding `PAPERS` (R2 bucket `mayobe-papers`; keys `pdf/<hash>.pdf`, `view/<hash>.mbv`,
`registry.json`).
- `/pdf/<hash16>.pdf` (GET, HEAD, Range): `application/pdf`, `inline`, immutable cache, `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`,
  `Link: <https://mayobebros.com/past-papers/<exam>/<subject>/<year>/>; rel="canonical"` (Google's documented way to consolidate a PDF into an HTML page), index policy by
  variable `PDF_INDEX` (`canonical` = indexable, consolidated into the page; `noindex`).
- **No redirect by default** (`PDF_REDIRECT` is `off`). Google's spam policy names redirects that depend on who asks (user agent, Referer, Sec-Fetch headers) as a risk
  ("sneaky redirects"), and no Google statement allows this case, so a browser that opens a PDF address gets the watermarked PDF like everybody else. What sends searchers to the
  website instead is the `Link: <page>; rel="canonical"` header (Google's documented way to consolidate a PDF into an HTML page), the watermark's visible `mayobebros.com`, the QR on every page,
  and the fact that no sitemap or page links to a PDF. The code for a redirect exists (`PDF_REDIRECT=on`: a document navigation gets a 302 to the paper's page) for the owner who decides to take the risk.
- `/view/<hash16>.mbv`: `application/octet-stream`, `X-Robots-Tag: noindex, nofollow`, immutable, same-origin only. Unknown or malformed names: real 404.
- `robots.txt` must NOT disallow `/pdf/` (a crawler has to read the Link header) and does not list any PDF in a sitemap.
- Upload: `scripts/tools/r2-upload-papers.mjs` (dry run by default). Not run without the owner.

## Search engines
- Subject-year page: `<title>` and H1 name the exam, the subject and the year; the text is the paper's own facts (time, pages, sections, the instructions printed on the paper),
  solutions are named only where that page has them, never as a marking scheme. `BreadcrumbList` and `WebPage`/`CollectionPage` only.
- A subject-year page is `noindex, follow` (and out of the sitemap) until it has the paper's time or at least two instruction lines; a hub until it has three years.
- Sitemaps: `papers-sitemap<N>.xml` (200 per file), `lastmod` = date of the newest paper's retype (never the build date).

## Not done on purpose
- Rasterising the pages (it would make the watermark hard to remove but destroys the text layer, search, accessibility and doubles the size). The vector design is the owner's earlier choice
  (docs/pdf-stamping.md "Limitations"). Nothing can make a watermark impossible to remove; this raises the cost.
- Original scans; anything that presents our solutions as NECTA's.

## First full run (2026-11-29)
- Papers: 1,759 retyped (CSEE 702, ACSEE 502, FTNA 202, DSEE 179, GATCE 90, PSLE 69, DTEE 12, QT 3), 166 exam-years, 1,276 subject-year pages (1,255 indexable), 137 subject hubs (109 indexable). 43 exam-year posts have no retyped paper yet and are left out of the build.
- Compression: 603.5 MB -> 177.5 MB (-70.6%); every file passed pdf.js text identity, SSIM >= 0.985 on every page at 110 and 150 dpi (lowest 0.9851), fonts and structure identical. About 1 hour on 20 cores. Report `~/papers-site/reports/compress-report.md`.
- Stamp: 1,759 files, 0 failed, 8,862 pages, QR on 8,737 (98.6%; the 125 others have no free corner), QR versions 5 to 7, 223 MB stamped in all (median 57 KB, 90% under 142 KB, 99% under 1.3 MB), 1,759 view patches of about 200 bytes. The stamp adds about 25 KB per file (watermark outlines, QR, logo), which is as big as a small compressed paper.
- Outliers (12 files over 2 MB): eleven geography papers full of map photographs and `ftna-2015-electrical-engineering-paper` (13 MB: 429 page-size alpha masks from the print). The compressor keeps them as they are when no JPEG quality passes its gate. A mask-aware step (crop or downscale the masks) or retyping the figures would shrink them; the reader shows progress while they load.
- Browser proof on the built site (12 papers from 35 KB to 12.7 MB, Kiswahili, 1988 to 2024): reader canvas 0 watermark-tinted pixels and the QR present; the published file renders with the watermark; Download is byte-identical to the host's file; no console errors.

