# Solutions to past papers (2020 onward): design

Owner's request (2026-12-23): readers can open the owner's own solutions of the NECTA papers, "every flow the same like past papers exam"; nothing from TETEA or
Maktaba; the QR codes work exactly like on the papers; afterwards ONE single newsletter email says solutions are available. Status: approved by that request
("work the same way"); the calls below that the request did not settle are marked (call).

## What readers get
- A **View solution** button beside **View paper** wherever a paper is listed: year posts, `/past-papers/<exam>/<subject>/<year>/`, subject hubs, search results.
- The same reader: Paper | Solution (or Paper 1 | Paper 1 solution | Paper 2 | ...) in the title bar, clean view, watermarked Download and Print.
- The QR on a solution opens the page of that exam, subject and year, which lists that solution (same address as its paper).

## Facts (2026-12-23)
721 solutions, 5,658 pages, 33 exam years 2020 to 2025 (PSLE, FTNA, CSEE, ACSEE, GATCE, DSEE, DTEE). All made in the owner's project, footer "Answers by Mayobe
Results", every VERIFY.md says PASS; a scan of all 721 found no TETEA or Maktaba text. 398 have their retyped paper on the site; 323 do not.
**11 are held back** (`content/papers-solutions-hold.json`, with reasons: 7 print another year on the cover than the one they are filed under, 1 source scan mixes two subjects, 1 answers one of two
questions), 2 more found later, a wrong subject and a PDF not rebuilt), so **710 are published**. Counts come from the manifest, never from this text.

## Approaches
1. **Same page as the paper (chosen).** One page per exam, subject, year with both files. The QR address stays one per subject-year, no near-duplicate pages.
2. Separate `/solutions/...` pages. Rejected: doubles thin pages, splits search signals, and a QR would lead to a page without the paper.
3. Publish only the 398 with a paper. Rejected (call): a solution goes question by question, so it is useful alone (it may shorten a question: never write that it repeats them); the row then says so and has only View solution.

## Contracts
**Manifest** `content/papers-manifest.json` stays `v: 2`, additive. A row in `papers` is
`{ id, chip, file?, pages, bytes?, view?, date?, facts?, sol?: { id, file, pages, bytes, view, date } }`.
`file` is absent when only the solution is published (`pages` is then 0, `facts` come from the solution's own copy of the paper's heading and instructions). At least one of
`file` / `sol` is always present. "Papers" are counted as rows with `file`, "solutions" as rows with `sol`.
**Registry** `dist/registry.json`: every paper hash and every solution hash -> `/past-papers/<exam>/<subject>/<year>/`. The PDF host needs no change and no deploy.
**Row markup** (`.pp-row`): `data-t` title, `data-l` chip, `data-p`+`data-v="1"` (paper file, has a view patch), `data-s`+`data-sv="1"` (solution file, has a view patch);
buttons `data-act="open"` (View paper) and `data-act="solution"` (View solution). No `href` to a PDF, ever.
**Reader docs**: every file of the subject-year in list order, paper then its solution. Labels: a single row gives `Paper`, `Solution`; several rows give `<chip>`, `<chip> solution`.
**Search index** `data/papers-index.json` stays `v: 2`; a row gains three columns at the end: `[exam, year, subject, chip, file, pages, view, solFile, solPages, solView]`, left out when
there is no solution; `file` is `''` for a solution-only row (an old cached script drops such a row, by design).
**`data/solutions.json`** (written by the build, read by the newsletter Worker):
`{ "v": 1, "updated": "YYYY-MM-DD", "total": 721, "exams": [ { "exam": "csee", "solutions": 159, "years": [ { "year": 2025, "solutions": 21, "url": "/post/educational/examination-past-papers/necta-csee-past-papers-2025/" } ] } ] }`
(exams in SEARCH_ORDER, years newest first, only years with solutions).

## Words
- They are "solutions", in Swahili "majibu". Never "marking scheme", "official", "NECTA solutions" or anything that says NECTA made them.
- Credit line where there are solutions: "Solutions by Mayobe Bros. They are not NECTA's marking scheme; an open question can have other correct answers." NECTA keeps its paper credit line.
- "with solutions" only where a solution really is on that page; a year or subject without one keeps today's "Questions only, no answers." wording.
- No question or answer text in the HTML. No TETEA/Maktaba words. No exclamation marks, "Sorry" or "Please".

## Newsletter: one email, once, on the owner's word
Not tied to posts. `node scripts/newsletter.mjs announce solutions` (preview) and `--yes` (queue) -> admin route -> one `newsletter_sent` row `solutions-digest-announcement`; the daily
sender delivers it once per active reader (claims in `newsletter_deliveries`) and closes it for good; a second `announce` is refused. Nothing is ever sent by a deploy or a push. The email is built from the
live `/data/solutions.json`; if that is missing or empty nothing is queued or sent. The papers pages that appear now cannot restart the papers announcement (its sentinel row exists, checked live).

## Order of go-live (each step on the owner's word)
R2 upload (dry run first, registry last) -> push the site -> check live -> deploy the newsletter Worker -> owner test send -> `announce solutions --yes`.
