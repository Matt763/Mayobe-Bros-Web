// papers-worker: serves the published past-paper PDFs and their view patches on mayobebros.com/pdf/* and mayobebros.com/view/*
// from the R2 bucket mayobe-papers. Contract: docs/past-papers-publishing.md ("Host contract"). Plain ES modules, no dependencies.
//   env.PAPERS        R2 bucket binding. Objects: pdf/<hash16>.pdf, view/<hash16>.mbv and registry.json
//   env.PDF_INDEX     "canonical" (default): every PDF carries `Link: <page>; rel="canonical"` and NO X-Robots-Tag, so Google is told the HTML page is the
//                     main version. "noindex": X-Robots-Tag: noindex and NO Link header. Never both (Google: using both is "more error prone").
//                     Exactly "noindex" (lower case) switches the second mode on.
//   env.PDF_REDIRECT  "off" (default) | "on". NOT RECOMMENDED. Only exactly "on" activates it: a browser that NAVIGATES to a PDF address is then sent
//                     to the paper's page. Google's spam policy names this pattern: cloaking is "presenting different content to users and search
//                     engines", and sneaky redirects include "showing search engines one type of content while redirecting users to something
//                     significantly different"; a redirect that depends on who asks (user agent, Referer, Sec-Fetch headers) is the risky shape,
//                     whatever the intent. With the default, everybody who opens a PDF address gets the same watermarked PDF.
//   env.ORIGIN        https://mayobebros.com (what the absolute canonical address in the Link header starts with)
// handle(request, env) is the whole Worker: tests and scripts/serve.mjs call it directly with a stand-in for env.PAPERS (papers-worker/dev/stand-in.js).
//
// Redirect (only with PDF_REDIRECT "on"), Range and HEAD, in the order the code decides them:
//   1. A request whose Sec-Fetch headers say "the browser is navigating here" (Dest document, iframe, embed or object, and Mode navigate) is answered
//      with a 302 to the page BEFORE anything else: before Range, before If-None-Match, before the bucket is touched. HEAD is treated like GET.
//      Without the switch (the default) this step does not exist: a navigation gets the file like every other request.
//   2. Everything else gets the file, with byte ranges: 206 for a satisfiable single range, 416 for an unsatisfiable one, 200 with the whole file when
//      the Range header is something we do not serve (several ranges, another unit, an invalid range, an If-Range that no longer matches), as RFC 9110 allows.
//   3. If-None-Match is checked before Range (RFC 9110, section 13.2.2): a match is a 304 even when a Range came with it.
//   4. The page's Download button saves bytes the reader already fetched (a blob) and the site puts no <a href> or <a download> to a PDF anywhere.

const HASH = '[0-9a-f]{16}';
const PDF_RE = new RegExp(`^/pdf/(${HASH})\\.pdf$`);
const VIEW_RE = new RegExp(`^/view/(${HASH})\\.mbv$`);
// a page path in the registry: /past-papers/<exam>/<subject>/<year>/ and nothing else (a corrupt registry can never become a redirect to another site or a header injection)
export const PAGE_RE = /^\/past-papers\/([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9]+(?:-[a-z0-9]+)*)\/(\d{4})\/$/;
const NAV_DEST = new Set(['document', 'iframe', 'embed', 'object']);

export const IMMUTABLE = 'public, max-age=31536000, immutable';
export const VARY = 'Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site';
const REGISTRY_TTL = 300_000; // like the results registry: the Worker looks again after 5 minutes
const REGISTRY_RETRY = 30_000; // after a failed read

/* ---------- the registry: { "<hash16>": "/past-papers/<exam>/<subject>/<year>/" } ---------- */

let memo = null; // { t, ttl, map }
let pending = null; // one read at a time per isolate

export function resetRegistry() { memo = null; pending = null; }

/** Turns the parsed registry.json into a Map hash -> page path; entries that are not a hash plus a valid page path are left out. */
export function parseRegistry(json) {
  const map = new Map();
  if (!json || typeof json !== 'object' || Array.isArray(json)) return map;
  for (const [k, v] of Object.entries(json)) if (/^[0-9a-f]{16}$/.test(k) && typeof v === 'string' && PAGE_RE.test(v)) map.set(k, v);
  return map;
}

/** Map hash -> page path. Missing, unreadable or damaged registry: an empty map (no Link header, no redirect), never an error. */
export async function getRegistry(env, now = Date.now()) {
  if (memo && now - memo.t < memo.ttl) return memo.map;
  if (pending) return pending;
  pending = (async () => {
    let map = memo ? memo.map : new Map(), ttl = REGISTRY_TTL;
    try {
      const o = await env.PAPERS.get('registry.json');
      map = o ? parseRegistry(JSON.parse(await o.text())) : new Map();
    } catch {
      ttl = REGISTRY_RETRY; // keep the last good copy, if there is one, and try again soon
    }
    memo = { t: now, ttl, map };
    return map;
  })();
  try { return await pending; } finally { pending = null; }
}

/* ---------- small helpers ---------- */

/** "mayobebros-csee-physics-2019-35df41.pdf" from the page path and the hash (the hash keeps Paper 1 and Paper 2 of one subject apart); the hash alone when the registry does not know the file. */
export function filenameFor(hash, page) {
  const m = page ? PAGE_RE.exec(page) : null;
  return m ? `mayobebros-${m[1]}-${m[2]}-${m[3]}-${hash.slice(0, 6)}.pdf` : `${hash}.pdf`;
}

/** True for a browser that is navigating to this address (typed, bookmarked, a link, a frame or an embedded object), by the Sec-Fetch headers it sets and a page cannot change. */
export function isNavigation(headers) {
  const dest = String(headers.get('Sec-Fetch-Dest') || '').toLowerCase();
  const mode = String(headers.get('Sec-Fetch-Mode') || '').toLowerCase();
  return mode === 'navigate' && NAV_DEST.has(dest);
}

/**
 * Reads a Range header against a file of `size` bytes.
 * Returns { start, end } (inclusive) for one satisfiable range, 'unsatisfiable' (answer 416), or null (not something we serve: answer 200 with the whole file).
 */
export function parseRange(header, size) {
  if (header === null || header === undefined) return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(String(header).trim());
  if (!m || (m[1] === '' && m[2] === '')) return null; // another unit, several ranges, not a range at all
  if (m[1] === '') { // suffix: the last n bytes
    const n = Number(m[2]);
    if (n === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  if (m[2] !== '') {
    const last = Number(m[2]);
    if (last < start) return null; // invalid range: ignored
    if (start >= size) return 'unsatisfiable';
    return { start, end: Math.min(last, size - 1) };
  }
  if (start >= size) return 'unsatisfiable';
  return { start, end: size - 1 };
}

const weak = (s) => String(s).trim().replace(/^W\//, '');
function noneMatch(inm, etag) {
  if (!inm) return false;
  if (inm.trim() === '*') return true;
  return inm.split(',').some((x) => weak(x) === weak(etag));
}
// If-Range holds an entity tag (strong comparison) or a date; a date is never accepted (the objects carry no Last-Modified), which only costs a whole-file answer
const ifRangeOk = (v, etag) => v === null || (v.trim() === etag && !v.trim().startsWith('W/'));

function plain(status, text, head, extra = {}) {
  return new Response(head ? null : text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex', ...extra } });
}

/* ---------- the Worker ---------- */

export async function handle(request, env, ctx) {
  try { return await route(request, env); } catch { return plain(500, 'Something went wrong. Try again in a minute.', request.method === 'HEAD', { 'Retry-After': '30' }); }
}

async function route(request, env) {
  const url = new URL(request.url);
  const pdf = PDF_RE.exec(url.pathname);
  const view = pdf ? null : VIEW_RE.exec(url.pathname);
  const head = request.method === 'HEAD';
  if (!pdf && !view) return plain(404, 'Not found', head);
  if (request.method !== 'GET' && !head) return plain(405, 'Method not allowed', false, { Allow: 'GET, HEAD' });

  const isPdf = !!pdf;
  const hash = (pdf || view)[1];
  const key = isPdf ? `pdf/${hash}.pdf` : `view/${hash}.mbv`;
  const reg = isPdf ? await getRegistry(env) : null;
  const page = reg ? reg.get(hash) || null : null;
  const origin = String(env.ORIGIN || 'https://mayobebros.com').replace(/\/+$/, '');
  const redirectOn = env.PDF_REDIRECT === 'on'; // off unless exactly "on"

  // 1. only with PDF_REDIRECT "on" (not recommended, see the top): a browser navigating to a PDF gets the paper's page (no-store: the answer depends on who asks and on the registry)
  if (isPdf && page && redirectOn && isNavigation(request.headers)) {
    return new Response(null, { status: 302, headers: { Location: page, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: VARY } });
  }

  let meta;
  try { meta = await env.PAPERS.head(key); } catch { return plain(503, 'This file is not available right now. Try again in a minute.', head, { 'Retry-After': '30' }); }
  if (!meta) return plain(404, 'Not found', head);
  const etag = meta.httpEtag || `"${meta.etag}"`;
  const size = Number(meta.size);

  // headers every answer about the file carries (200, 206, 304)
  const common = {
    'Cache-Control': IMMUTABLE,
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
  if (isPdf) {
    if (redirectOn) common.Vary = VARY; // the answer depends on the Sec-Fetch headers only while the redirect is on; otherwise a Vary would only split caches
    // one way or the other, never both: a canonical Link (indexable, folded into its page) or X-Robots-Tag: noindex
    if (env.PDF_INDEX === 'noindex') common['X-Robots-Tag'] = 'noindex';
    else if (page) common.Link = `<${origin}${page}>; rel="canonical"`;
  } else {
    common['X-Robots-Tag'] = 'noindex, nofollow';
  }

  // 3. conditional request: before Range
  if (noneMatch(request.headers.get('If-None-Match'), etag)) return new Response(null, { status: 304, headers: common });

  // 2. byte ranges
  let status = 200, start = 0, end = size - 1;
  const rangeHeader = request.headers.get('Range');
  if (rangeHeader !== null && ifRangeOk(request.headers.get('If-Range'), etag)) {
    const r = parseRange(rangeHeader, size);
    if (r === 'unsatisfiable') {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(isPdf && redirectOn ? { Vary: VARY } : {}) } });
    }
    if (r) { status = 206; start = r.start; end = r.end; }
  }
  const length = size === 0 ? 0 : end - start + 1;

  const headers = new Headers(common);
  headers.set('Content-Type', isPdf ? 'application/pdf' : 'application/octet-stream');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Content-Length', String(length));
  if (isPdf) headers.set('Content-Disposition', `inline; filename="${filenameFor(hash, page)}"`);
  if (status === 206) headers.set('Content-Range', `bytes ${start}-${end}/${size}`);

  if (head || length === 0) return new Response(null, { status, headers });
  let obj;
  try { obj = await env.PAPERS.get(key, status === 206 ? { range: { offset: start, length } } : undefined); } catch { obj = null; }
  if (!obj || !obj.body || Number(obj.size) !== size) return plain(503, 'This file is not available right now. Try again in a minute.', false, { 'Retry-After': '30' });
  return new Response(obj.body, { status, headers });
}

export default { fetch: (request, env, ctx) => handle(request, env, ctx) };
