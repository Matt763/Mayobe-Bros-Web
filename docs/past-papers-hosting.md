# Hosting the past-paper PDFs and the results data on Cloudflare R2

Research done on 2026-11-11. Nothing was created or changed on any Cloudflare account, nothing was uploaded, no token exists yet.
Every "last updated" date below is the date printed on the page (read through a fetch tool on 2026-11-11). Anything I could not
confirm on an official page is marked **unconfirmed**. Cloudflare changes limits and prices, so re-read the pricing page on the day you sign up.

## The short answer

1. Use **R2** (Cloudflare's object storage). The 2 GB of PDFs plus the results data fit in the free tier with room to spare, and **egress (data leaving R2) costs nothing**.
2. Use **one bucket**, `mayobebros-files`, with two folders (prefixes): `pdf/` and `results-data/`.
3. Make it public with a **custom domain**, `files.mayobebros.com` (not `r2.dev`, which is for testing only). That puts Cloudflare's cache in front of the bucket.
4. Set CORS to **`*`** (any site may read), not a list of three sites. The reason is a caching trap explained in section 3. Keep other sites from hot-linking with one **WAF rule on the Referer**, and add `X-Robots-Tag: noindex, nofollow` with one **Transform Rule**.
5. Upload with **rclone** and a bucket-only token, with `Cache-Control: public, max-age=31536000, immutable` set on every PDF. Never overwrite a PDF: a changed file gets a new name.

## What you have (measured on this computer, read-only)

| | Files | Size | Notes |
|---|---|---|---|
| PDFs in `Mayobe Results Website/public/pdf` | 4,815 | 2.0 GB | average 440 KB, median 213 KB, 90% under 905 KB, largest 26 MB |
| `my-site/results-data/` | 165,233 | 142 MB of data (308 MB shown by `du` because of block rounding) | `.txt`, `.json`, `.pm` files, will grow when more years finish |

Total about 2.2 GB. The free tier is 10 GB-month, so this uses about a fifth of it.

## 1. R2 free tier (checked 2026-11-11)

Source: [R2 pricing](https://developers.cloudflare.com/r2/pricing/) (last updated Oct 30, 2026), [R2 limits](https://developers.cloudflare.com/r2/platform/limits/) (Oct 30, 2026), [Usage-based billing](https://developers.cloudflare.com/billing/understand/usage-based-billing/) (May 29, 2026).

| Item | Free each month (Standard storage only) | Price after that |
|---|---|---|
| Storage | 10 GB-month | $0.015 per GB-month |
| Class A operations (writes, listing: PutObject, ListObjects, multipart parts) | 1 million | $4.50 per million |
| Class B operations (reads: GetObject, HeadObject) | 10 million | $0.36 per million |
| Egress | free, with no cap | free |
| Delete, abort upload | free | free |

- **Egress is really free.** The pricing page says "Egress: Free". Cloudflare's product page says "zero egress fees" ([R2 product page](https://www.cloudflare.com/developer-platform/products/r2/), no date shown).
- **Passing a limit.** The billing page says "you are only charged for usage that exceeds the included amount". No hard stop or usage cap is described. There is no automatic shut-off, so set a **budget alert** (Manage Account > Billing > Billable Usage; [How billing works](https://developers.cloudflare.com/billing/understand/how-billing-works/), Sep 29, 2026). If a payment fails, Cloudflare retries for 5 days and then downgrades the account to Free; the page does not say what happens to R2 then (**unconfirmed**).
- **Card.** The R2 start page says "You need a Cloudflare account with an R2 subscription" and "Complete the checkout flow" ([Get started](https://developers.cloudflare.com/r2/get-started/), Apr 21, 2026). Whether a card is demanded at that point is **unconfirmed** on any official page. Community and third-party reports say yes. Plan to add one, and set the $1 budget alert.
- **Buckets.** 100,000 included. **Object size** up to 5 TiB (your largest is 26 MB). Key names up to 1,024 bytes. **Custom domains** per bucket: 100.
- **Serving public content.** Allowed. A bucket becomes public only when you connect a custom domain or switch on `r2.dev`. There is no directory listing at the root of a public bucket ([Public buckets](https://developers.cloudflare.com/r2/buckets/public-buckets/), no date shown). The bucket is public as a whole: never put anything private in it.
- **Fair-use clause.** Cloudflare's old rule against serving lots of non-HTML files through its CDN was rewritten in 2023: large files are fine "so long as that content is hosted by a Cloudflare service like Stream, Images, or R2" ([Cloudflare blog, 2023-05-16](https://blog.cloudflare.com/updated-tos/)). The current CDN terms still limit large files served from *outside* Cloudflare ([Service-Specific Terms, Application Services](https://www.cloudflare.com/service-specific-terms-application-services/), Sep 28, 2026). Files in R2 are hosted by Cloudflare, so this clause should not apply. The Developer Platform terms add that Cloudflare "may temporarily limit your storage and/or the number of requests" ([Developer Platform terms](https://www.cloudflare.com/service-specific-terms-developer-platform/), Sep 28, 2026).

### What the reader costs in Class B operations

pdf.js 6.5 asks for a PDF in 64 KiB pieces (`rangeChunkSize` default 65,536) and keeps fetching the rest in the background unless `disableAutoFetch` is true ([pdf.js `api.js`](https://raw.githubusercontent.com/mozilla/pdf.js/master/src/display/api.js)). A file of 128 KiB or less is fetched in one piece, because pdf.js turns range loading off when the file is no more than twice the chunk size ([pdf.js `network_utils.js`](https://raw.githubusercontent.com/mozilla/pdf.js/master/src/display/network_utils.js)).

Worst case, nothing served from cache, every range request reaching R2 as one Class B operation (the pricing page does not say how a range read is counted: **unconfirmed**, assume one):

- An average paper (440 KB) read to the end: about 7 operations. The median paper: about 4.
- Reading the **whole library once**: 2 GB / 64 KiB, about **32,700** operations (0.33% of the free 10 million).
- The free 10 million would allow about 1.4 million average papers opened and read to the end each month.
- Every extra million operations costs $0.36.

In practice far fewer reach R2. A request answered by Cloudflare's cache does not need to go to R2: the R2 docs say "read requests can bypass the R2 Gateway and be served directly from Cloudflare's edge cache" ([How R2 works](https://developers.cloudflare.com/r2/how-r2-works/), Oct 19, 2026). Whether such a cache hit is billed as Class B is **not stated** in the docs I could open; a community answer says it is not (**unconfirmed**). The estimate above ignores caching, so it is safe either way.

Uploads: 4,815 PDFs is 4,815 Class A operations; 165,233 results files is about 165,000 more. Both together are about a third of the free 1 million for the month.

## 2. How to make the bucket public: custom domain

**Choose the custom domain.** Reasons, all from the [Public buckets page](https://developers.cloudflare.com/r2/buckets/public-buckets/):

- `r2.dev` is "intended for non-production traffic", is rate-limited (it returns `429` above a few hundred requests per second) and has no caching, WAF or bot rules.
- A custom domain gives you Cloudflare Cache, WAF custom rules, Cache Rules and Transform Rules.
- Requirement: the domain must be a zone in the same Cloudflare account. Yours already is, so the dashboard adds the CNAME for you.
- Keep `r2.dev` **off** (it is off by default). Cloudflare says to disable it when you use WAF rules, otherwise the bucket stays open through that address too.
- A **Worker** in front of the bucket is not needed. It adds a request that runs before the cache (the Workers pricing page says so) and gains you nothing here. The existing `results-worker/` can still read the same bucket later through a binding.

**Caching.** ([R2 and Cache](https://developers.cloudflare.com/cache/interaction-cloudflare-products/r2/), May 7, 2026; [Default cache behavior](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/), Sep 14, 2026)

- Cloudflare decides by **file extension**. `.pdf` is on the default list, so PDFs are cached with no extra rule. Free plan limit per file: 512 MB (your largest is 26 MB).
- `.txt`, `.json` and `.pm` are **not** on the default list (the page says the CDN does not cache HTML or JSON by default). The results data therefore needs one **Cache Rule** (checklist step 8), or every read goes to R2.
- Cloudflare follows the origin's `Cache-Control` on Free plans ("Origin Cache Control" is on by default). A `Cache-Control: public, max-age=31536000, immutable` saved with each object is passed on to browsers. (`immutable` is a browser hint; Cloudflare's own cache ignores it but obeys `max-age`; [Cache-Control page](https://developers.cloudflare.com/cache/concepts/cache-control/), Jun 30, 2026.) That R2 hands this saved header to the cache exactly as a normal origin would is **unconfirmed**: the curl test in this file checks it.
- **Range requests.** Cloudflare can answer `Range` requests from a complete or partly cached file, and answers a single range with `206 Partial Content` ([Range requests](https://developers.cloudflare.com/cache/reference/range-requests/), Sep 14, 2026). On a cold miss Cloudflare fetches the whole file from the origin first and then serves the range from it, so the first reader at each Cloudflare location may wait a little longer. For R2 specifically this is **unconfirmed**; for files this small it does not matter.
- First request at each Cloudflare data centre is a MISS; later ones are HIT. **Smart Tiered Cache** (free, Caching > Tiered Cache) makes a miss ask an upper data centre before R2 and is recommended by the R2 docs ([Tiered Cache](https://developers.cloudflare.com/cache/how-to/tiered-cache/), Nov 3, 2026). Optional.
- **Purging.** Free plan can purge by URL (800 a second), hostname, tag, prefix or everything (5 requests a minute) ([Purge cache](https://developers.cloudflare.com/cache/how-to/purge-cache/), Sep 29, 2026).

## 3. CORS

Pages: [R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/) (Sep 23, 2026), [REST API for bucket CORS](https://developers.cloudflare.com/api/resources/r2/subresources/buckets/subresources/cors/methods/update/) (no date shown).

**What pdf.js needs from the response headers.** It only uses range loading when the response has a numeric `Content-Length`, `Accept-Ranges: bytes` and no `Content-Encoding` other than identity ([`network_utils.js`](https://raw.githubusercontent.com/mozilla/pdf.js/master/src/display/network_utils.js)). `Accept-Ranges` and `Content-Range` are not readable from another origin unless they are listed in `Access-Control-Expose-Headers`. Without that, the reader would silently fall back to downloading the whole file. So `ExposeHeaders` is not optional.

**The trap with a list of origins.** R2 sets `Access-Control-Allow-Origin` to the caller's origin when it matches the list. Cloudflare's cache then stores that answer and, by default, does **not** look at `Vary` (the Cache-Control page: "By default, Cloudflare does not consider vary values in caching decisions"). The CORS page itself warns that cached assets can keep old CORS headers. So with three allowed origins, whichever origin asks first can decide what everyone else gets, and the other origins may fail until the cache entry expires. Community reports describe exactly this on R2 custom domains (**unconfirmed by Cloudflare**). With `*` the answer is the same for every caller, so caching is safe.

Using `*` costs nothing in security. CORS only decides whether *another site's JavaScript* may read the answer in a browser. It does not stop anyone linking to or embedding a public file; the Referer rule in section 4 does that job. The PDFs are public anyway.

**Recommended policy (dashboard JSON).** Paste exactly:

```json
[
  {
    "AllowedOrigins": ["*"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["Range", "If-Range", "If-Match", "If-None-Match", "If-Modified-Since"],
    "ExposeHeaders": ["Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Content-Type", "Last-Modified"],
    "MaxAgeSeconds": 7200
  }
]
```

(`MaxAgeSeconds` allows up to 86400, but browsers cap it at about two hours.)

**Strict version, only if you insist** (the three sites you named; subject to the caching trap above, and R2 matches origins exactly):

```json
[
  {
    "AllowedOrigins": ["https://mayobebros.com", "https://www.mayobebros.com", "http://127.0.0.1:8000"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["Range", "If-Range", "If-Match", "If-None-Match", "If-Modified-Since"],
    "ExposeHeaders": ["Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Content-Type", "Last-Modified"],
    "MaxAgeSeconds": 7200
  }
]
```

**Where to paste it.** Dashboard: R2 object storage > Overview > your bucket > Settings > CORS Policy > Add CORS policy > JSON tab > paste > Save. Changes can take up to about 30 seconds. If the bucket was already serving traffic, purge the cache for the hostname afterwards.

**Command line equivalent** (wrangler uses a different shape: lowercase, nested under `rules`/`allowed`). Save as `cors.json` outside the repo:

```json
{
  "rules": [
    {
      "allowed": {
        "origins": ["*"],
        "methods": ["GET", "HEAD"],
        "headers": ["Range", "If-Range", "If-Match", "If-None-Match", "If-Modified-Since"]
      },
      "exposeHeaders": ["Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Content-Type", "Last-Modified"],
      "maxAgeSeconds": 7200
    }
  ]
}
```

```sh
npx wrangler r2 bucket cors set mayobebros-files --file cors.json
npx wrangler r2 bucket cors list mayobebros-files
```

The same body is accepted by `PUT /accounts/{account_id}/r2/buckets/{bucket_name}/cors`. Both need a login that can edit the account (`wrangler login`, or an Admin token). The upload token from section 6 cannot do this: Object tokens work only with the S3 API ([API tokens](https://developers.cloudflare.com/r2/api/tokens/), Oct 1, 2026).

**Other notes.** Only requests with an `Origin` header get CORS headers, so a plain `curl` shows none; add `-H "Origin: https://mayobebros.com"` when testing. Range is allowed without a preflight when it is a simple `bytes=start-end` request, which is what pdf.js sends; the `AllowedHeaders` list covers the other cases. One edge case: if someone opens a PDF address directly in a tab first, their browser may keep that no-CORS answer for a year (`max-age=31536000`) and a later reader fetch would fail for that person. The site never links to the PDF addresses, so this is unlikely. If it ever shows up, add a Transform Rule that sets `access-control-allow-origin: *` on all responses of the files host (**unconfirmed** how it interacts with R2's own CORS headers; test it before relying on it).

## 4. Keeping PDFs out of search results, and discouraging hot-linking

### Search engines

- **`X-Robots-Tag: noindex, nofollow`** is Google's documented way to keep PDFs out of results ([Google robots meta tag and X-Robots-Tag](https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag), no date shown). Set it with a Response Header Transform Rule on the hostname.
- **robots.txt: do not add `Disallow: /` at first.** Google says that if a file is blocked by robots.txt, the noindex header is never seen. The site does not link to the PDF addresses (buttons carry ids, no `href`), the sitemaps do not list them, so crawlers have nothing to find. If crawler traffic ever shows in the Cloudflare analytics, add a `robots.txt` object then. The cost of crawling is small because of the cache and free egress.
- Transform Rules are on every plan; the Free plan has **10** active Transform Rules ([Transform Rules](https://developers.cloudflare.com/rules/transform/), Aug 14, 2026). One rule is enough.
- A forum post claims header rules are skipped for byte-range requests (**unconfirmed**). It does not matter for crawlers, which fetch whole files, but the curl test below checks it.

### Hot-linking

- **Cloudflare's "Hotlink Protection" switch does not help: it covers only `gif, ico, jpg, jpeg, png`** ([Hotlink Protection](https://developers.cloudflare.com/waf/tools/scrape-shield/hotlink-protection/), Aug 3, 2026). PDFs are not covered.
- **Use a WAF custom rule on the Referer.** Free plan: 5 custom rules, actions Block and Managed Challenge ([Custom rules](https://developers.cloudflare.com/waf/custom-rules/), Oct 16, 2026). Cloudflare's own example uses `not (http.referer contains "...")` with action Block ([Exempt partners](https://developers.cloudflare.com/waf/custom-rules/use-cases/exempt-partners-hotlink-protection/), Apr 16, 2026). That example would also block requests with **no** Referer, so the rule below adds `http.referer ne ""`. That `http.referer` and `starts_with()` work on the Free plan is **unconfirmed** (the docs do not list a plan for them); the dashboard tells you when you save.

Expression (paste in the expression editor):

```
(http.host eq "files.mayobebros.com" and http.referer ne "" and not starts_with(http.referer, "https://mayobebros.com/") and not starts_with(http.referer, "https://www.mayobebros.com/") and not starts_with(http.referer, "http://127.0.0.1:8000/"))
```

Action: **Block**.

What this does and does not do:

| Situation | Result |
|---|---|
| pdf.js on mayobebros.com (the page sends `strict-origin-when-cross-origin`, so the Referer is `https://mayobebros.com/`) | works, range requests included |
| Your local preview at `http://127.0.0.1:8000` | works (third clause) |
| Typing the PDF address, or a plain click from an email, chat or bookmark (no Referer) | works |
| The download button (fetch, then a Blob, then `a[download]`) | works, it is the same page |
| Another website that links to, embeds or fetches the file from its own page | blocked with 403 |
| A person or program that fakes the Referer (curl, scrapers) | **not stopped**: the Referer is only a request header, so this is a deterrent against casual hot-linking, not security |

Do not add a rate-limiting rule: the Free plan allows one, by IP only, with a fixed 10-second window ([Rate limiting](https://developers.cloudflare.com/waf/rate-limiting-rules/), Aug 25, 2026). pdf.js sends many range requests in a burst from one reader and could trip it. The cheaper protection against a traffic spike is the cache plus the budget alert.

**Minimal safe set:** keep `r2.dev` off, one Transform Rule (X-Robots-Tag), one WAF Referer rule, no robots.txt, no rate limit.

## 5. Content headers

- **Content-Type.** `application/pdf`. rclone picks the type from the file extension, so `.pdf` gets it ([rclone S3 backend](https://rclone.org/s3/) shows `--header-upload` for other headers; the extension-based guess is from rclone's behaviour in general: **unconfirmed on a doc page**, so check once with the curl test). wrangler: `--content-type application/pdf`.
- **Content-Disposition.** Not needed. Leave it unset (the browser treats the response as inline). The Download button uses fetch, a Blob and `a[download]`, which names the file in the browser and ignores the server header. The owner's other project's `_headers` file also uses `inline`. R2 does not read `_headers` files, so nothing in them carries over.
- **Cache-Control.** Set `public, max-age=31536000, immutable` **when uploading**. R2's PutObject accepts Cache-Control, Content-Type, Content-Disposition, Content-Encoding and Expires ([S3 API compatibility](https://developers.cloudflare.com/r2/api/s3/api/), Nov 10, 2026).
- **No `Content-Encoding`.** pdf.js turns range loading off if one is present. Cloudflare compresses some content types on the fly; PDFs should not be among them (**unconfirmed**), and the curl test checks it.
- **How to set metadata at upload**
  - rclone: `--header-upload "Cache-Control: public, max-age=31536000, immutable"` (repeat the flag for more headers) ([rclone docs](https://rclone.org/docs/)). The Cloudflare rclone guide (Apr 21, 2026) and the rclone S3 page both show this flag against R2.
  - wrangler: `npx wrangler r2 object put mayobebros-files/pdf/<id>.pdf --file <path> --content-type application/pdf --cache-control "public, max-age=31536000, immutable" --remote` ([Wrangler R2 commands](https://developers.cloudflare.com/workers/wrangler/commands/r2/), Oct 1, 2026). Always add `--remote`: the page lists `--local` and `--remote` but does not say which is the default (**unconfirmed**), and a "local" upload goes to a pretend bucket on your computer without any error.
  - aws-cli: `aws s3 cp ... --endpoint-url https://<ACCOUNT_ID>.r2.cloudflarestorage.com --cache-control "..." --content-type application/pdf`, region `auto` ([R2 with AWS CLI](https://developers.cloudflare.com/r2/examples/aws/aws-cli/), Oct 15, 2026; that page shows only list and presign examples, so the upload flags are AWS's own and **untested against R2**).

## 6. Uploading about 4,800 PDFs and 165,000 results files

Ranking, best first:

1. **rclone** over the S3 endpoint. Parallel, skips what is already there, can verify. Use this.
2. `aws s3 sync`: works in principle, not tested here.
3. `wrangler r2 object put`: one object per command, each start-up takes seconds, 4,815 runs. Wrangler's own limit is 315 MB per file and one object at a time ([Upload objects](https://developers.cloudflare.com/r2/objects/upload-objects/), Jul 29, 2026). Use only to fix a single file.
4. The dashboard Upload button: the docs give no file-count or size limit (**unconfirmed**), and 4,815 files by hand is not realistic.

### rclone settings that matter

From the [Cloudflare rclone guide](https://developers.cloudflare.com/r2/examples/rclone/) (Apr 21, 2026) and the [rclone S3 page](https://rclone.org/s3/):

- rclone 1.59 or newer (older versions can get HTTP 401 from R2).
- `provider = Cloudflare`, `region = auto`, the endpoint `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`.
- `no_check_bucket = true` is needed with a token that has Object permissions only (otherwise rclone tries to check or create the bucket and fails).
- A bucket-only token cannot list all buckets, so `rclone lsd r2files:` fails. Test with `rclone lsf r2files:mayobebros-files --max-depth 1` instead.
- `--checksum` compares by MD5 and avoids an extra request per file to read modification times. For files uploaded in one piece (all of yours are under the 200 MiB default cutoff) the S3 ETag is the MD5, so rclone can compare without downloading.
- `--immutable`: rclone refuses to change a file that already exists on the destination with different content. This is the safety net for "never overwrite".
- `--transfers` default is 4 and `--checkers` 8; 16 to 32 is fine for many small files.

### The token (read this before creating it)

Steps are in the checklist. Rules:

- Permission **Object Read & Write**, limited to **the one bucket** `mayobebros-files`. (Bucket scoping exists only for the two Object permissions; [API tokens](https://developers.cloudflare.com/r2/api/tokens/), Oct 1, 2026.)
- The Secret Access Key is shown **once**. Copy it straight into a password manager.
- **Where to store it:** the rclone config file in your home folder (`~/.config/rclone/rclone.conf`, `chmod 600`) or a password manager. **Never** inside `/run/media/mclean/New Volume/my-site/`, never in `site.config.json`, `.dev.vars`, `.admin-token` (that file is for the comments Worker), chat messages or screenshots. Do not commit `rclone.conf`.
- When the upload is finished, delete the token in the dashboard. Create a new one when you add papers later. Set an expiry date if the form offers one.

### Commands (placeholders in angle brackets)

`~/.config/rclone/rclone.conf`:

```ini
[r2files]
type = s3
provider = Cloudflare
access_key_id = <ACCESS_KEY_ID>
secret_access_key = <SECRET_ACCESS_KEY>
region = auto
endpoint = https://<ACCOUNT_ID>.r2.cloudflarestorage.com
acl = private
no_check_bucket = true
```

```sh
chmod 600 ~/.config/rclone/rclone.conf
rclone version                                   # must be 1.59 or newer
rclone lsf r2files:mayobebros-files --max-depth 1 # empty list, no error = the token works

SRC="/run/media/mclean/New Volume/MY WEBSITE PROJECTS/Mayobe Results Website/public/pdf"

# 1) rehearsal: shows what would be uploaded, changes nothing
rclone copy "$SRC" r2files:mayobebros-files/pdf \
  --include "*.pdf" --immutable --checksum \
  --header-upload "Cache-Control: public, max-age=31536000, immutable" \
  --transfers 16 --checkers 16 --dry-run -v

# 2) the real upload (safe to stop and run again: a file either exists completely or not at all)
rclone copy "$SRC" r2files:mayobebros-files/pdf \
  --include "*.pdf" --immutable --checksum \
  --header-upload "Cache-Control: public, max-age=31536000, immutable" \
  --transfers 16 --checkers 16 -P --log-file "$HOME/rclone-pdf.log"
```

Verify (every command here only reads):

```sh
# count and size must be 4815 objects, about 2.0 GiB
rclone size r2files:mayobebros-files/pdf

# compares size and MD5 of every local file with the bucket; empty report = all match
rclone check "$SRC" r2files:mayobebros-files/pdf --include "*.pdf" --one-way \
  --combined "$HOME/rclone-pdf-check.txt"
grep -v '^=' "$HOME/rclone-pdf-check.txt" | head      # anything printed is a problem

# strongest check (optional): downloads everything again and compares byte for byte
# (about 4,815 extra Class B operations; egress is free)
rclone check "$SRC" r2files:mayobebros-files/pdf --include "*.pdf" --one-way --download
```

The results data (after the PDFs; `registry.json` last, as `results-worker/README.md` asks):

```sh
RD="/run/media/mclean/New Volume/my-site/results-data"
rclone copy "$RD" r2files:mayobebros-files/results-data \
  --exclude "registry.json" --checksum \
  --header-upload "Cache-Control: public, max-age=3600" \
  --transfers 32 --checkers 32 -P --log-file "$HOME/rclone-results.log"
rclone check "$RD" r2files:mayobebros-files/results-data --exclude "registry.json" --one-way
rclone copy "$RD/registry.json" r2files:mayobebros-files/results-data \
  --header-upload "Cache-Control: public, max-age=3600"
```

Run the first `rclone copy` of the results data with `--dry-run` first as well. Expect it to take a good while (165,000 small files). If later years get re-imported, run the same commands again: `--checksum` skips unchanged files and uploads only the changed ones, then purge the prefix (section 7). The first listing costs roughly one Class A operation per 1,000 objects.

## 7. Keeping the manifest and the files in step

- **Immutable means never overwrite.** With `max-age=31536000, immutable`, a browser that has seen `<id>.pdf` will not ask again for a year, and Cloudflare's cache keeps its copy until it expires or is purged. R2 itself is strongly consistent, but the R2 docs say an overwritten object behind a cache keeps being served until the cache expires or is purged ([Consistency](https://developers.cloudflare.com/r2/reference/consistency/), Nov 10, 2026). Purging cannot reach other people's browsers.
- **Adding papers.** Upload the new PDFs first, run `rclone check`, then run `node scripts/papers-manifest.mjs`, then build and push the site. The site must never point to a file that is not there yet.
- **Replacing a corrected paper.** Give it a **new id** (a new 16-character name, for example a hash of the new bytes), upload it, then update the manifest. The old id can be deleted later. Never reuse an id. `--immutable` makes rclone stop you if you try.
- **Deleting.** Change the manifest first and push, then delete the object (`rclone deletefile r2files:mayobebros-files/pdf/<id>.pdf`; deletes are free), then purge that URL so the cache stops serving it (the R2 consistency page says to purge after a delete).
- **Results data** does change when a year is re-imported, so it uses a short `max-age=3600`. After re-uploading, purge the prefix `files.mayobebros.com/results-data/` (Free plan allows prefix purge; the Purge Cache page in the dashboard, exact menu path **unconfirmed**).
- **Keep the originals.** R2 is the public copy, not your backup. The 2 GB stay where they are today, and ideally a second copy lives on another disk. Assume a deletion in R2 cannot be undone (versioning: **unconfirmed**, not checked).

## 8. Risks you should know about

1. **Copyright.** These are NECTA's exam papers; NECTA's own website says "© Copyright 2026 NECTA. All Rights Reserved" and I found **no page on necta.go.tz granting permission to republish past papers** (checked 2026-11-11, **unconfirmed** either way). I am not giving legal advice. Practical points:
   - Cloudflare says it follows the DMCA notice-and-takedown process for copyright complaints about content it hosts, may remove or disable access, and may terminate service for repeated violations ([Abuse approach](https://www.cloudflare.com/trust-hub/abuse-approach/), no date shown; the page lists Stream, Pages, Workers, KV and Images and does not name R2, so how it applies to R2 is **unconfirmed**).
   - **Your DNS for mayobebros.com is in the same Cloudflare account.** A serious or repeated complaint that ends in a suspended account would take the DNS and the results data with it, not only the PDFs. If you want to limit that risk, the PDFs could live under a separate account and domain, at the cost of more setup (a custom domain must be a zone in the same account as the bucket).
   - Google AdSense bans ads on content that infringes copyright and answers DMCA notices ([AdSense program policies](https://support.google.com/adsense/answer/10502938), no date shown), and bars ads on screens with copied content from others without added value. The reader page that shows the PDFs should stay ad-free, and the "credits and takedown" box on the page is the right idea. Ask NECTA (and the volunteers who made the solutions) for written permission if you can, and keep the reply.
2. **Traffic spikes and bills.** You never pay for data leaving R2. You pay only for Class B operations above 10 million a month ($0.36 per million), so even 100 million extra reads would be about $32. Protect yourself with the budget alert and, in an emergency, disable the custom domain (dashboard: bucket > Settings > Custom Domains > Disable; this switches public access off for that address only).
3. **Free limits exceeded.** No automatic stop is documented; you are billed for the excess. Cloudflare may also "temporarily limit" storage or requests under the Developer Platform terms (Sep 28, 2026).
4. **The bucket is public as a whole.** Everything in it can be fetched by anyone who knows or guesses the name. The 16-hex-character PDF ids are not guessable in practice, but they are not secret either (the page sends them to every browser). Do not store anything private here.
5. **Hot-link rule is a deterrent only.** See section 4.
6. **A CORS or header change can look broken for a while** because of the cache. After any change to CORS, Transform Rules or object headers, purge the hostname's cache and test again.
7. **Payment and sign-up friction.** There were reports of trouble enabling R2 on accounts with no payment method on file (**unconfirmed**; third-party status mirror, not Cloudflare). Add the payment method first.
8. **The dashboard Upload button, wrangler without `--remote`, `rclone lsd`** and `r2.dev` are each easy ways to lose an hour. See sections 2, 5 and 6.

## 9. One bucket or two for `results-data/`

**One bucket, two folders.** Name `mayobebros-files`, keys `pdf/<id>.pdf` and `results-data/<exam>/...`, one custom domain.

Why: one CORS policy, one custom domain, one Transform Rule, one WAF rule, one token, one place to look. Per-folder differences are handled by object headers (`immutable` for PDFs, `max-age=3600` for results data) and, where needed, a path in a rule expression. Public URLs: `https://files.mayobebros.com/pdf/<id>.pdf` and `https://files.mayobebros.com/results-data/<exam>/<file>`. The results data has the same needs as the PDFs (Range, CORS, public, noindex).

Differences to watch:

- `.txt`, `.json` and `.pm` are not cached by default, so the results data needs its own Cache Rule (checklist step 8). The PDFs do not.
- `results-data/` changes over time and is purged by prefix; `pdf/` never changes.
- The `.pm` files hold pupils' PREM numbers (PSLE and SFNA). They are meant to be loaded by the interactive page only. Public in the bucket is the same as public on the site, as your Results notes already decided; keep the `X-Robots-Tag` rule on so they are not indexed.

Choose **two buckets** only if you want separate tokens, or you may later hand one of them to someone else or delete it. Then use `mayobebros-pdf` (domain `pdf.mayobebros.com`) and `mayobebros-results` (domain `data.mayobebros.com`), and the site settings change to match.

Later option: `resultsData.base` can point to `/results/data` served by the planned Worker from the same bucket (same origin, so no CORS needed). Nothing here prevents that.

## Owner checklist

Do these in order. Suggested names: bucket `mayobebros-files`, domain `files.mayobebros.com`. Dashboard menu names change now and then; if a path below is missing, use the dashboard search box.

**A. Cloudflare dashboard**

1. Sign in at dash.cloudflare.com with the account that holds `mayobebros.com`.
2. Go to **Manage Account > Billing > Billable Usage** and add a **budget alert** for $1 (so you hear about any spend by email).
3. Go to **Storage & databases > R2 object storage > Overview**. If asked, complete the R2 subscription checkout (the free tier is inside it; a payment method may be asked for).
4. Select **Create bucket**. Name `mayobebros-files`, location **Automatic**, storage class **Standard** (the free tier covers Standard only). Select **Create bucket**.
5. Open the bucket, then **Settings**. Under **Public Development URL** make sure it says **Disabled**. Leave it disabled.
6. **Settings > CORS Policy > Add CORS policy > JSON** tab. Paste the recommended policy from section 3 (the one with `"AllowedOrigins": ["*"]`). **Save**.
7. **Settings > Custom Domains > Add**. Enter `files.mayobebros.com`, **Continue**, **Connect Domain**. Wait until the status turns **Active** (a few minutes; if stuck, the `...` menu next to the bucket has **Retry connection**).
8. **Cache Rule for the results data** (needed for `.txt`, `.json`, `.pm`): **Cache Rules > Create rule**.
   - Rule name: `Files: cache results-data`
   - When incoming requests match, Custom filter expression (editor):
     `(http.host eq "files.mayobebros.com" and starts_with(http.request.uri.path, "/results-data/"))`
   - Then: Cache eligibility **Eligible for cache**; Edge TTL **Use cache-control header if present, bypass cache if not**; Browser TTL **Respect origin** (the exact option names are from the settings page, Oct 15, 2026; pick the closest if the labels have moved). **Deploy**.
9. **Response header rule (noindex):** **Rules > Overview > Create rule > Response Header Transform Rule**.
   - Rule name: `Files: noindex`
   - Custom filter expression: `(http.host eq "files.mayobebros.com")`
   - Modify response header: **Set static**, Header name `X-Robots-Tag`, Value `noindex, nofollow`.
   - Optional second header (**Set new header**): **Set static**, `X-Content-Type-Options`, `nosniff`.
   - **Deploy**. (If it offers to create a proxied DNS record for the hostname, accept: the custom domain already created it.)
10. **Hot-link rule:** **Security rules > Create rule > Custom rules**.
    - Rule name: `Files: block other websites`
    - Expression editor, paste:
      `(http.host eq "files.mayobebros.com" and http.referer ne "" and not starts_with(http.referer, "https://mayobebros.com/") and not starts_with(http.referer, "https://www.mayobebros.com/") and not starts_with(http.referer, "http://127.0.0.1:8000/"))`
    - Choose action **Block**. **Deploy**.
11. Optional: **Caching > Tiered Cache**: turn on Tiered Cache and choose **Smart** as the upper tier.
12. **API token:** **R2 object storage > Overview > Account Details > API Tokens > Manage > Create Account API token**.
    - Name `mayobebros-files-upload`, permission **Object Read & Write**, apply to specific bucket: `mayobebros-files`. If an expiry date is offered, set it about 30 days out.
    - Create. Copy the **Access Key ID** and **Secret Access Key** into your password manager now (the secret is shown once). Also copy your **Account ID** from the same page.
    - Do not paste them into a chat, the repo or a screenshot.

**B. On your computer**

13. Install rclone 1.59 or newer from rclone.org or your package manager. Check with `rclone version`.
14. Create `~/.config/rclone/rclone.conf` with the snippet in section 6, fill in the three placeholders, then `chmod 600 ~/.config/rclone/rclone.conf`.
15. Run `rclone lsf r2files:mayobebros-files --max-depth 1`. No error means the token works.
16. Run the **rehearsal** command, read its output, then run the **real upload** command (section 6).
17. Run `rclone size`, then `rclone check` (section 6). Expect 4,815 objects, about 2.0 GiB, and no lines in the report that do not start with `=`.
18. Run the curl tests below.
19. When ready, upload the results data with the commands in section 6 (rehearsal first, `registry.json` last).
20. In the dashboard delete the API token (or let the expiry do it). Keep the originals where they are.

**C. Tests (replace `<id>` with a real file name from `content/papers-manifest.json`)**

```sh
URL=https://files.mayobebros.com/pdf/<id>.pdf

# range request as pdf.js sends it, with an Origin, twice (second one should say HIT)
curl -s -o /dev/null -D - -H "Origin: https://mayobebros.com" -H "Referer: https://mayobebros.com/" -H "Range: bytes=0-65535" -H "Accept-Encoding: gzip, br" "$URL"
```

Expect in the answer: `HTTP/2 206`; `content-type: application/pdf`; `content-range: bytes 0-65535/...`; `accept-ranges: bytes`; `access-control-allow-origin: *`; `access-control-expose-headers` listing `Content-Range` and `Accept-Ranges`; `cache-control: public, max-age=31536000, immutable`; `x-robots-tag: noindex, nofollow`; `cf-cache-status: MISS` the first time and `HIT` after; and **no `content-encoding`** line. Anything missing: see "Unconfirmed" below.

```sh
curl -s -o /dev/null -w "%{http_code}\n" "$URL"                                  # 200 (no Referer)
curl -s -o /dev/null -w "%{http_code}\n" -e "https://mayobebros.com/" "$URL"     # 200
curl -s -o /dev/null -w "%{http_code}\n" -e "https://example.com/" "$URL"        # 403 (blocked)
curl -s -o /dev/null -w "%{http_code}\n" https://files.mayobebros.com/pdf/        # 404 (no listing)
```

Then check from a browser: open the site's past-papers page after step D, press **View paper**, and look at the Network tab (several `206` requests, no red CORS lines in the console), then press **Download**.

**D. Site settings, after the files are up**

In `site.config.json`:

```json
"pastPapers": { "pdfBase": "https://files.mayobebros.com/pdf" }
```

and, when the results data is uploaded and tested:

```json
"resultsData": { "base": "https://files.mayobebros.com/results-data" }
```

(keep the rest of each block as it is). The build adds `https://files.mayobebros.com` to the Content-Security-Policy `connect-src` by itself for an https base (the project notes say so for both settings). Then run `node scripts/build.mjs`, the tests, preview with the console open, and only push when you say so. The `/pdf/<id>.pdf` route in `scripts/serve.mjs` is only for local preview and stops being used once `pdfBase` is an https address.

## Unconfirmed (could not verify on an official page)

- Whether a card is demanded to turn R2 on, and what happens to R2 if payment fails.
- Whether a request answered from Cloudflare's cache is billed as Class B, and how a range read is counted.
- That R2's saved `Cache-Control` is honoured and passed on exactly as described; that R2 answers with `Accept-Ranges: bytes`; that PDFs are not compressed on the fly; that a cold-miss range request on an R2 custom domain behaves as the generic range page describes. All are covered by the curl test.
- That `http.referer` and `starts_with()` are available on the Free plan.
- That a Transform Rule also applies to `206` responses (one forum post says it does not).
- Whether `wrangler r2 object put` defaults to local or remote (always pass `--remote`).
- Dashboard upload size and file-count limits.
- The exact menu path of "Purge Cache" in the dashboard.
- That rclone sets `Content-Type: application/pdf` by itself (check once with the curl test).
- Whether Cloudflare treats R2 content under its DMCA process the same way as Stream, Pages and Images (its page does not name R2), and whether NECTA allows republishing its past papers.
- Whether R2 keeps old versions of a deleted or overwritten object (assume not).

## Sources opened on 2026-11-11 (page date in brackets)

Cloudflare R2: [pricing](https://developers.cloudflare.com/r2/pricing/) [Oct 30, 2026]; [limits](https://developers.cloudflare.com/r2/platform/limits/) [Oct 30, 2026]; [public buckets](https://developers.cloudflare.com/r2/buckets/public-buckets/) [no date shown]; [CORS](https://developers.cloudflare.com/r2/buckets/cors/) [Sep 23, 2026]; [API tokens](https://developers.cloudflare.com/r2/api/tokens/) [Oct 1, 2026]; [rclone guide](https://developers.cloudflare.com/r2/examples/rclone/) [Apr 21, 2026]; [AWS CLI](https://developers.cloudflare.com/r2/examples/aws/aws-cli/) [Oct 15, 2026]; [S3 API](https://developers.cloudflare.com/r2/api/s3/api/) [Nov 10, 2026]; [upload objects](https://developers.cloudflare.com/r2/objects/upload-objects/) [Jul 29, 2026]; [consistency](https://developers.cloudflare.com/r2/reference/consistency/) [Nov 10, 2026]; [how R2 works](https://developers.cloudflare.com/r2/how-r2-works/) [Oct 19, 2026]; [create buckets](https://developers.cloudflare.com/r2/buckets/create-buckets/) [Apr 30, 2026]; [get started](https://developers.cloudflare.com/r2/get-started/) [Apr 21, 2026]; [wrangler R2 commands](https://developers.cloudflare.com/workers/wrangler/commands/r2/) [Oct 1, 2026]; [bucket CORS REST API](https://developers.cloudflare.com/api/resources/r2/subresources/buckets/subresources/cors/methods/update/) [no date shown].

Cloudflare cache, rules, WAF: [R2 and Cache](https://developers.cloudflare.com/cache/interaction-cloudflare-products/r2/) [May 7, 2026]; [default cache behavior](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/) [Sep 14, 2026]; [range requests](https://developers.cloudflare.com/cache/reference/range-requests/) [Sep 14, 2026]; [Cache-Control](https://developers.cloudflare.com/cache/concepts/cache-control/) [Jun 30, 2026]; [Cache Rules](https://developers.cloudflare.com/cache/how-to/cache-rules/) [Aug 14, 2026], [settings](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/) [Oct 15, 2026], [create](https://developers.cloudflare.com/cache/how-to/cache-rules/create-dashboard/) [Apr 16, 2026]; [Tiered Cache](https://developers.cloudflare.com/cache/how-to/tiered-cache/) [Nov 3, 2026]; [purge](https://developers.cloudflare.com/cache/how-to/purge-cache/) [Sep 29, 2026]; [Transform Rules](https://developers.cloudflare.com/rules/transform/) [Aug 14, 2026]; [response header rules](https://developers.cloudflare.com/rules/transform/response-header-modification/) [Sep 4, 2026] and [dashboard steps](https://developers.cloudflare.com/rules/transform/response-header-modification/create-dashboard/) [no date shown]; [Hotlink Protection](https://developers.cloudflare.com/waf/tools/scrape-shield/hotlink-protection/) [Aug 3, 2026]; [custom rules](https://developers.cloudflare.com/waf/custom-rules/) [Oct 16, 2026], [create](https://developers.cloudflare.com/waf/custom-rules/create-dashboard/) [Oct 8, 2026]; [Referer example](https://developers.cloudflare.com/waf/custom-rules/use-cases/exempt-partners-hotlink-protection/) [Apr 16, 2026]; [rate limiting](https://developers.cloudflare.com/waf/rate-limiting-rules/) [Aug 25, 2026].

Billing and terms: [usage-based billing](https://developers.cloudflare.com/billing/understand/usage-based-billing/) [May 29, 2026]; [how billing works](https://developers.cloudflare.com/billing/understand/how-billing-works/) [Sep 29, 2026]; [Application Services terms](https://www.cloudflare.com/service-specific-terms-application-services/) [Sep 28, 2026]; [Developer Platform terms](https://www.cloudflare.com/service-specific-terms-developer-platform/) [Sep 28, 2026]; [Cloudflare blog on the terms change](https://blog.cloudflare.com/updated-tos/) [2023-05-16]; [abuse approach](https://www.cloudflare.com/trust-hub/abuse-approach/) [no date shown]; [R2 product page](https://www.cloudflare.com/developer-platform/products/r2/) [no date shown].

Others: rclone [docs](https://rclone.org/docs/), [S3 backend](https://rclone.org/s3/), [check](https://rclone.org/commands/rclone_check/), [copy](https://rclone.org/commands/rclone_copy/) [no dates shown]; pdf.js source [`network_utils.js`](https://raw.githubusercontent.com/mozilla/pdf.js/master/src/display/network_utils.js) and [`api.js`](https://raw.githubusercontent.com/mozilla/pdf.js/master/src/display/api.js) (master branch, read 2026-11-11); [Google robots meta tag / X-Robots-Tag](https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag); [AdSense program policies](https://support.google.com/adsense/answer/10502938); [NECTA home page](https://www.necta.go.tz/) (footer "© Copyright 2026 NECTA. All Rights Reserved"). Community reports used only as hints, never as proof: Cloudflare Community threads on R2 CORS and cache behaviour, and cloudflare-docs issue 32888 (about wildcards in AllowedOrigins and stale CORS headers on `r2.dev`).
