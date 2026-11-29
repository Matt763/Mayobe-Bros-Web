# papers-worker: the past-paper PDFs

A Cloudflare Worker on `mayobebros.com/pdf/*` and `mayobebros.com/view/*`. It hands out the **published past papers** from the R2 bucket
`mayobe-papers`:

- `/pdf/<16 letters and digits>.pdf`: a paper **with** the watermark and the QR code (the file the stamper made; the clean paper is never here).
- `/view/<16 letters and digits>.mbv`: a tiny file (about 200 bytes) that the paper reader uses to show the same paper **without** the watermark.

Everything else on the site stays on GitHub Pages. The design and the contract with the reader are in `docs/past-papers-publishing.md`
("Host contract"). Nothing here has been deployed: the code runs in Node with a folder standing in for R2
(`scripts/tests/papers-worker.test.mjs`, `node scripts/serve.mjs`).

## What happens when someone opens a PDF address directly
They get the watermarked PDF. Nothing is hidden and nobody is sent somewhere else: a person, Google and a download manager are all answered the same way.
Google is told by the `Link: <https://mayobebros.com/past-papers/<exam>/<subject>/<year>/>; rel="canonical"` header of that file that the HTML page is the
main version of the paper, so the page, not the loose PDF, is what should rank. The PDF itself carries the site's name, its address and a QR code that
leads to that page on every sheet, so a copy that travels (WhatsApp, a phone, a printout) still points back here.

## Plans and costs
- Workers: the free plan allows 100,000 requests a day for the **whole Cloudflare account** (the results Worker uses the same allowance) and 10 ms of CPU
  per request. This Worker uses almost no CPU (it passes bytes through), but one paper opened in the reader is two requests (the PDF and its view file),
  more with a download manager. Start on the free plan and watch the Workers dashboard; **Workers Paid ($5 a month)** removes the worry.
- R2: it has a free allowance for storage and reads (about 10 GB stored at the time of writing; check Cloudflare's current R2 pricing page). Downloads out of
  R2 cost nothing in bandwidth. The compressed papers are a few hundred MB.

## Deploy checklist (in this order)
Run the commands in a terminal on your computer. If `node` is not found: `export PATH=$HOME/tools/node/bin:$PATH`.

1. **Check the files** (no upload, no network needed for this step):
   `cd "/run/media/mclean/New Volume/my-site" && node scripts/tools/r2-upload-papers.mjs`
   This is a dry run. It checks every file in `~/papers-site/dist` (pdf/, view/, registry.json), says how many papers and bytes there are and what would be
   uploaded. It stops with a list of problems if anything is wrong (a file that is not a stamped paper, a view file with no paper, a paper missing from
   registry.json). Read the numbers. It never uploads anything unless you add `--yes`.
2. **Create the bucket** (once):
   `cd papers-worker && NODE_OPTIONS=--dns-result-order=ipv4first XDG_CONFIG_HOME=$HOME/.config npx wrangler r2 bucket create mayobe-papers`
   (wrangler's login is the same one used for the comments and results Workers.)
3. **Upload** the files. The script uses rclone with the remote called `r2` (the one set up for the results data: `rclone config`, type `s3`, provider
   Cloudflare, endpoint `https://<account id>.r2.cloudflarestorage.com`, an R2 API token from the dashboard, R2 > Manage API tokens):
   - A small trial first: `node scripts/tools/r2-upload-papers.mjs --limit 5 --yes` (five papers and their view files; `registry.json` is not sent with `--limit`).
   - Then everything: `node scripts/tools/r2-upload-papers.mjs --yes`
   It uploads 4 files at a time, skips what is already in the bucket (same size and checksum), can be stopped and started again, never deletes anything,
   and uploads `registry.json` **last**, only after it has looked at the bucket again and found every file. If you uploaded a trial: finish with the full
   run (it sends the registry; without it the files are served but carry no `Link` header and no readable file name).
4. **Deploy the Worker**: `cd papers-worker && NODE_OPTIONS=--dns-result-order=ipv4first XDG_CONFIG_HOME=$HOME/.config npx wrangler deploy`
   `wrangler.jsonc` attaches the two routes (`mayobebros.com/pdf/*`, `mayobebros.com/view/*`). The zone is already on Cloudflare. From this moment those
   addresses are answered by the Worker, not by GitHub Pages (nothing on the site used them before).
5. **Test it with curl** (replace nothing: the first line picks a real paper):
   ```
   HASH=$(python3 -c "import json,os;print(next(iter(json.load(open(os.path.expanduser('~/papers-site/dist/registry.json'))))))")
   curl -sI https://mayobebros.com/pdf/$HASH.pdf
   ```
   Expect `HTTP/2 200`, `content-type: application/pdf`, `content-disposition: inline; filename="mayobebros-..."`, `accept-ranges: bytes`, `etag`,
   `cache-control: public, max-age=31536000, immutable`, `x-content-type-options: nosniff`, `cross-origin-resource-policy: same-origin`, and
   `link: <https://mayobebros.com/past-papers/...>; rel="canonical"`. There must be **no** `x-robots-tag` line and **no** redirect.
   ```
   # a browser opening the address (this is what Chrome sends when you type it): still the PDF, no redirect
   curl -sI -H 'Sec-Fetch-Dest: document' -H 'Sec-Fetch-Mode: navigate' https://mayobebros.com/pdf/$HASH.pdf
   # the first 100 bytes, as a download manager or a PDF viewer asks for them
   curl -s -D - -o /dev/null -H 'Range: bytes=0-99' https://mayobebros.com/pdf/$HASH.pdf        # 206 and content-range: bytes 0-99/<size>
   curl -s -D - -o /dev/null -H 'Range: bytes=-100' https://mayobebros.com/pdf/$HASH.pdf        # the last 100 bytes, 206
   curl -s -D - -o /dev/null -H 'Range: bytes=99999999-' https://mayobebros.com/pdf/$HASH.pdf   # 416 and content-range: bytes */<size>
   # unchanged since last time: 304 with no body
   ETAG=$(curl -sI https://mayobebros.com/pdf/$HASH.pdf | grep -i '^etag:' | cut -d' ' -f2 | tr -d '\r')
   curl -s -D - -o /dev/null -H "If-None-Match: $ETAG" https://mayobebros.com/pdf/$HASH.pdf     # 304
   # the view file and a name that does not exist
   curl -sI https://mayobebros.com/view/$HASH.mbv                                               # 200, octet-stream, x-robots-tag: noindex, nofollow
   curl -sI https://mayobebros.com/pdf/0000000000000000.pdf                                     # 404
   ```
   Then in a browser open `https://mayobebros.com/pdf/<hash>.pdf` (it shows the watermarked paper and the QR) and a paper page, press View: the reader shows the
   paper without the watermark.
6. **Check robots.txt does not block these folders**: `curl -s https://mayobebros.com/robots.txt | grep -i -E 'pdf|view'`. It must print nothing that starts with
   `Disallow:` for `/pdf/` or `/view/`. A crawler has to be allowed to fetch a PDF to read its `Link` header (and, if you ever choose `noindex`, its
   `X-Robots-Tag`): a blocked address hides those headers. Do not put a PDF address in any sitemap.

## The two switches (`vars` in `wrangler.jsonc`, then `npx wrangler deploy`)
Edit the file and deploy again (a change made in the Cloudflare dashboard is overwritten by the next deploy).
- **`PDF_INDEX`** `"canonical"` (default) or `"noindex"`. Exactly `noindex`, lower case, switches the second mode on.
  - `canonical`: each PDF carries the `Link ... rel="canonical"` header to its page and **no** `X-Robots-Tag`. Google treats the header as a strong hint
    (it can still choose otherwise) that the page is the main version; it may still show the PDF for some searches on the paper's own text.
  - `noindex`: each PDF carries `X-Robots-Tag: noindex` and **no** `Link` header. Use this if you want PDFs out of search results altogether.
  - Never both: Google says combining the two is more error prone, and `noindex` also throws away the link signals the canonical header would pass on.
  The `/view/` files always say `noindex, nofollow`.
- **`PDF_REDIRECT`** `"off"` (default) or `"on"`. **Leave it off. Turning it on is not recommended.** With `on`, a browser that opens a PDF address
  (the request says `Sec-Fetch-Dest: document` and `Sec-Fetch-Mode: navigate`, also for iframe, embed and object) gets a 302 to the paper's page, while
  crawlers, download managers and the reader (which fetch without those headers) get the file. Google's spam policy describes cloaking as "presenting
  different content to users and search engines" and lists sneaky redirects such as "showing search engines one type of content while redirecting users to
  something significantly different"; a redirect that depends on who is asking (user agent, Referer, Sec-Fetch headers) is the shape that policy worries
  about, even when the page it leads to shows the same paper. Search engines can also see the PDF while visitors never do. Only exactly `on` activates it.

## New or changed papers
Run the stamper (it writes `~/papers-site/dist`), then `node scripts/tools/r2-upload-papers.mjs` (dry run) and `... --yes`. Files already in the bucket are skipped; `registry.json`
is sent last and replaces the old one. The Worker reads `registry.json` again every 5 minutes. PDF and view files are named after their own checksum, so
a changed paper is a new file and old addresses stay valid until you delete them by hand (the script never deletes).

## Roll back
- Fastest: Cloudflare dashboard > Workers & Pages > papers-worker > Settings > Domains and routes: delete the two routes. `/pdf/*` and `/view/*` then answer
  404 from GitHub Pages and the reader can no longer load papers. The files stay in the bucket.
- To go back to the version before the last deploy: `cd papers-worker && npx wrangler rollback` (same two environment variables as in step 2).
- To remove the Worker completely: `npx wrangler delete`. `r2 bucket delete` is a separate command and is never needed for a rollback.

## What this protects and what it does not
It makes the easy ways go through the watermark: a person who opens or saves a PDF address, a download manager and a search engine all get the file with
the watermark and the QR; the clean version exists only inside the reader, built in the page from the PDF plus the 200-byte view file. The files cannot be
embedded or read by script from another website (`Cross-Origin-Resource-Policy: same-origin`, no CORS headers). It does **not** stop a person who knows how: anyone can take a `/pdf/` file and its `/view/` file, run the same patch the reader runs (its
code is public in `js/pdf-view.js`) and get the clean paper; `curl` can send any header it likes. The aim is to make that take effort and to keep every
copy that travels pointing back to the page. Do not add a Cloudflare cache rule for `/pdf/*` or `/view/*` that overrides these headers.

## Notes
- Each file request reads the bucket twice (a cheap look at the object, then the bytes), so the answer to a `Range` or an `If-None-Match` can be worked out
  before any body is read. A browser keeps the answer for a year (`immutable`).
- Name rules: only `/pdf/<exactly 16 lower-case hex>.pdf` and `/view/<exactly 16 lower-case hex>.mbv` exist. Anything else (other length, capitals, `..`, extra
  extension, trailing slash) is a 404 that is never cached. Query strings are ignored.
- The file name offered by `Content-Disposition` is `mayobebros-<exam>-<subject>-<year>-<first 6 of the hash>.pdf` when `registry.json` knows the paper, otherwise
  the hash. Registry entries that are not a 16-hex name plus a `/past-papers/<exam>/<subject>/<year>/` path are ignored, so a damaged registry cannot
  produce a redirect to another site or a broken header. If `registry.json` is missing or unreadable the Worker still serves the files (no `Link`, no filename).
- Local preview: `node scripts/serve.mjs` answers `/pdf/*` and `/view/*` with this same code, reading `PAPERS_DIST` (default `~/papers-site/dist`, else
  `~/papers-site/trial`). `PDF_REDIRECT=on node scripts/serve.mjs` and `PDF_INDEX=noindex node scripts/serve.mjs` try the switches.
- `dev/stand-in.js` (the folder and in-memory stand-ins for R2) is only for the tests and the preview; wrangler does not bundle it.
