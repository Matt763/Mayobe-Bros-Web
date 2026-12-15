# Under construction mode, and the notice for an unpublished article

Two small features made by the same module (`scripts/lib/maintenance.mjs`, styles `css/maintenance.css`, script `js/maintenance.js`):
a landing page the visitor sees while the site is being updated, and a notice at the address of one article that was taken offline for a while.

## 1. The under-construction page

### Switch it on or off

`site.config.json`, key `maintenance` (the app and the build both read it):

```json
"maintenance": { "enabled": false, "scope": "site", "pages": [], "title": "We are making the site better", "message": "Mayobe Bros is being updated. The articles will be back in a few minutes.", "eta": "" }
```

| Key | Meaning |
| --- | --- |
| `enabled` | `true` covers pages, `false` shows the site as normal. Only a real true or false is accepted. |
| `scope` | `"site"` covers every public page. `"pages"` covers only the pages in `pages`. |
| `pages` | `"post:<slug>"` (one article, at its real address), `"/"`, `"/about/"`, `"/contact/"`, `"/advertise/"`, `"/popular/"`, `"/rss/"`, `"/search/"`, `"/post/*"` (the all-articles list and its page 2, 3 ... only, not the articles), `"/category/<slug>/*"` (that category, its pager pages, and every label and section page under it, not the articles). A wrong entry stops the build and names the entry. |
| `title`, `message` | The heading (also the `<title>`) and the sentence under it. |
| `eta` | Optional. Shown as "Back by ...". Write the words you want, for example `Today, about 18:00 East Africa Time`. |

Flip `enabled`, commit, push: GitHub Actions builds from source, so the commit is tiny. Flip it back the same way.

### What stays normal on purpose

`/manage/` and `/newsletter/` (email links such as unsubscribe must keep working), the legal pages (`/privacy-policy/`, `/terms-of-service/`, `/cookie-policy/`, `/comment-policy/`, `/ai-use-terms/`), `results-shell.html`, the redirect stubs for renamed posts, and every file that is not a page (sitemaps, `feed.xml`, `robots.txt`, `data/`, `assets/`, `css/`, `js/`). The covered pages keep their address, so no link breaks. A covered `/404.html` is `noindex`.

### Preview without touching the project

```
node scripts/build.mjs --maintenance=site --out=$HOME/.cache/maintenance-build
node scripts/build.mjs --maintenance=off  --out=$HOME/.cache/maintenance-build
```

`--maintenance=site|off` overrides the config for that build only; `--out=<folder>` writes the whole site into that folder and nothing into the project (no generated page, picture or manifest changes). The build prints how many pages were covered and how many were left as built. Serve the folder with any static server to look at it. A site-wide cover writes about 2,300 copies of one 36 KB page (about 80 MB before compression); GitHub Pages compresses them and the limit is far away.

### The story, and changing it

The picture is three original builders (Bolt, Tuck and Dot) at work on a 3D stage. It is plain CSS and inline SVG; only `transform` and `opacity` move; every keyframe starts with `mt-`. The 16 second loop is generated: edit the numbers in `scripts/lib/maintenance.mjs`, run `node scripts/lib/maintenance.mjs --write-css`, and a test fails if `css/maintenance.css` is out of date. Reduced motion shows the finished picture with one gentle fade. The page makes no request outside this site: no ads, no analytics beacon, no comments, newsletter or Turnstile script.

### What search engines see (the honest limits)

Google's advice for planned downtime is a `503` status with a `Retry-After` header, and not a `200` page that says "come back later". **GitHub Pages cannot send a 503 or any header: this page is served with `200 OK`.** What the code does to limit the harm:

- the canonical stays the page's own address and the robots tag is only `noarchive`. It is **not** `noindex`, so pages are not dropped from the index on purpose;
- the page has its own title and a short description, so a recrawl during the outage shows an honest snippet instead of the old article text.

What it cannot do: a crawler that visits while the cover is on may store the maintenance text for that URL, and many addresses with the same text can be read as duplicates. Keep the cover **short, a day or two at most**. After the real pages are back, Google recrawls on its own schedule (hours to days; "Request indexing" in Search Console on the home page and the main articles speeds it up).

**For a longer outage**, put Cloudflare in front of the domain and answer with a real 503. Checked on 2026-12-15 in Cloudflare's own documentation:

- a WAF custom rule with the Block action can only return codes **400 to 499**, so it cannot send 503;
- Custom Error Rules can answer 503, but only on Pro and above (not Free), and their documentation does not say whether `Retry-After` can be added (a Response Header Transform Rule might do it: test before relying on it).

The route that works on the Free plan is a small Worker on `mayobebros.com/*` that returns the maintenance page with `503` and `Retry-After`, and passes the exception paths through. The idea (a sketch, not deployed, not tested here):

```js
const KEEP = ['/manage/', '/newsletter/', '/privacy-policy/', '/terms-of-service/', '/cookie-policy/', '/comment-policy/', '/ai-use-terms/'];
export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);
    const page = request.method === 'GET' || request.method === 'HEAD';
    const asset = /\.(css|js|svg|webp|jpg|png|woff2?|json|xml|txt|ico)$/.test(pathname);
    if (!page || asset || KEEP.some((p) => pathname.startsWith(p))) return fetch(request);
    return new Response(MAINTENANCE_HTML, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '3600', 'Cache-Control': 'no-store' } });
  },
};
```

`MAINTENANCE_HTML` is one covered page from a `--maintenance=site --out=...` build (its stylesheet and script stay on the site). Every page view then costs one Worker request, and the free allowance (100,000 a day) is shared with the comments and counter Workers: use it only for the outage and remove the route afterwards. Google also warns that a 503 that lasts for weeks can be read as "gone for good".

## 2. The notice for an unpublished article

The admin app takes an article offline by setting `draft: true` and three new keys in its front matter:

```yaml
draft: true
unpublished: updating        # updating | review | removed
unpublishedNote: 'One short public sentence.'   # optional, at most 140 characters, shown to every visitor as text
unpublishedAt: 2026-12-15    # YYYY-MM-DD
```

- `updating` and `review` write **one page at the article's normal address** (`/post/<category>[/<label>]/<slug>/`, worked out the way a published post gets it): "This article is not available right now" / "This article is under review", one sentence, the optional note and date, the buttons "Go to the home page" and "Browse all articles", and the small crew. The site's header and footer are there, no ads, `noindex, nofollow`.
- `removed`, no `unpublished` key, or a category or label that does not exist: nothing is written and the address answers 404 as before (an unknown category or label also prints a warning).
- The post stays a draft everywhere else: not in the sitemaps, the search index, the feeds, tags, lists, related cards, the newsletter data or any count. `data/post-index.json` still lists the file (it always listed drafts, for the app). Redirect stubs for its `aliases` are not written, as before.
- An unknown `unpublished` value, a note over 140 characters or a date that is not `YYYY-MM-DD` stops the build and names the file.

Tests: `scripts/tests/maintenance.test.mjs` and `scripts/tests/unpublished-notice.test.mjs` (the second builds a temporary copy of the project with fixture posts; nothing is left in `content/posts`).
