// Newsletter routes (Phase 3). Every message goes through sendMail with kind 'news'. No visitor text is ever put in an email:
// the only visitor input is the address the mail is sent to.
//
//   POST /v1/newsletter/subscribe   { email, website (honeypot), elapsed (ms on the page) }  -> 200 { ok: true } for every valid address, whatever its state
//   POST /v1/newsletter/confirm     { token }                          -> 200 { ok: true } | 404 (one answer for every bad token)
//   POST /v1/newsletter/unsubscribe { token }                          -> 200 { ok: true } (also when already unsubscribed) | 404; one farewell per row
//   POST /v1/newsletter/one-click?t=  body List-Unsubscribe=One-Click  -> 200 for any token (RFC 8058, no Origin check, no farewell) | 400 for a wrong body
//   GET  /v1/newsletter/one-click?t=                                   -> 303 to the /newsletter/ page; changes nothing (link scanners GET)
//   runNewsletter(env, ctx, opts)  the Cron Trigger job (six runs each morning): seed guard, one email per new article per subscriber, clean-up
//   GET  /v1/admin/newsletter/announce?what=solutions   (admin) what the solutions announcement would say and who would get it; changes nothing
//   POST /v1/admin/newsletter/announce  { what: "solutions" }  (admin) queues it, once ever -> 200 { queued: true, ... } | 409 with the reason
//   GET  /v1/admin/newsletter/card      (admin) the holiday card: who would still get it; changes nothing
//   POST /v1/admin/newsletter/card      { what: "holidays-2026" }  (admin) sends it NOW, one card per active reader, a few readers per call -> { sent, left, ... }
//   newsletterAdmin(...)           the routes under /v1/admin/newsletter (admin token): the command line's and the admin app's; listed above it

import { sendMail, validEmail, CAPS } from './mail.js';
import { confirmSubscriptionEmail, welcomeEmail, subscribedEmail, farewellEmail, newPostEmail, resultsDigestEmail, guidesDigestEmail, papersDigestEmail, solutionsDigestEmail, SOLUTIONS_SUBJECT, holidayCardEmail, CARD_SUBJECT, CARD_FROM_NAME, oneLine } from './mail-templates.js';
import { GREETING_ART } from './greeting-art.js';
import { SOLUTIONS_KEY, liveSolutions, solutionsMailPosts } from './solutions.js';
import { SLUG_RE, TOKEN_RE, now, reply, fail, sha, ipHash, newToken, hit, readJson, siteOrigin, siteOf, canonicalEmail, utcDay, DAY_TTL, later, humanCheck } from './util.js';

// One neutral wording for every link problem (wrong, expired, already used, removed) and one for every limit, so an answer never says
// whether an address is on the list or which check failed.
export const NL_UNSUB_NOT_FOUND = 'Link is invalid or expired.';
const ONE_CLICK_MAX = 1024;
export const NL_NOT_FOUND = 'Link is invalid or expired.';
const TRY_LATER = 'Too many attempts. Try again later.';
const CONFIRM_DAYS = 7;
const MIN_FORM_MS = 2500;

function cleanAddress(raw) {
  const email = String(raw ?? '').trim();
  if (email.length > 254 || /\p{Cc}|\p{Cf}/u.test(email) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !validEmail(email)) return null;
  return email.toLowerCase();
}
const apiOrigin = (env) => {
  const o = String(env.API_ORIGIN || '').replace(/\/+$/, '');
  return /^https:\/\/[^/\s]+$/.test(o) || /^http:\/\/127\.0\.0\.1:\d+$/.test(o) ? o : '';
};

// A new unsubscribe token for one subscriber (only its hash is stored; it never expires). `insert` is the statement that stores it,
// so the daily sender can put it in one batch with its claim. Returns the page link for the mail body and, when API_ORIGIN is valid,
// the two headers that let a mail app unsubscribe with one POST.
async function unsubscribeParts(env, subscriberId) {
  const token = await newToken();
  const api = apiOrigin(env);
  return {
    insert: env.DB.prepare("INSERT INTO newsletter_tokens(hash, subscriber_id, kind, expires, created) VALUES(?, ?, 'unsub', NULL, ?)").bind(await sha(token), subscriberId, now()),
    pageUrl: `${siteOrigin(env)}/newsletter/#u=${token}`,
    headers: api ? { 'List-Unsubscribe': `<${api}/v1/newsletter/one-click?t=${token}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {},
  };
}
export async function unsubscribeKit(env, subscriberId) {
  const { insert, pageUrl, headers } = await unsubscribeParts(env, subscriberId);
  await insert.run();
  return { pageUrl, headers };
}

// Creates or revives the subscriber row and sends the confirmation, unless a limit says no. Runs after the answer is decided.
async function startSubscription(env, ctx, address) {
  const key = canonicalEmail(address);
  const t = now();
  await env.DB.prepare("INSERT INTO newsletter_subscribers(email, email_key, status, created) VALUES(?, ?, 'pending', ?) ON CONFLICT(email_key) DO NOTHING").bind(address, key, t).run();
  const row = await env.DB.prepare('SELECT id, status, email FROM newsletter_subscribers WHERE email_key = ?').bind(key).first();
  if (!row || row.status === 'active') return; // already subscribed: the same answer, no mail
  const revived = row.status === 'unsubscribed';
  if (revived) {
    await env.DB.batch([
      env.DB.prepare("UPDATE newsletter_subscribers SET status = 'pending', confirmed = NULL, unsubscribed = NULL, farewell_sent = 0 WHERE id = ? AND status = 'unsubscribed'").bind(row.id),
      env.DB.prepare('DELETE FROM newsletter_tokens WHERE subscriber_id = ?').bind(row.id),
    ]);
  }
  // (a still-pending address is never overwritten by a later sign-up with the same inbox key: otherwise a stranger could redirect someone else's confirmation)
  const day = utcDay();
  // 1 confirmation a day per address, so the form cannot be used to fill someone's inbox. The one exception is the sign-up that revives an unsubscribed
  // address: that row exists only because the owner of the inbox pressed Unsubscribe (the link is in their mailbox) or, since 2026-12-23, because the
  // team unsubscribed it in the admin app (POST /v1/admin/newsletter/people/:id), so a stranger gets at most one extra
  // mail per unsubscribe, and a person who unsubscribed by mistake on the day they subscribed (their one mail for today is
  // already used) can still come back, as the goodbye email promises. The slot is still counted, so the now-pending address gets no second mail today.
  const room = await hit(env, ctx, `nlem:${(await sha(`${key}|${env.HASH_SALT || 'mayobe'}`)).slice(0, 32)}:${day}`, 1, DAY_TTL);
  if (!room && !revived) return;
  if (!(await hit(env, ctx, `nlconf:${day}`, 8, DAY_TTL))) return; // 8 a day in total, so a flood leaves the news slice for articles
  const token = await newToken();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM newsletter_tokens WHERE subscriber_id = ? AND kind = 'confirm'").bind(row.id),
    env.DB.prepare("INSERT INTO newsletter_tokens(hash, subscriber_id, kind, expires, created) VALUES(?, ?, 'confirm', ?, ?)").bind(await sha(token), row.id, t + CONFIRM_DAYS * 86400000, t),
  ]);
  const m = confirmSubscriptionEmail({ confirmUrl: `${siteOrigin(env)}/newsletter/#c=${token}` }, siteOf(env));
  // always the address stored on the row, never the typed variant: a +tag or case change must not redirect someone else's confirmation
  // the key ends with a piece of this mail's own token hash: Resend refuses a reused key that comes with a different body, and an address that
  // unsubscribed and came back the same day gets a second confirmation (above), which must not share the first one's key
  await sendMail(env, ctx, { kind: 'news', to: row.email || address, ...m, key: `nl-confirm-${row.id}-${day}-${(await sha(token)).slice(0, 10)}` });
}

// One search.json entry as the data the newsletter templates take. Pictures come from the build's own email JPEGs
// (assets/email/, drawn by scripts/lib/email-images.mjs) on the https asset origin, never the share card or the WebP
// cover: post-<s>.jpg and thumb-<s>.jpg only when m (their content hash) is 8 lowercase hex, video-<s>.jpg only when w
// is. The hash is the same for every reader, so no address carries anything personal. All of it comes from the one
// search.json fetch already made: no extra subrequest. The templates check every address again (ownImage).
const HASH_RE = /^[0-9a-f]{8}$/;
function emailPost(env, p) {
  const { origin, assetOrigin } = siteOf(env);
  const title = str(p.t, 200);
  const url = `${origin}${p.u}`;
  const slug = typeof p.s === 'string' && p.s.length <= 140 && SLUG_RE.test(p.s) ? p.s : '';
  const m = slug && typeof p.m === 'string' && HASH_RE.test(p.m) ? p.m : '';
  const w = slug && typeof p.w === 'string' && HASH_RE.test(p.w) ? p.w : '';
  const alt = typeof p.a === 'string' ? oneLine(p.a.slice(0, 600)).slice(0, 150) : '';
  return {
    title, url, excerpt: str(p.e, 400), category: str(p.c, 40),
    image: m ? `${assetOrigin}/assets/email/post-${slug}.jpg?v=${m}` : '',
    thumb: m ? `${assetOrigin}/assets/email/thumb-${slug}.jpg?v=${m}` : '',
    imageAlt: alt || title,
    video: w ? { image: `${assetOrigin}/assets/email/video-${slug}.jpg?v=${w}`, url: `${url}#video-1` } : null,
  };
}

// Up to 3 of the newest articles already published, from the site's own list (empty when the list cannot be read).
async function latestPosts(env) {
  try {
    const r = await fetch(`${siteOrigin(env)}/data/search.json`, { cf: { cacheTtl: 300, cacheEverything: true } });
    if (!r.ok) return [];
    const list = await r.json();
    const today = utcDay();
    return (Array.isArray(list) ? list : [])
      .filter((p) => p && typeof p.t === 'string' && typeof p.u === 'string' && /^\/post\/[a-z0-9/-]*$/.test(p.u) && !p.u.includes('//') && typeof p.d === 'string' && p.d <= today)
      .sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0))
      .slice(0, 3)
      .map((p) => emailPost(env, p));
  } catch {
    return [];
  }
}

async function sendWelcome(env, ctx, id, address) {
  const kit = await unsubscribeKit(env, id);
  const m = welcomeEmail({ unsubscribeUrl: kit.pageUrl, latestPosts: await latestPosts(env) }, siteOf(env));
  await sendMail(env, ctx, { kind: 'news', to: address, ...m, headers: kit.headers, key: `nl-welcome-${id}` });
}

// Marks the owner of an unsubscribe token as unsubscribed. Returns the subscriber when this call made the change, else null.
async function unsubscribeByToken(env, given) {
  const givenHash = await sha(given); // always computed, so the time taken does not say whether the token has the right shape
  if (!TOKEN_RE.test(given)) return null;
  const tok = await env.DB.prepare("SELECT subscriber_id FROM newsletter_tokens WHERE hash = ? AND kind = 'unsub'").bind(givenHash).first();
  if (!tok) return null;
  const changed = await env.DB.prepare("UPDATE newsletter_subscribers SET status = 'unsubscribed', unsubscribed = ? WHERE id = ? AND status != 'unsubscribed' RETURNING id").bind(now(), tok.subscriber_id).first();
  return { changed: !!changed, id: tok.subscriber_id };
}

// At most one farewell per row: the flag is taken before the mail is sent, so a failed send is never retried.
async function sendFarewell(env, ctx, id) {
  const claimed = await env.DB.prepare('UPDATE newsletter_subscribers SET farewell_sent = 1 WHERE id = ? AND farewell_sent = 0 RETURNING email').bind(id).first();
  if (!claimed) return;
  const m = farewellEmail({ resubscribeUrl: `${siteOrigin(env)}/newsletter/` }, siteOf(env));
  await sendMail(env, ctx, { kind: 'news', to: claimed.email, ...m, key: `nl-bye-${id}` });
}

// Only the button route is limited per IP. The one-click POST is not: it comes from mail providers (Gmail, Yahoo, Outlook) whose
// few shared IPs act for millions of readers, so a per-IP limit would answer 429 and the unsubscribe would fail. The token is the
// secret (24 random bytes, only its hash stored), so guessing is pointless, and each call costs one hash and one indexed lookup.
const unsubLimit = async (request, env, ctx) => hit(env, ctx, `nlu:${await ipHash(request, env)}:${Math.floor(now() / 3600000)}`, 30, 3700);

export async function newsletterRoute(request, env, ctx, path, cors) {
  if (path === '/v1/newsletter/one-click' && request.method === 'GET') {
    const t = new URL(request.url).searchParams.get('t') || '';
    const to = `${siteOrigin(env)}/newsletter/${TOKEN_RE.test(t) ? `#u=${t}` : ''}`;
    return new Response(null, { status: 303, headers: { ...cors, Location: to, 'Cache-Control': 'no-store' } });
  }
  if (request.method !== 'POST') return null;

  if (path === '/v1/newsletter/one-click') {
    const declared = Number(request.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > ONE_CLICK_MAX) return fail('Bad request.', 400, cors);
    const raw = await request.text().catch(() => null);
    if (raw === null || raw.length > ONE_CLICK_MAX) return fail('Bad request.', 400, cors);
    const p = new URLSearchParams(raw);
    if ([...p].length !== 1 || p.get('List-Unsubscribe') !== 'One-Click') return fail('Bad request.', 400, cors);
    await unsubscribeByToken(env, new URL(request.url).searchParams.get('t') || ''); // same answer for any token
    return reply({ ok: true }, 200, cors);
  }

  if (path === '/v1/newsletter/unsubscribe') {
    if (!(await unsubLimit(request, env, ctx))) return fail(TRY_LATER, 429, cors);
    const b = await readJson(request).catch(() => null);
    const r = b && !Array.isArray(b) ? await unsubscribeByToken(env, typeof b.token === 'string' ? b.token : '') : (await sha(''), null);
    if (!r) return fail(NL_UNSUB_NOT_FOUND, 404, cors);
    if (r.changed) later(env, ctx, () => sendFarewell(env, ctx, r.id));
    return reply({ ok: true }, 200, cors);
  }

  if (path === '/v1/newsletter/subscribe') {
    const b = await readJson(request);
    // bots: a filled hidden field or a form sent faster than a person can type. Pretend it worked; nothing is stored or sent.
    // `elapsed` is measured by the browser (ms since the page loaded), so a visitor's clock that is set wrong does not matter.
    const elapsed = typeof b.elapsed === 'number' || (typeof b.elapsed === 'string' && b.elapsed.trim() !== '') ? Number(b.elapsed) : NaN;
    if (b.website || !Number.isFinite(elapsed) || elapsed < MIN_FORM_MS) return reply({ ok: true }, 200, cors);
    if (!(await humanCheck(env, request, b.tt))) return reply({ error: 'Complete the security check.', field: 'check' }, 400, cors);
    if (!env.RESEND_API_KEY) return fail('Could not subscribe. Try again later.', 503, cors); // before anything is stored
    const address = cleanAddress(b.email);
    if (!address) return reply({ error: String(b.email ?? '').trim() ? 'Email looks incorrect.' : 'Email is required.', field: 'email' }, 400, cors);
    const ih = await ipHash(request, env);
    if (!(await hit(env, ctx, `nl:${ih}:${Math.floor(now() / 3600000)}`, 3, 3700))) return fail(TRY_LATER, 429, cors);
    later(env, ctx, () => startSubscription(env, ctx, address));
    return reply({ ok: true }, 200, cors);
  }

  if (path === '/v1/newsletter/confirm') {
    const b = await readJson(request).catch(() => null);
    if (!b || Array.isArray(b)) return fail(NL_NOT_FOUND, 404, cors);
    const given = typeof b.token === 'string' ? b.token : '';
    const givenHash = await sha(given); // always computed, so the time taken does not say whether the token has the right shape
    if (!TOKEN_RE.test(given)) return fail(NL_NOT_FOUND, 404, cors);
    // one atomic claim: only one request can take the token, and an expired one is never taken
    const claimed = await env.DB.prepare("DELETE FROM newsletter_tokens WHERE hash = ? AND kind = 'confirm' AND expires > ? RETURNING subscriber_id").bind(givenHash, now()).first();
    const sub = claimed ? await env.DB.prepare("UPDATE newsletter_subscribers SET status = 'active', confirmed = ? WHERE id = ? AND status = 'pending' RETURNING id, email").bind(now(), claimed.subscriber_id).first() : null;
    if (!sub) return fail(NL_NOT_FOUND, 404, cors);
    await env.DB.prepare("DELETE FROM newsletter_tokens WHERE subscriber_id = ? AND kind = 'confirm'").bind(sub.id).run();
    later(env, ctx, () => sendWelcome(env, ctx, sub.id, sub.email));
    return reply({ ok: true }, 200, cors);
  }

  return null;
}

/* ------------------------------------------------------------------ the daily sender (Cron Trigger) */
const D = 86400000;
const FRESH_DAYS = 7; // an unknown post dated earlier than this is recorded, never emailed (renamed slug, a list that was down for a while)
const PAGE = 10;
const GAP_MS = 200; // 5 sends a second, under Resend's limit
const PENDING_DAYS = 7;
const GONE_DAYS = 30;
const DELIVERY_DAYS = 30;
const dayStr = (ms) => new Date(ms).toISOString().slice(0, 10);
const POST_PATH_RE = /^\/post\/[a-z0-9/-]*$/; // the same rule as postMeta in index.js
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// NECTA results pages (necta-<exam>-results-<year>) come in batches of a hundred or more, so they are never emailed one by one.
// A new one waits in newsletter_sent like any post, and ONE email lists the whole batch (resultsDigestEmail): a single send per reader,
// kept in newsletter_deliveries under results-digest-<queued_at of the first page of the batch>, so it goes out once to each reader
// whatever happens to the daily budget. A page added while the batch is still going out joins it for the readers not yet served; a page
// added after it is finished starts the next batch. A page older than its batch window (BATCHES, days) when first seen is recorded and not announced.
export const RESULTS_SLUG_RE = /^necta-([a-z]{2,6})-results-(\d{4})$/;
// The A-Level combination guides (jobs-for-<code>-combination) are the second kind of batch: the same rules, one email
// (guidesDigestEmail) under guides-digest-<queued_at of the first open guide>, 14 days to be announced. The two kinds never share a row:
// every query below names its own kind with inBatch() and the ordinary queue excludes all kinds with inNoBatch().
// Letters in the code: 2 to 5 (every real code has 3). Cloudflare D1 refuses a LIKE or GLOB pattern of more than 50 bytes ("LIKE or GLOB pattern
// too complex"), and the pattern for 6 letters has 51: it made `count` answer 500 and could stop a cron run (found live 2026-12-23). The rule and
// the patterns are both built from this one pair, and newsletter.test.mjs fails on any longer pattern.
const GUIDE_LETTERS = [2, 5];
export const GUIDES_SLUG_RE = new RegExp(`^jobs-for-[a-z]{${GUIDE_LETTERS}}-combination$`);
// The examination past papers (necta-<exam>-past-papers-<year>) are the third kind, and a ONE-TIME announcement: one email
// (papersDigestEmail) under the fixed key papers-digest-announcement, never one per post and never repeated. They are dated Sep-Oct 2026
// on purpose (so listings show the newest year first), so they have no freshness window (3650 days) and `seed` does NOT record them
// (the owner's order is: deploy Worker, push site, seed, cron sends the announcement). When the announcement has gone to everyone, a
// sentinel row (slug = the fixed key, seeded = 1, sent_at set) is written; from then on every later papers post is recorded as already
// handled, so new years never trigger a second email. To announce papers again, the owner deletes that sentinel row and the
// delivery rows of the key (see worker/README.md).
export const PAPERS_SLUG_RE = /^necta-([a-z]{2,6})-past-papers-(\d{4})$/;
export const PAPERS_KEY = 'papers-digest-announcement';
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
export const BATCHES = [
  { key: 'digest', re: RESULTS_SLUG_RE, globs: ['necta-*-results-[0-9][0-9][0-9][0-9]'], days: 60, prefix: 'results-digest-', title: 'New NECTA results', what: 'results pages' },
  // GLOB has no repeat count, so one pattern per code length: a slug with a hyphen in the code never matches
  { key: 'guidesDigest', re: GUIDES_SLUG_RE, globs: range(...GUIDE_LETTERS).map((n) => `jobs-for-${'[a-z]'.repeat(n)}-combination`), days: 14, prefix: 'guides-digest-', title: 'New combination guides', what: 'combination guides' },
  { key: 'papersDigest', re: PAPERS_SLUG_RE, globs: ['necta-*-past-papers-[0-9][0-9][0-9][0-9]'], days: 3650, prefix: 'papers-digest-', fixedKey: PAPERS_KEY, once: true, title: 'Past papers are now on Mayobe Bros', what: 'past papers pages' },
];
const batchOf = (slug) => BATCHES.find((b) => b.re.test(slug));
const batchKey = (b, from) => b.fixedKey || `${b.prefix}${from}`;
const inBatch = (b, col = 'slug') => `(${b.globs.map((g) => `${col} GLOB '${g}'`).join(' OR ')})`;
const inNoBatch = (col = 'slug') => BATCHES.map((b) => `NOT ${inBatch(b, col)}`).join(' AND ');

// The solutions announcement (2026-12-23): ONE email, once, that says the owner's own solutions of past papers are on the site. It is not tied
// to posts and nothing starts it by itself: only the owner's `announce solutions --yes` writes its row (slug SOLUTIONS_KEY), never a deploy,
// a push, a new post or `seed`. The daily sender then treats the open row like one more email: a claim per reader, the day's budget, the
// pause switch, the unsubscribe link. Its text comes from the live /data/solutions.json at send time; while that file cannot be read or is wrong,
// nothing is sent and the row waits. When nobody is left the row gets its sent_at and stays for good, so a second `announce` is refused and no
// clean-up can bring the email back. The file is asked for only while the row is open.
const ANNOUNCE_DAYS = 60; // open that long and the file still cannot be read: closed, so an old email cannot surprise anybody
const RESERVED = new Set([SOLUTIONS_KEY, PAPERS_KEY]); // rows of ours in newsletter_sent: a post with such a slug is ignored
const WRITE_CHUNK = 40; // statements per D1 batch (a batch counts as one subrequest)

// The site's own list of published posts, cleaned: null when it cannot be read or has no usable entry.
async function publishedPosts(env, today) {
  try {
    const r = await fetch(`${siteOrigin(env)}/data/search.json`, { cf: { cacheTtl: 300, cacheEverything: true } });
    if (!r.ok) return null;
    const list = await r.json();
    if (!Array.isArray(list)) return null;
    const seen = new Set();
    const out = list.filter((p) => p && typeof p.s === 'string' && p.s.length <= 140 && SLUG_RE.test(p.s) && !RESERVED.has(p.s)
      && typeof p.u === 'string' && p.u.length <= 300 && POST_PATH_RE.test(p.u) && !p.u.includes('//')
      && typeof p.d === 'string' && DATE_RE.test(p.d) && p.d <= today
      && !seen.has(p.s) && seen.add(p.s));
    out.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.s < b.s ? -1 : 1)); // oldest first
    return out.length ? out : null;
  } catch {
    return null;
  }
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
function postMail(env, p, unsubscribeUrl) {
  if (p.s === SOLUTIONS_KEY) return solutionsDigestEmail({ posts: solutionsMailPosts(p.solutions, siteOf(env).origin), unsubscribeUrl }, siteOf(env));
  if (p.digest && p.batch.key === 'papersDigest') {
    const { origin } = siteOf(env);
    const posts = p.digest.map((x) => { const m = PAPERS_SLUG_RE.exec(x.s); return { exam: m[1], year: Number(m[2]), url: `${origin}${x.u}` }; });
    return papersDigestEmail({ posts, unsubscribeUrl }, siteOf(env));
  }
  if (p.digest && p.batch.key === 'guidesDigest') {
    // emailPost is built from the search.json entry already in hand: no extra request
    const posts = p.digest.map((x) => { const e = emailPost(env, x); return { title: e.title, excerpt: e.excerpt, url: e.url, image: e.thumb, imageAlt: e.imageAlt }; });
    return guidesDigestEmail({ posts, unsubscribeUrl }, siteOf(env));
  }
  if (p.digest) {
    const { origin } = siteOf(env);
    const posts = p.digest.map((x) => { const m = RESULTS_SLUG_RE.exec(x.s); return { exam: m[1], year: Number(m[2]), url: `${origin}${x.u}` }; });
    return resultsDigestEmail({ posts, unsubscribeUrl }, siteOf(env));
  }
  return newPostEmail({ post: emailPost(env, p), unsubscribeUrl }, siteOf(env));
}

// Free plan: 50 subrequests per invocation, and every D1 query (a db.batch counts as one) and every fetch is one
// (developers.cloudflare.com/workers/platform/limits/ and /d1/platform/limits/, checked 2026-11-07). The run counts its own and stops
// at this ceiling, leaving room to spare. A send costs at most SEND_COST: claim+token batch, takeBudget, the Resend fetch, giveBack
// (only after a 429/5xx/timeout), mark or release, and the post's closing update. About 9 sends fit in one run, so the cron fires six
// times in the sending window (wrangler.jsonc) and ARTICLE_CAP (25 of the 35-a-day news slice) still bounds the day: about 25
// subscribers per article per day.
const SUBREQUEST_CEILING = 45;
// Article emails stop when the day's news slice reaches CAPS.news - NEWS_RESERVE (25 of 35). The cron runs at the start of the UTC
// budget day, so without a reserve a backlog would use the whole slice every morning and no confirmation, welcome or goodbye could go
// out for the rest of the day. Those still use the full slice.
export const NEWS_RESERVE = 10;
export const ARTICLE_CAP = CAPS.news - NEWS_RESERVE;
const SEND_COST = 6;

// env.DB with a counter: each first/all/run and each batch adds one.
function metered(db, meter) {
  const wrap = (st) => ({
    inner: st,
    bind: (...a) => wrap(st.bind(...a)),
    first: (...a) => { meter.n++; return st.first(...a); },
    all: (...a) => { meter.n++; return st.all(...a); },
    run: (...a) => { meter.n++; return st.run(...a); },
  });
  return { prepare: (sql) => wrap(db.prepare(sql)), batch: (list) => { meter.n++; return db.batch(list.map((x) => x.inner || x)); } };
}

// Deletes what is no longer needed, in one batch; returns the number of rows removed.
async function cleanUp(env, t) {
  // pending rows older than 7 days with no live confirm token (a row revived by a new sign-up keeps its old `created` but has a fresh token)
  const stalePending = "SELECT id FROM newsletter_subscribers s WHERE s.status = 'pending' AND s.created < ?1 AND NOT EXISTS (SELECT 1 FROM newsletter_tokens k WHERE k.subscriber_id = s.id AND k.kind = 'confirm' AND k.expires > ?2)";
  const gone = "SELECT id FROM newsletter_subscribers WHERE status = 'unsubscribed' AND unsubscribed < ?1";
  const pc = t - PENDING_DAYS * D;
  const gc = t - GONE_DAYS * D;
  const q = (sql, ...a) => env.DB.prepare(`${sql} RETURNING 1`).bind(...a);
  const out = await env.DB.batch([
    q(`DELETE FROM newsletter_tokens WHERE subscriber_id IN (${stalePending})`, pc, t),
    q(`DELETE FROM newsletter_subscribers WHERE id IN (${stalePending})`, pc, t),
    q("DELETE FROM newsletter_tokens WHERE kind = 'confirm' AND expires < ?1", t),
    q(`DELETE FROM newsletter_tokens WHERE subscriber_id IN (${gone})`, gc),
    q(`DELETE FROM newsletter_deliveries WHERE subscriber_id IN (${gone})`, gc),
    q(`DELETE FROM newsletter_subscribers WHERE id IN (${gone})`, gc),
    q('DELETE FROM manage_links WHERE expires IS NOT NULL AND expires < ?1', t), // emailed comment links and device tokens that have run out
    // newsletter_sent itself is never purged: it is what stops a post from being sent again
    q('DELETE FROM newsletter_deliveries WHERE slug IN (SELECT slug FROM newsletter_sent WHERE sent_at IS NOT NULL AND sent_at < ?1)', t - DELIVERY_DAYS * D),
  ]);
  return out.reduce((n, r) => n + (r?.results?.length || 0), 0);
}

// The cron job (several runs a day). Seeds on the first run (nothing old is ever mass-mailed), records old unknown posts without sending,
// then sends each new post once per subscriber: every send is claimed in newsletter_deliveries first, so an overlapping run or a crash
// never sends twice. mode 'dry' writes nothing and sends nothing; 'seed' records posts and cleans up but sends nothing. Never throws.
// opts.subrequestLimit replaces SUBREQUEST_CEILING (tests only).
export async function runNewsletter(env, ctx, opts = {}) {
  const report = { paused: env.NEWSLETTER_SEND !== 'true', seeded: [], tooOld: [], posts: [], stopped: null, purged: 0 };
  const mode = opts.mode === 'dry' || opts.mode === 'seed' ? opts.mode : 'send';
  const dry = mode === 'dry';
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const meter = { n: 0, limit: Number.isFinite(opts.subrequestLimit) ? opts.subrequestLimit : SUBREQUEST_CEILING };
  const t = Number.isFinite(opts.now) ? opts.now : now();
  let menv = env;
  try {
    menv = { ...env, DB: metered(env.DB, meter) };
  } catch (err) {
    console.error('newsletter: no database', err && err.message ? err.message : err);
    return report;
  }
  // clean-up first and on its own, so a failure later in the run can never skip it
  if (!dry) {
    try { report.purged = await cleanUp(menv, t); } catch (err) { console.error('newsletter clean-up failed', err && err.message ? err.message : err); }
  }
  try {
    meter.n++; // the list fetch
    const list = await publishedPosts(env, dayStr(t));
    if (!list) {
      report.stopped = 'no-list';
      console.error('newsletter: the post list could not be read or had no valid entry; nothing recorded or sent');
    } else {
      await sendRun(menv, ctx, report, list, { t, dry, mode, sleep, meter });
    }
  } catch (err) {
    if (!report.stopped) report.stopped = 'error';
    console.error('newsletter run failed', err && err.message ? err.message : err);
  }
  // the holiday card for readers who joined since it went out: after the articles, on its own, only while it is open (the variable HOLIDAY_CARD "off" stops it early)
  if (mode === 'send' && !report.paused && env.HOLIDAY_CARD !== 'off' && cardOpen(t) && env.RESEND_API_KEY && apiOrigin(env) && !['rate', 'budget'].includes(report.stopped)) {
    try { report.card = await sendCards(menv, ctx, { t, sleep, room: (cost) => meter.n + cost <= meter.limit, spend: () => { meter.n++; } }); } catch (err) { console.error('newsletter: the holiday card failed', err && err.message ? err.message : err); }
  }
  console.log(`newsletter: ${JSON.stringify({ mode, ...report, seeded: report.seeded.length, subrequests: meter.n })}`);
  return report;
}

const insertSent = (DB, p, t, seeded) => DB.prepare('INSERT OR IGNORE INTO newsletter_sent(slug, title, queued_at, sent_at, seeded) VALUES(?, ?, ?, ?, ?)').bind(p.s, str(p.t, 200), t, seeded ? t : null, seeded ? 1 : 0);

async function sendRun(env, ctx, report, list, { t, dry, mode, sleep, meter }) {
  const DB = env.DB;
  const known = new Map((await DB.prepare('SELECT slug, queued_at, sent_at, seeded FROM newsletter_sent').all()).results.map((r) => [r.slug, r]));
  // the solutions announcement is not a post: out of the list, so none of the rules for posts below can record, close or count it
  const announcement = known.get(SOLUTIONS_KEY);
  known.delete(SOLUTIONS_KEY);
  // (2) first run ever: record every listed post as already handled, send nothing. If that first list is valid but partial (a build
  // that wrote only some posts), the missing ones count as new on the next good run; the 7-day rule below limits that to last week's posts.
  if (!known.size) {
    report.seeded = list.map((p) => p.s);
    if (!dry) await DB.batch(list.map((p) => insertSent(DB, p, t, true)));
    return;
  }
  // the first day a post may still be announced: 7 days for an ordinary post, the batch's own window for a batch page
  const fromOf = (slug) => dayStr(t - (batchOf(slug)?.days ?? FRESH_DAYS) * D);
  const unknown = list.filter((p) => !known.has(p.s));
  // (3) an unknown post older than 7 days (a renamed slug, or a list that was down) is recorded and never emailed. A post renamed within
  // 7 days of its date is NOT caught (search.json carries no aliases): it would be sent again under the new slug. Do not rename a post in
  // its first week.
  // A once-only batch (past papers) whose announcement has already gone out: every later page is recorded, never announced.
  const onceDone = (slug) => { const k = batchOf(slug); return !!(k?.once && known.get(k.fixedKey)?.sent_at); };
  const old = unknown.filter((p) => p.d < fromOf(p.s) || onceDone(p.s));
  report.tooOld = old.map((p) => p.s);
  const fresh = unknown.filter((p) => !old.includes(p));
  const bySlug = new Map(list.map((p) => [p.s, p]));
  const writes = old.map((p) => insertSent(DB, p, t, true));
  // seed (the owner, right before switching sending on): every listed post not yet recorded counts as handled, also last week's
  if (mode === 'seed') {
    // the once-only announcement (past papers) is exempt: seeding must not swallow it
    const toSeed = fresh.filter((p) => !batchOf(p.s)?.once);
    for (const p of toSeed) writes.push(insertSent(DB, p, t, true));
    report.seeded = toSeed.map((p) => p.s);
  }
  // (4)
  const sending = mode !== 'seed' && (!report.paused || dry); // dry reports what it would send even while paused
  if (sending && !dry) {
    if (!apiOrigin(env)) report.stopped = 'no-api-origin';
    else if (!env.RESEND_API_KEY) report.stopped = 'no-key';
  }
  const queueing = sending && !report.stopped;
  if (queueing) {
    // (5) queue new posts. A queued post that has left the list (unpublished) is not sent; after 7 days it is closed so it cannot come back.
    for (const p of fresh) writes.push(insertSent(DB, p, t, false));
    for (const r of known.values()) if (r.sent_at === null && !bySlug.has(r.slug) && r.queued_at < t - (batchOf(r.slug)?.days ?? FRESH_DAYS) * D) writes.push(DB.prepare('UPDATE newsletter_sent SET sent_at = ? WHERE slug = ? AND sent_at IS NULL').bind(t, r.slug));
  }
  if (!dry) for (let i = 0; i < writes.length; i += WRITE_CHUNK) await DB.batch(writes.slice(i, i + WRITE_CHUNK));
  if (report.stopped) { console.error(`newsletter: ${report.stopped === 'no-key' ? 'RESEND_API_KEY is not set' : 'API_ORIGIN is missing or not https'}; nothing sent`); return; }
  if (!queueing) return;

  // From the snapshot (no second read). A run started at the same moment may have queued the same slug a few ms apart; harmless.
  const open = [...known.values()].filter((r) => r.sent_at === null && !r.seeded);
  const queue = [...open.filter((r) => !batchOf(r.slug)), ...fresh.filter((p) => !batchOf(p.s)).map((p) => ({ slug: p.s, queued_at: t }))];
  // The batch pages still waiting (queued earlier or just now, and still on the list) go out as ONE email per kind, under one key.
  for (const kind of BATCHES) {
    const batch = [...open.filter((r) => batchOf(r.slug) === kind), ...fresh.filter((p) => batchOf(p.s) === kind).map((p) => ({ slug: p.s, queued_at: t }))].filter((r) => bySlug.has(r.slug));
    if (!batch.length) continue;
    let from = Math.min(...batch.map((r) => r.queued_at));
    const upTo = Math.max(...batch.map((r) => r.queued_at));
    // The key is the earliest open row of this kind IN THE DATABASE (read after the writes), so two runs that overlap, or a later run on
    // another day, name the same email and each reader is claimed for it once.
    if (!dry) { const q = (await DB.prepare(`SELECT MIN(queued_at) AS q FROM newsletter_sent WHERE sent_at IS NULL AND seeded = 0 AND ${inBatch(kind)}`).first())?.q; if (Number.isFinite(q)) from = q; }
    const posts = batch.map((r) => bySlug.get(r.slug)).sort((a, b) => (a.s < b.s ? -1 : 1));
    const digest = { s: batchKey(kind, from), t: kind.title, d: dayStr(from), digest: posts, upTo, batch: kind };
    bySlug.set(digest.s, digest);
    queue.push({ slug: digest.s, queued_at: from });
    report[kind.key] = { slug: digest.s, posts: posts.length };
  }
  if (announcement && announcement.sent_at === null) {
    if (meter.n >= meter.limit) { report.stopped = 'subrequests'; return; }
    meter.n++; // the file
    const solutions = await liveSolutions(siteOrigin(env));
    if (solutions.error) {
      // not this email, but everything else goes on
      report.announcement = { slug: SOLUTIONS_KEY, waiting: solutions.error };
      console.error(`newsletter: the solutions announcement waits, /data/solutions.json cannot be used: ${solutions.error}`);
      if (!dry && announcement.queued_at < t - ANNOUNCE_DAYS * D) await DB.prepare('UPDATE newsletter_sent SET sent_at = ? WHERE slug = ? AND sent_at IS NULL').bind(t, SOLUTIONS_KEY).run();
    } else {
      report.announcement = { slug: SOLUTIONS_KEY, solutions: solutions.total };
      bySlug.set(SOLUTIONS_KEY, { s: SOLUTIONS_KEY, d: dayStr(announcement.queued_at), solutions });
      queue.push({ slug: SOLUTIONS_KEY, queued_at: announcement.queued_at });
    }
  }
  const todo = queue.filter((r) => bySlug.has(r.slug)).sort((a, b) => {
    const x = bySlug.get(a.slug), y = bySlug.get(b.slug);
    return x.d < y.d ? -1 : x.d > y.d ? 1 : a.slug < b.slug ? -1 : 1;
  });

  const eligible = "FROM newsletter_subscribers s WHERE s.status = 'active' AND s.confirmed <= ? AND NOT EXISTS (SELECT 1 FROM newsletter_deliveries d WHERE d.slug = ? AND d.subscriber_id = s.id)";
  const room = (cost) => meter.n + cost <= meter.limit;
  let calls = 0; // Resend calls in this run: at most ARTICLE_CAP, whatever happens to the budget (a 429 or 5xx gives its unit back)
  for (const row of todo) {
    const p = bySlug.get(row.slug);
    const stat = { slug: p.s, recipients: 0, sent: 0, skipped: 0, failed: 0 };
    if (p.digest) stat.posts = p.digest.length;
    if (p.s === SOLUTIONS_KEY) stat.solutions = p.solutions.total;
    report.posts.push(stat);
    if (dry) {
      if (!room(1)) { report.posts.pop(); report.stopped = 'subrequests'; return; } // a week of posts at most, but keep the run under the limit
      stat.recipients = (await DB.prepare(`SELECT COUNT(*) AS n ${eligible}`).bind(row.queued_at, p.s).first())?.n || 0;
      continue;
    }
    let after = 0;
    for (;;) {
      if (!room(1 + SEND_COST)) { report.stopped = 'subrequests'; return; }
      // one read per page: who is left, and whether the address is on the do-not-email list
      const page = (await DB.prepare(`SELECT s.id, s.email, EXISTS (SELECT 1 FROM suppressed x WHERE x.email = s.email) AS sup ${eligible} AND s.id > ? ORDER BY s.id LIMIT ${PAGE}`).bind(row.queued_at, p.s, after).all()).results;
      if (!page.length) break;
      for (const s of page) {
        if (s.sup) {
          if (!room(2)) { report.stopped = 'subrequests'; return; }
          after = s.id;
          await DB.prepare("INSERT OR IGNORE INTO newsletter_deliveries(slug, subscriber_id, status, at) VALUES(?, ?, 'skipped', ?)").bind(p.s, s.id, now()).run();
          stat.recipients++; stat.skipped++;
          continue;
        }
        if (calls >= ARTICLE_CAP) { report.stopped = 'budget'; return; }
        if (!room(SEND_COST)) { report.stopped = 'subrequests'; return; }
        after = s.id;
        if (calls > 0) await sleep(GAP_MS);
        // One batch: the claim (which re-checks that the subscriber is still active and not suppressed, so someone who left since the
        // page was read gets nothing) and the unsubscribe token for this email. If the claim is lost to another run the token row is
        // simply never mailed; it is deleted with the subscriber.
        const kit = await unsubscribeParts(env, s.id);
        const [claim] = await DB.batch([
          DB.prepare("INSERT OR IGNORE INTO newsletter_deliveries(slug, subscriber_id, status, at) SELECT ?, s.id, 'claimed', ? FROM newsletter_subscribers s WHERE s.id = ? AND s.status = 'active' AND NOT EXISTS (SELECT 1 FROM suppressed x WHERE x.email = s.email) RETURNING subscriber_id").bind(p.s, now(), s.id),
          kit.insert,
        ]);
        if (!claim?.results?.length) continue;
        stat.recipients++;
        const release = () => DB.prepare("DELETE FROM newsletter_deliveries WHERE slug = ? AND subscriber_id = ? AND status = 'claimed'").bind(p.s, s.id).run();
        const mark = (status) => DB.prepare('UPDATE newsletter_deliveries SET status = ?, at = ? WHERE slug = ? AND subscriber_id = ?').bind(status, now(), p.s, s.id).run();
        let res;
        try {
          const m = postMail(env, p, kit.pageUrl);
          meter.n++; // the Resend fetch
          res = await sendMail(env, ctx, { kind: 'news', to: s.email, ...m, headers: kit.headers, key: `nl-post-${p.s}-${s.id}`, suppressionChecked: true, budgetLimit: ARTICLE_CAP });
        } catch (err) {
          await release(); // nothing reached Resend
          throw err;
        }
        // nothing reached Resend: give the claim back and end the run
        if (res.error === 'local') { await release(); report.stopped = 'error'; return; }
        if (res.skipped === 'budget') { await release(); report.stopped = 'budget'; return; }
        if (res.skipped === 'bad-address' || res.skipped === 'suppressed') { stat.skipped++; await mark('skipped'); continue; }
        if (res.skipped) { await release(); report.stopped = 'no-key'; return; }
        calls++;
        if (res.ok) { stat.sent++; await mark('sent'); continue; }
        if (res.status === 429) { await release(); report.stopped = 'rate'; return; }
        stat.failed++; await mark('failed'); // 5xx, thrown, timed out: Resend may have taken it, so never retried
      }
    }
    // (7) nobody left for this post (for the results email: for every results page that was in it)
    if (p.digest) {
      await DB.prepare(`UPDATE newsletter_sent SET sent_at = ? WHERE sent_at IS NULL AND seeded = 0 AND queued_at <= ? AND ${inBatch(p.batch)}`).bind(now(), p.upTo).run();
      // the one-time announcement is finished: the sentinel row makes every later page of this kind count as already handled
      if (p.batch.once) await DB.prepare("INSERT INTO newsletter_sent(slug, title, queued_at, sent_at, seeded) VALUES(?, ?, ?, ?, 1) ON CONFLICT(slug) DO UPDATE SET sent_at = excluded.sent_at").bind(p.batch.fixedKey, str(p.batch.title, 200), row.queued_at, now()).run();
    }
    else await DB.prepare('UPDATE newsletter_sent SET sent_at = ? WHERE slug = ? AND sent_at IS NULL').bind(now(), p.s).run();
  }
}

// ---- owner tools (behind isAdmin in index.js) ----
// Few D1 calls each: the Free plan allows 50 per invocation, and a db.batch counts as one.
//
// For the command line (scripts/newsletter.mjs):
//   GET  /v1/admin/newsletter?status=&limit=&offset=   GET /v1/admin/newsletter/count
//   POST /v1/admin/newsletter/remove { email }         POST /v1/admin/newsletter/run { mode: 'dry' | 'seed' } or { mode: 'send', confirm: 'send-now' }
// For the admin app (through the CMS Worker); the table column `source` (migration 0012) says how a row reached the list:
//   GET  /v1/admin/newsletter/people?view=active|pending|unsubscribed|all&q=&before=<id>&limit=<1..100, 50 unless given>
//        -> { view, rows: [{ id, email, status, source, at, confirmedAt, unsubscribedAt }], next, counts: { active, pending, unsubscribed } }
//        newest first; `next` is the id to give as `before` for the next page, or null; q is a part of the address (at most 100
//        characters, else 400), any letter case, every character taken as itself; an unknown view answers as 'active'
//   GET  /v1/admin/newsletter/feed?since=<ms>          -> { latest, fresh, total, counts }
//        latest = now - 10 s. fresh = readers who confirmed on the site (source 'site', still active) after `since` and up to
//        `latest`; without `since` it is 0 (a baseline). The caller keeps `latest` and gives it as the next `since`.
//        `since` must be a whole number of 0 to Number.MAX_SAFE_INTEGER in digits, once: anything else (also an empty one) is a 400
//   POST /v1/admin/newsletter/add { emails: [1..50 strings], welcome: boolean, source: 'manual' | 'import', again?: boolean }
//        -> { results: [{ email, outcome, mail }], mailed, notMailed }   one result per address given, in the order given
//        outcome: added | confirmed | already | invalid | unsubscribed | resubscribed | suppressed    mail: sent | skipped | none
//        (addPeople below has the rules). 400 for any other body, and for more than 5 addresses with welcome on
//   POST /v1/admin/newsletter/people/:id { action: 'unsubscribe' | 'remove' }   -> { ok: true } | 404 | 400
const NL_STATUSES = ['active', 'pending', 'unsubscribed'];

// The solutions announcement, as the owner sees it: GET is the preview (writes nothing), POST queues it. Both read the live file.
const announcementRow = (DB) => DB.prepare('SELECT queued_at, sent_at FROM newsletter_sent WHERE slug = ?').bind(SOLUTIONS_KEY).first();
// "finished", not "sent": it also closes unsent when the list stays unreadable for 60 days, and the send records are cleaned away later, so nobody can tell afterwards
const already = (row) => (row.sent_at === null ? `Already queued on ${dayStr(row.queued_at)}. Nothing was changed.` : `Already finished on ${dayStr(row.sent_at)}. It goes out only once. Nothing was changed.`);
async function announceSolutions(request, env, url, cors) {
  const DB = env.DB;
  const post = request.method === 'POST';
  if ((post ? (await readJson(request))?.what : url.searchParams.get('what')) !== 'solutions') return fail('what must be "solutions".', 400, cors);
  const row = await announcementRow(DB);
  if (post && row) return fail(already(row), 409, cors);
  const list = await liveSolutions(siteOrigin(env));
  if (post && list.error) return fail(`/data/solutions.json on the live site cannot be used: ${list.error}. Nothing was queued.`, 409, cors);
  const t = now();
  // who would get it: the same rule as the sender, without the addresses on the do-not-email list
  const who = await DB.prepare(`SELECT
      (SELECT COUNT(*) FROM newsletter_subscribers s WHERE s.status = 'active' AND s.confirmed <= ?2 AND NOT EXISTS (SELECT 1 FROM suppressed x WHERE x.email = s.email) AND NOT EXISTS (SELECT 1 FROM newsletter_deliveries d WHERE d.slug = ?1 AND d.subscriber_id = s.id)) AS readers,
      (SELECT COUNT(*) FROM newsletter_deliveries d WHERE d.slug = ?1 AND d.status IN ('claimed','sent')) AS sent`).bind(SOLUTIONS_KEY, row ? row.queued_at : t).first();
  const readers = row && row.sent_at !== null ? 0 : who?.readers || 0;
  const exams = [];
  for (const y of list.years || []) {
    let x = exams.find((e) => e.exam === y.exam);
    if (!x) exams.push(x = { exam: y.exam, solutions: 0, years: {} });
    x.solutions += y.solutions;
    x.years[y.year] = y.solutions;
  }
  const facts = { slug: SOLUTIONS_KEY, subject: SOLUTIONS_SUBJECT, total: list.total || 0, updated: list.updated || null, exams, readers, paused: env.NEWSLETTER_SEND !== 'true', articleCap: ARTICLE_CAP };
  if (!post) return reply({ ...facts, state: !row ? 'none' : row.sent_at === null ? 'queued' : 'sent', queuedAt: row?.queued_at ?? null, sentAt: row?.sent_at ?? null, sent: who?.sent || 0, problem: list.error || null }, 200, cors);
  if (!readers) return fail('No reader would get it now, and it can be sent only once. Nothing was queued.', 409, cors);
  // two calls at the same moment: only one of them inserts the row
  const put = await DB.prepare('INSERT OR IGNORE INTO newsletter_sent(slug, title, queued_at, sent_at, seeded) VALUES(?, ?, ?, NULL, 0)').bind(SOLUTIONS_KEY, SOLUTIONS_SUBJECT, t).run();
  if (put?.meta?.changes !== 1) { const other = await announcementRow(DB); return fail(other ? already(other) : 'It could not be queued. Nothing was changed.', 409, cors); }
  return reply({ ...facts, queued: true, queuedAt: t }, 200, cors);
}
const PEOPLE_VIEWS = [...NL_STATUSES, 'all'];
const PEOPLE_PAGE = 50;
const PEOPLE_MAX = 100;
const Q_MAX = 100;
const FEED_LAG_MS = 10000; // a confirmation is stamped a moment before its row is written: the feed stops 10 s short of now so none is missed
const ADD_MAX = 50; // addresses in one request
const ADD_MAIL_MAX = 5; // ... when each gets an email (they are sent inside the request, so the answer can say what was sent)
const ADD_LENGTH = 320; // characters one given address may have (longer is a malformed request; an address itself stops at 254)
const ADD_BODY = 20000; // characters: 50 addresses of 320 and the JSON around them
const ADD_SOURCES = ['manual', 'import'];
const ADD_ROWS = 40; // new rows per INSERT: 2 values each and 2 shared, under D1's 100 bound values a statement
const NO_PERSON = 'No such subscriber.';
const COUNTS_SQL = 'SELECT status, COUNT(*) AS n FROM newsletter_subscribers GROUP BY status';
const countsOf = (res) => {
  const c = Object.fromEntries((res?.results || []).map((r) => [r.status, Number(r.n) || 0]));
  return { active: c.active || 0, pending: c.pending || 0, unsubscribed: c.unsubscribed || 0 };
};
const msOrNull = (v) => (v === null || v === undefined ? null : Number(v));
const personOf = (r) => ({ id: Number(r.id), email: String(r.email), status: String(r.status), source: String(r.source || 'site'), at: Number(r.created) || 0, confirmedAt: msOrNull(r.confirmed), unsubscribedAt: msOrNull(r.unsubscribed) });
// A whole number from the address, kept inside min..max; `def` when it is missing or not a whole number (as src/comment-feed.js reads its own).
const intOf = (v, def, min, max) => {
  const n = v === null || v === '' ? NaN : Number(v);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : def;
};
const marks = (n) => Array(n).fill('?').join(', ');
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// The "you are subscribed" email for an address the team added. True when Resend took it; never throws. The key carries the time
// of the change: one row can be added, leave and be added back on the same day, and Resend refuses a reused key that comes with
// another body (each mail has its own unsubscribe link).
async function sendSubscribed(env, ctx, id, address, t) {
  if (!env.RESEND_API_KEY) return false; // mail is off: make no link for a mail that cannot go
  try {
    const kit = await unsubscribeKit(env, id);
    const m = subscribedEmail({ unsubscribeUrl: kit.pageUrl }, siteOf(env));
    const r = await sendMail(env, ctx, { kind: 'news', to: address, ...m, headers: kit.headers, key: `nl-added-${id}-${t}` });
    return r.ok === true;
  } catch (err) {
    console.error('newsletter: the subscribed email failed', err && err.message ? err.message : err);
    return false;
  }
}

// POST /v1/admin/newsletter/add: the team puts addresses on the list by hand, with no confirm step. Each given address is cleaned
// like the public form's (cleanAddress) and is one inbox by the same key (canonicalEmail):
//   not an address                -> 'invalid' (answered with the given text cut to 254 characters), nothing stored
//   the same inbox twice          -> 'already' for the repeat
//   on the do-not-email list      -> 'suppressed' (the address given, or the address stored on its row), nothing stored or changed
//   not on the list               -> 'added': active at once, confirmed = created = now, source as given
//   pending                       -> 'confirmed': active, confirmed = now, its confirm links deleted, source kept
//   active                        -> 'already', nothing changes
//   unsubscribed                  -> 'unsubscribed' and nothing changes; only with again: true 'resubscribed': active again, confirmed =
//                                    now, unsubscribed and the goodbye flag cleared, source as given, its old links deleted
// confirmed = now is what keeps old articles away: the daily sender mails an article only to rows with confirmed <= the time the
// article was queued, so a row added here never gets one announced before it was added.
// welcome: true sends each added / confirmed / resubscribed address one subscribedEmail (kind 'news', so the daily budget applies),
// to the address stored on the row; mail is 'sent' or, when the send was skipped or failed, 'skipped' (it is not retried: the next
// add finds the row active). D1 calls: one batch to read the rows and the do-not-email list, one batch to write; then, per mail,
// the link, sendMail's own do-not-email check and the budget. A write that lost a race (the row changed between the read and the
// write, for example the reader confirmed at that moment) changes nothing and is answered 'already'.
async function addPeople(request, env, ctx, cors) {
  const b = await readJson(request, ADD_BODY);
  const given = b.emails;
  if (Array.isArray(b) || !Array.isArray(given) || given.length < 1 || given.length > ADD_MAX || !given.every((e) => typeof e === 'string' && e.length <= ADD_LENGTH)) return fail(`emails must be a list of 1 to ${ADD_MAX} addresses.`, 400, cors);
  if (!ADD_SOURCES.includes(b.source)) return fail('source must be "manual" or "import".', 400, cors);
  if (typeof b.welcome !== 'boolean') return fail('welcome must be true or false.', 400, cors);
  if (b.again !== undefined && typeof b.again !== 'boolean') return fail('again must be true or false.', 400, cors);
  if (b.welcome && given.length > ADD_MAIL_MAX) return fail(`With welcome on, give at most ${ADD_MAIL_MAX} addresses.`, 400, cors);
  const DB = env.DB;
  const t = now();
  const seen = new Set();
  // one item per address given, in the order given; `key` only on those still to be looked up
  const items = given.map((raw) => {
    const email = cleanAddress(raw);
    if (!email) return { email: raw.slice(0, 254), outcome: 'invalid' };
    const key = canonicalEmail(email);
    if (seen.has(key)) return { email, outcome: 'already' };
    seen.add(key);
    return { email, key, to: email };
  });
  const asked = items.filter((x) => x.key);
  if (asked.length) {
    const [have, stopped] = await DB.batch([
      DB.prepare(`SELECT s.id, s.email, s.email_key, s.status, EXISTS (SELECT 1 FROM suppressed x WHERE x.email = s.email) AS sup FROM newsletter_subscribers s WHERE s.email_key IN (${marks(asked.length)})`).bind(...asked.map((x) => x.key)),
      DB.prepare(`SELECT email FROM suppressed WHERE email IN (${marks(asked.length)})`).bind(...asked.map((x) => x.email)),
    ]);
    const rowOf = new Map((have.results || []).map((r) => [r.email_key, r]));
    const noMail = new Set((stopped.results || []).map((r) => r.email));
    for (const x of asked) {
      const row = rowOf.get(x.key);
      if (row) { x.id = row.id; x.to = row.email; } // mail goes to the address on the row, never to a typed variant
      if (noMail.has(x.email) || row?.sup) x.outcome = 'suppressed';
      else if (!row) x.plan = 'added';
      else if (row.status === 'pending') x.plan = 'confirmed';
      else if (row.status === 'active') x.outcome = 'already';
      else if (b.again === true) x.plan = 'resubscribed';
      else x.outcome = 'unsubscribed';
    }
    const planned = (plan) => asked.filter((x) => x.plan === plan);
    const ids = (list) => list.map((x) => x.id);
    // One batch (one transaction). Every statement applies only to rows still in the state that was read, and RETURNING says which did.
    const writes = [];
    const fresh = planned('added');
    for (let i = 0; i < fresh.length; i += ADD_ROWS) {
      const part = fresh.slice(i, i + ADD_ROWS);
      writes.push(DB.prepare(`INSERT INTO newsletter_subscribers(email, email_key, status, created, confirmed, source) VALUES ${part.map((_, n) => `(?${2 * n + 3}, ?${2 * n + 4}, 'active', ?1, ?1, ?2)`).join(', ')} ON CONFLICT(email_key) DO NOTHING RETURNING id, email_key`)
        .bind(t, b.source, ...part.flatMap((x) => [x.email, x.key])));
    }
    const waiting = planned('confirmed');
    if (waiting.length) {
      writes.push(DB.prepare(`DELETE FROM newsletter_tokens WHERE kind = 'confirm' AND subscriber_id IN (SELECT id FROM newsletter_subscribers WHERE status = 'pending' AND id IN (${marks(waiting.length)}))`).bind(...ids(waiting)));
      writes.push(DB.prepare(`UPDATE newsletter_subscribers SET status = 'active', confirmed = ? WHERE status = 'pending' AND id IN (${marks(waiting.length)}) RETURNING id, email_key`).bind(t, ...ids(waiting)));
    }
    const back = planned('resubscribed');
    if (back.length) {
      writes.push(DB.prepare(`DELETE FROM newsletter_tokens WHERE subscriber_id IN (SELECT id FROM newsletter_subscribers WHERE status = 'unsubscribed' AND id IN (${marks(back.length)}))`).bind(...ids(back)));
      writes.push(DB.prepare(`UPDATE newsletter_subscribers SET status = 'active', confirmed = ?, unsubscribed = NULL, farewell_sent = 0, source = ? WHERE status = 'unsubscribed' AND id IN (${marks(back.length)}) RETURNING id, email_key`).bind(t, b.source, ...ids(back)));
    }
    const changed = new Map(); // email_key -> id, for every row this request really wrote
    if (writes.length) for (const res of await DB.batch(writes)) for (const r of res?.results || []) if (r.email_key) changed.set(r.email_key, r.id);
    for (const x of asked) {
      if (!x.plan) continue;
      if (changed.has(x.key)) { x.outcome = x.plan; x.id = changed.get(x.key); } else x.outcome = 'already';
    }
  }
  let mails = 0;
  for (const x of items) {
    x.mail = 'none';
    if (!b.welcome || !['added', 'confirmed', 'resubscribed'].includes(x.outcome)) continue;
    if (mails++ > 0) await pause(GAP_MS); // the daily sender's pace, under Resend's limit
    x.mail = (await sendSubscribed(env, ctx, x.id, x.to, t)) ? 'sent' : 'skipped';
  }
  return reply({
    results: items.map((x) => ({ email: x.email, outcome: x.outcome, mail: x.mail })),
    mailed: items.filter((x) => x.mail === 'sent').length,
    notMailed: items.filter((x) => x.mail === 'skipped').length,
  }, 200, cors);
}

// The holiday card (2026-12-24): one personal card from Mclean to every active reader. The owner sent it by hand (`card --yes`) on 24 December; from
// then to 2 January the morning run gives it to readers who joined since (the owner's order), and it ends by itself: from 3 January nothing sends it.
// The rules are the sender's own: a claim per reader in newsletter_deliveries before the mail (so a second call, or two at once, never sends twice),
// the do-not-email list, the day's budget, a fresh unsubscribe link and the one-click headers. The key has a colon, which no post slug can have, and
// no row in newsletter_sent, so the clean-up keeps its delivery rows. A reader who is removed and added again is a new row, so the inbox itself is
// remembered too: a salted hash in `hits` (like the sign-up limit's), gone soon after the card has ended.
export const CARD_KEY = 'card:holidays-2026';
const CARD_OPEN = Date.UTC(2026, 11, 23, 21), CARD_CLOSE = Date.UTC(2027, 0, 2, 21); // 24 December 00:00 to 3 January 00:00 in Dar es Salaam
const CARD_FORGET = Date.UTC(2027, 0, 10);
const CARD_PER_CALL = 8; // readers per admin call or morning run
const CARD_COST = SEND_COST + 2; // subrequests for one card, the inbox memory included
const cardOpen = (t) => t >= CARD_OPEN && t < CARD_CLOSE;
const cardSeason = (t) => (t < Date.UTC(2026, 11, 26, 21) ? 'christmas' : t < Date.UTC(2026, 11, 31, 21) ? 'holidays' : 'newyear');
const CARD_WHO = "FROM newsletter_subscribers s WHERE s.status = 'active' AND NOT EXISTS (SELECT 1 FROM suppressed x WHERE x.email = s.email) AND NOT EXISTS (SELECT 1 FROM newsletter_deliveries d WHERE d.slug = ?1 AND d.subscriber_id = s.id)";
const cardFrom = (env) => `${CARD_FROM_NAME} <${(/<([^<>]+)>/.exec(String(env.MAIL_FROM || ''))?.[1] || 'info@mayobebros.com').trim()}>`;
const cardInbox = async (env, emailKey) => `nlcard:${(await sha(`${emailKey}|${env.HASH_SALT || 'mayobe'}`)).slice(0, 32)}`;
const rememberInbox = (DB, k) => DB.prepare('INSERT INTO hits(k, n, expires) VALUES(?, 1, ?) ON CONFLICT(k) DO NOTHING').bind(k, CARD_FORGET);

// Sends the card to the next few readers who have not had it. room(cost) says whether the run may still spend that many subrequests.
async function sendCards(env, ctx, { t, sleep, room = () => true, spend = () => {} }) {
  const DB = env.DB;
  const out = { sent: 0, stopped: null };
  if (!room(2 + CARD_COST)) return { ...out, stopped: 'subrequests' };
  // readers who had it before the inbox memory existed (24 December), or whose run ended half way, are remembered here
  const had = (await DB.prepare("SELECT s.email_key FROM newsletter_deliveries d JOIN newsletter_subscribers s ON s.id = d.subscriber_id WHERE d.slug = ? AND d.status IN ('claimed', 'sent', 'failed') ORDER BY d.at DESC LIMIT 100").bind(CARD_KEY).all()).results;
  if (had.length) await DB.batch(await Promise.all(had.map(async (r) => rememberInbox(DB, await cardInbox(env, r.email_key)))));
  if (!room(1 + CARD_COST)) return { ...out, stopped: 'subrequests' };
  const page = (await DB.prepare(`SELECT s.id, s.email, s.email_key ${CARD_WHO} ORDER BY s.id LIMIT ${CARD_PER_CALL}`).bind(CARD_KEY).all()).results;
  for (const [i, s] of page.entries()) {
    if (!room(CARD_COST)) { out.stopped = 'subrequests'; break; }
    const inbox = await cardInbox(env, s.email_key);
    if (await DB.prepare('SELECT 1 AS x FROM hits WHERE k = ?').bind(inbox).first()) { // removed and added again: this inbox has its card
      await DB.prepare("INSERT OR IGNORE INTO newsletter_deliveries(slug, subscriber_id, status, at) VALUES(?, ?, 'skipped', ?)").bind(CARD_KEY, s.id, now()).run();
      continue;
    }
    if (i > 0) await sleep(GAP_MS);
    const kit = await unsubscribeParts(env, s.id);
    const [claim] = await DB.batch([
      DB.prepare("INSERT OR IGNORE INTO newsletter_deliveries(slug, subscriber_id, status, at) SELECT ?, s.id, 'claimed', ? FROM newsletter_subscribers s WHERE s.id = ? AND s.status = 'active' AND NOT EXISTS (SELECT 1 FROM suppressed x WHERE x.email = s.email) RETURNING subscriber_id").bind(CARD_KEY, now(), s.id),
      kit.insert,
    ]);
    if (!claim?.results?.length) continue;
    const m = holidayCardEmail({ unsubscribeUrl: kit.pageUrl, season: cardSeason(t) }, siteOf(env));
    spend(); // the Resend fetch
    // the key ends with a piece of this mail's own token, so a retry after a refusal is a new message to Resend; the claim is what stops a second card
    const res = await sendMail(env, ctx, { kind: 'news', to: s.email, from: cardFrom(env), ...m, attachments: GREETING_ART, headers: kit.headers, key: `nl-card-holidays-2026-${s.id}-${(await sha(kit.pageUrl)).slice(0, 10)}`, suppressionChecked: true, budgetLimit: ARTICLE_CAP });
    const mark = (status) => DB.prepare('UPDATE newsletter_deliveries SET status = ?, at = ? WHERE slug = ? AND subscriber_id = ?').bind(status, now(), CARD_KEY, s.id);
    if (res.ok) { out.sent++; await DB.batch([mark('sent'), rememberInbox(DB, inbox)]); continue; }
    if (res.skipped === 'bad-address') { await mark('skipped').run(); continue; }
    // certainly not sent (stopped here, or refused by Resend with a 4xx): the claim is given back, so a later call can try again. A 5xx or a
    // timeout may have gone out: it stays claimed as failed and is never repeated. Either way the call ends, so one fault cannot repeat itself.
    const refused = !!res.skipped || res.error === 'local' || (res.status >= 400 && res.status < 500);
    if (refused) await DB.prepare("DELETE FROM newsletter_deliveries WHERE slug = ? AND subscriber_id = ? AND status = 'claimed'").bind(CARD_KEY, s.id).run();
    else await DB.batch([mark('failed'), rememberInbox(DB, inbox)]);
    out.stopped = res.skipped || res.error || (res.status ? `resend-${res.status}` : 'no-answer');
    break;
  }
  return out;
}

async function holidayCard(request, env, ctx, cors) {
  const state = async () => {
    const r = await env.DB.prepare(`SELECT (SELECT COUNT(*) ${CARD_WHO}) AS remaining, (SELECT COUNT(*) FROM newsletter_deliveries d WHERE d.slug = ?1 AND d.status = 'sent') AS total, (SELECT COUNT(*) FROM newsletter_deliveries d WHERE d.slug = ?1 AND d.status IN ('claimed','failed')) AS unsure`).bind(CARD_KEY).first();
    return { left: r?.remaining || 0, sentTotal: r?.total || 0, unsure: r?.unsure || 0 };
  };
  const t = now();
  const why = env.NEWSLETTER_SEND !== 'true' ? 'Sending is paused (NEWSLETTER_SEND is not "true").'
    : !env.RESEND_API_KEY ? 'RESEND_API_KEY is not set.'
      : !apiOrigin(env) ? 'API_ORIGIN is missing or not https, so the unsubscribe header cannot be written.'
        : !cardOpen(t) ? 'The holiday card can be sent only from 24 December 2026 to 2 January 2027.' : null;
  const facts = { slug: CARD_KEY, subject: CARD_SUBJECT, from: cardFrom(env) };
  if (request.method === 'GET') return reply({ ...facts, ...(await state()), problem: why }, 200, cors);
  if ((await readJson(request))?.what !== 'holidays-2026') return fail('what must be "holidays-2026".', 400, cors);
  if (why) return fail(`${why} Nothing was sent.`, 409, cors);
  const { sent, stopped } = await sendCards(env, ctx, { t, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
  return reply({ ...facts, sent, stopped, ...(await state()) }, 200, cors);
}

export async function newsletterAdmin(request, env, ctx, path, url, cors) {
  const method = request.method;
  if (!path.startsWith('/v1/admin/newsletter')) return null;
  const DB = env.DB;
  if (method === 'GET' && path === '/v1/admin/newsletter/people') {
    const v = url.searchParams.get('view');
    const view = PEOPLE_VIEWS.includes(v) ? v : 'active';
    const typed = url.searchParams.get('q') || '';
    if (typed.length > Q_MAX) return fail(`q must be at most ${Q_MAX} characters.`, 400, cors);
    const q = typed.trim().toLowerCase();
    const limit = intOf(url.searchParams.get('limit'), PEOPLE_PAGE, 1, PEOPLE_MAX);
    const before = intOf(url.searchParams.get('before'), Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER);
    const where = ['id < ?'];
    const args = [before];
    if (view !== 'all') { where.push('status = ?'); args.push(view); }
    // instr, not LIKE: the text is looked for as it is (% and _ are plain characters) and D1's 50-byte limit on a LIKE pattern
    // does not apply. Addresses are stored in lower case.
    if (q) { where.push('instr(lower(email), ?) > 0'); args.push(q); }
    const [page, byStatus] = await DB.batch([
      DB.prepare(`SELECT id, email, status, source, created, confirmed, unsubscribed FROM newsletter_subscribers WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).bind(...args, limit + 1),
      DB.prepare(COUNTS_SQL),
    ]);
    const rows = (page.results || []).slice(0, limit).map(personOf);
    return reply({ view, rows, next: (page.results || []).length > limit ? rows.at(-1).id : null, counts: countsOf(byStatus) }, 200, cors);
  }
  if (method === 'GET' && path === '/v1/admin/newsletter/feed') {
    const given = url.searchParams.getAll('since');
    const baseline = given.length === 0;
    if (!baseline && !(given.length === 1 && /^\d{1,16}$/.test(given[0]) && Number.isSafeInteger(Number(given[0])))) return fail('since must be a time in milliseconds.', 400, cors);
    const latest = now() - FEED_LAG_MS;
    const [byStatus, fresh] = await DB.batch([
      DB.prepare(COUNTS_SQL),
      ...(baseline ? [] : [DB.prepare("SELECT COUNT(*) AS n FROM newsletter_subscribers WHERE status = 'active' AND source = 'site' AND confirmed > ? AND confirmed <= ?").bind(Number(given[0]), latest)]),
    ]);
    const counts = countsOf(byStatus);
    return reply({ latest, fresh: Number(fresh?.results?.[0]?.n) || 0, total: counts.active, counts }, 200, cors);
  }
  if (method === 'POST' && path === '/v1/admin/newsletter/add') return addPeople(request, env, ctx, cors);
  const one = /^\/v1\/admin\/newsletter\/people\/(\d+)$/.exec(path);
  if (method === 'POST' && one) {
    const b = await readJson(request);
    if (b.action !== 'unsubscribe' && b.action !== 'remove') return fail('Unknown action.', 400, cors);
    const id = Number(one[1]);
    if (!Number.isSafeInteger(id) || id < 1) return fail(NO_PERSON, 404, cors);
    // One batch each; the last statement's RETURNING says whether the row exists.
    const out = await DB.batch(b.action === 'remove'
      ? [
        // the same three as remove-by-email below
        DB.prepare('DELETE FROM newsletter_tokens WHERE subscriber_id = ?').bind(id),
        DB.prepare('DELETE FROM newsletter_deliveries WHERE subscriber_id = ?').bind(id),
        DB.prepare('DELETE FROM newsletter_subscribers WHERE id = ? RETURNING id').bind(id),
      ]
      : [
        DB.prepare("DELETE FROM newsletter_tokens WHERE subscriber_id = ? AND kind = 'confirm'").bind(id),
        // farewell_sent = 1 is what keeps the goodbye email from ever going out for this row (sendFarewell claims it only while 0).
        // A row that was already unsubscribed keeps its own time: the 30 days to deletion (cleanUp) count from it.
        DB.prepare("UPDATE newsletter_subscribers SET unsubscribed = CASE WHEN status = 'unsubscribed' AND unsubscribed IS NOT NULL THEN unsubscribed ELSE ? END, status = 'unsubscribed', farewell_sent = 1 WHERE id = ? RETURNING id").bind(now(), id),
      ]);
    if (!(out.at(-1)?.results || []).length) return fail(NO_PERSON, 404, cors);
    return reply({ ok: true }, 200, cors);
  }
  if (method === 'GET' && path === '/v1/admin/newsletter') {
    const s = url.searchParams.get('status');
    const status = NL_STATUSES.includes(s) ? s : s === 'all' || !s ? 'all' : 'active';
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100));
    const offset = Math.max(0, Math.floor(Number(url.searchParams.get('offset')) || 0));
    const where = status === 'all' ? '' : 'WHERE status = ?';
    const stmt = DB.prepare(`SELECT id, email, status, created, confirmed, unsubscribed FROM newsletter_subscribers ${where} ORDER BY id DESC LIMIT ? OFFSET ?`);
    const rows = await (status === 'all' ? stmt.bind(limit, offset) : stmt.bind(status, limit, offset)).all();
    return reply({ subscribers: rows.results || [] }, 200, cors);
  }
  if (method === 'GET' && path === '/v1/admin/newsletter/count') {
    const [byStatus, budget, queue, ...waits] = await DB.batch([
      DB.prepare('SELECT status, COUNT(*) AS n FROM newsletter_subscribers GROUP BY status'),
      DB.prepare("SELECT n FROM mail_budget WHERE day = ? AND kind = 'news'").bind(utcDay()),
      DB.prepare(`SELECT n.slug AS slug,
        (SELECT COUNT(*) FROM newsletter_deliveries d WHERE d.slug = n.slug AND d.status IN ('claimed','sent')) AS sent,
        (SELECT COUNT(*) FROM newsletter_subscribers s WHERE s.status = 'active' AND s.confirmed <= n.queued_at AND NOT EXISTS (SELECT 1 FROM newsletter_deliveries d WHERE d.slug = n.slug AND d.subscriber_id = s.id)) AS left
        FROM newsletter_sent n WHERE n.sent_at IS NULL AND n.seeded = 0 AND ${inNoBatch('n.slug')} ORDER BY n.queued_at LIMIT 50`),
      ...BATCHES.map((k) => DB.prepare(`SELECT COUNT(*) AS posts, MIN(queued_at) AS q FROM newsletter_sent WHERE sent_at IS NULL AND seeded = 0 AND ${inBatch(k)}`)),
    ]);
    const c = Object.fromEntries((byStatus.results || []).map((r) => [r.status, r.n]));
    const list = (queue.results || []).map((r) => ({ slug: r.slug, sent: r.sent, left: r.left }));
    // the batch pages still waiting are one email per kind: shown as one line, with the number of pages in it
    for (const [i, kind] of BATCHES.entries()) {
      const waiting = waits[i]?.results?.[0];
      if (!(waiting && waiting.posts > 0 && Number.isFinite(waiting.q))) continue;
      const key = batchKey(kind, waiting.q);
      const x = await DB.prepare("SELECT (SELECT COUNT(*) FROM newsletter_deliveries d WHERE d.slug = ?1 AND d.status IN ('claimed','sent')) AS sent, (SELECT COUNT(*) FROM newsletter_subscribers s WHERE s.status = 'active' AND s.confirmed <= ?2 AND NOT EXISTS (SELECT 1 FROM newsletter_deliveries d WHERE d.slug = ?1 AND d.subscriber_id = s.id)) AS left").bind(key, waiting.q).first();
      list.push({ slug: key, posts: waiting.posts, sent: x?.sent || 0, left: x?.left || 0 });
    }
    return reply({
      pending: c.pending || 0, active: c.active || 0, unsubscribed: c.unsubscribed || 0,
      newsToday: budget.results?.[0]?.n || 0, newsCap: CAPS.news, articleCap: ARTICLE_CAP, paused: env.NEWSLETTER_SEND !== 'true',
      queue: list,
    }, 200, cors);
  }
  if (method === 'POST' && path === '/v1/admin/newsletter/remove') {
    const b = await readJson(request);
    const email = String(b?.email ?? '').trim();
    if (!email || email.length > 254 || !validEmail(email)) return fail('Give the address to remove.', 400, cors);
    const key = canonicalEmail(email);
    const out = await DB.batch([
      DB.prepare('DELETE FROM newsletter_tokens WHERE subscriber_id IN (SELECT id FROM newsletter_subscribers WHERE email_key = ?)').bind(key),
      DB.prepare('DELETE FROM newsletter_deliveries WHERE subscriber_id IN (SELECT id FROM newsletter_subscribers WHERE email_key = ?)').bind(key),
      DB.prepare('DELETE FROM newsletter_subscribers WHERE email_key = ? RETURNING id').bind(key),
    ]);
    return reply({ removed: (out[2].results || []).length ? 1 : 0 }, 200, cors);
  }
  if ((method === 'GET' || method === 'POST') && path === '/v1/admin/newsletter/announce') return announceSolutions(request, env, url, cors);
  if ((method === 'GET' || method === 'POST') && path === '/v1/admin/newsletter/card') return holidayCard(request, env, ctx, cors);
  if (method === 'POST' && path === '/v1/admin/newsletter/run') {
    const b = await readJson(request);
    // the morning job, now (the owner's command "send-now --yes"): the same claims and limits, so nobody gets anything twice. The word is asked for so that no slip sends.
    if (b && b.mode === 'send' && b.confirm === 'send-now') return reply(await runNewsletter(env, ctx), 200, cors);
    if (!b || (b.mode !== 'dry' && b.mode !== 'seed')) return fail('mode must be "dry" or "seed".', 400, cors);
    return reply(await runNewsletter(env, ctx, { mode: b.mode }), 200, cors);
  }
  return null;
}
