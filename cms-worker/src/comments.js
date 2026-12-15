// Comments from the website, for the admin app (Phase C of docs/superpowers/specs/2026-12-15-site-sync-design.md). OWNER AND ADMIN
// ONLY, enforced here (requireSession roles), not by the menu: a publisher gets 403 forbidden on every route.
//
//   GET  /v1/comments/feed?since=<id>                  what is new since a comment id (no `since` = a baseline: the latest id and the counts)
//   GET  /v1/comments?status=pending|needs_reply|all&cursor=<id>   the Comments screen's list, newest first
//   POST /v1/comments/:id/approve | /spam | /delete    one action each (a reply to the commenter is never sent by these)
//   POST /v1/comments/:id/reply {body}                 a published reply as the Team (the engage Worker's own route)
//
// All of it is a proxy of the engage Worker (worker/, its admin routes): the token (ENGAGE_ADMIN_TOKEN, the key vault's value else the
// Worker's own) and the address (ENGAGE_ORIGIN) never leave this Worker. The answer is rebuilt field by field from what the engage
// Worker said, so nothing it did not mean to send (a name, an address) can reach the app, and every text passes safeText.
// Errors: 503 comments_off (no address or token set), 502 comments_unavailable (the engage Worker did not answer, refused the token,
// or sent something unreadable: the app's session is never touched by it), 404 not_found, 409 comment_deleted / cannot_reply.
// Every action is audited (comment.approved | comment.spam | comment.deleted | comment.replied: the comment's id and its post slug,
// never any comment text; a reply also keeps the person's display name) and limited (buckets `comments` and `commentact`).
import { json, error, readJson, safeText } from './http.js';
import { requireSession } from './session.js';
import { limit } from './limits.js';
import { audit } from './audit.js';
import { getSecret } from './vault.js';
import { timedFetchText } from './stats/cf.js';
import { liveTitles } from './catalog.js';

export const REPLY_MIN = 2;
export const REPLY_MAX = 1500; // the engage Worker's own limit for a team reply
const BODY_MAX = 8 * 1024;
const STATUSES = ['pending', 'approved', 'spam', 'deleted'];
const VIEWS = ['pending', 'needs_reply', 'all'];
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CACHE_MS = 15_000; // the feed is shared by every signed-in person's app for this long

const off = () => error(503, 'comments_off', 'Comments are not connected yet.');
const unavailable = () => error(502, 'comments_unavailable', 'The comments server did not answer.');

let feedCache = new Map(); // "since|limit" -> { at, body }
export function resetCommentsCache() {
  feedCache = new Map();
}

// The engage Worker's address and the token, checked. THROWS 503 comments_off when either is missing or malformed.
async function target(env) {
  const raw = typeof env.ENGAGE_ORIGIN === 'string' ? env.ENGAGE_ORIGIN.trim().replace(/\/+$/, '') : '';
  const token = (await getSecret(env, 'ENGAGE_ADMIN_TOKEN')).trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw off();
  }
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.origin !== raw || !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) throw off();
  if (!token || /\s/.test(token)) throw off();
  return { origin: url.origin, token };
}

// One call of the engage Worker. Returns { status, body } with body parsed (null when it is not JSON). THROWS 503 / 502.
async function engage(env, path, { method = 'GET', body } = {}) {
  const { origin, token } = await target(env);
  const f = env.ENGAGE?.fetch ? env.ENGAGE.fetch.bind(env.ENGAGE) : fetch;
  let res;
  try {
    res = await timedFetchText(env, f, `${origin}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'mayobe-cms', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }, 'comments_unavailable');
  } catch {
    throw unavailable();
  }
  let parsed = null;
  try {
    parsed = JSON.parse(res.text);
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

const whole = (v, max = Number.MAX_SAFE_INTEGER) => Number.isInteger(v) && v >= 0 && v <= max;

// One row of the engage answer, rebuilt; null for a row that is not what it should be.
function readRow(r, titles) {
  if (!r || typeof r !== 'object' || !whole(r.id) || r.id < 1 || typeof r.slug !== 'string' || r.slug.length > 200 || !SLUG_RE.test(r.slug)) return null;
  if (!STATUSES.includes(r.status) || !whole(r.at) || !Array.isArray(r.reasons)) return null;
  const post = titles.get(r.slug);
  const path = typeof post?.u === 'string' && /^\/post\/[a-z0-9/-]*$/.test(post.u) && post.u.length <= 300 && !post.u.includes('//') ? post.u : '';
  return {
    id: r.id,
    slug: r.slug,
    postTitle: safeText(post?.t, 200),
    postPath: path,
    status: r.status,
    reasons: r.reasons.slice(0, 8).map((x) => safeText(x, 40)).filter(Boolean),
    at: r.at,
    excerpt: safeText(r.excerpt, 160),
    isReply: r.isReply === true,
    isQuestion: r.isQuestion === true,
    needsReply: r.needsReply === true,
  };
}

const readCounts = (c) => ({ pending: whole(c?.pending, 1e9) ? c.pending : 0, needsReply: whole(c?.needsReply, 1e9) ? c.needsReply : 0 });

// The answer of a list or a feed, checked. THROWS 502 when it is not one.
async function readList(env, status, body) {
  if (status !== 200 || !body || typeof body !== 'object' || !Array.isArray(body.rows) || body.rows.length > 50) throw unavailable();
  let titles = new Map();
  try {
    titles = await liveTitles(env);
  } catch {
    titles = new Map(); // a title is a nicety: the slug stands in
  }
  return { rows: body.rows.map((r) => readRow(r, titles)).filter(Boolean), counts: readCounts(body.counts), body };
}

async function reader(env, request) {
  const { user } = await requireSession(env, request, { roles: ['owner', 'admin'] });
  await limit(env, user, 'comments');
  return user;
}

export async function feedRoute(request, _m, env) {
  await reader(env, request);
  const raw = new URL(request.url).searchParams.get('since');
  let q = '';
  if (raw !== null && raw !== '') {
    if (!/^[0-9]{1,15}$/.test(raw)) return error(400, 'bad_request');
    q = `?since=${raw}&limit=50`;
  }
  const ttl = Number.isFinite(env.COMMENTS_CACHE_MS) ? env.COMMENTS_CACHE_MS : CACHE_MS;
  const hit = feedCache.get(q);
  if (hit && ttl > 0 && Date.now() - hit.at < ttl) return json(hit.body);
  const { status, body } = await engage(env, `/v1/admin/comments/feed${q}`);
  const list = await readList(env, status, body);
  const latest = whole(body.latest) ? body.latest : 0;
  const out = { rows: list.rows, latest, more: body.more === true, counts: list.counts };
  if (feedCache.size >= 8) feedCache.delete(feedCache.keys().next().value);
  feedCache.set(q, { at: Date.now(), body: out });
  return json(out);
}

export async function listRoute(request, _m, env) {
  await reader(env, request);
  const p = new URL(request.url).searchParams;
  const view = p.get('status') ?? 'pending';
  const cursor = p.get('cursor');
  if (!VIEWS.includes(view) || (cursor !== null && !/^[0-9]{1,15}$/.test(cursor))) return error(400, 'bad_request');
  const { status, body } = await engage(env, `/v1/admin/comments/inbox?view=${view}&limit=30${cursor ? `&before=${cursor}` : ''}`);
  const list = await readList(env, status, body);
  return json({ view, rows: list.rows, next: whole(body.next) && body.next > 0 ? body.next : null, counts: list.counts });
}

const ACTIONS = { approve: 'approved', spam: 'spam', delete: 'deleted' };

// Reading what the engage Worker said to an action, as a plain answer.
function refused(status) {
  if (status === 404) return error(404, 'not_found', 'That comment is no longer there.');
  if (status === 409) return error(409, 'comment_deleted', 'The commenter deleted it.');
  return unavailable();
}

// The engage Worker has no route for one comment, so the app may send the post's slug back for the audit row; it is only written
// there after the slug-shape check, never used for anything else.
const slugOf = (b) => (typeof b.slug === 'string' && b.slug.length <= 200 && SLUG_RE.test(b.slug) ? b.slug : null);

async function actionRoute(request, m, env) {
  const { user } = await requireSession(env, request, { roles: ['owner', 'admin'] });
  await limit(env, user, 'commentact');
  const id = Number(m[1]);
  const verb = m[2];
  if (!Object.hasOwn(ACTIONS, verb)) return error(404, 'not_found');
  const slug = slugOf(await readJson(request, BODY_MAX).catch(() => ({}))); // an optional { slug } for the audit row; a missing body is fine
  const { status } = await engage(env, `/v1/admin/comments/${id}`, { method: 'POST', body: { action: verb } });
  if (status !== 200) return refused(status);
  feedCache = new Map();
  await audit(env, user.id, `comment.${ACTIONS[verb]}`, `comment:${id}`, { id, ...(slug ? { slug } : {}) });
  return json({ ok: true });
}

// one route per verb (the app's route table lists each by name)
export const approveRoute = (request, m, env) => actionRoute(request, [m[0], m[1], 'approve'], env);
export const spamRoute = (request, m, env) => actionRoute(request, [m[0], m[1], 'spam'], env);
export const deleteRoute = (request, m, env) => actionRoute(request, [m[0], m[1], 'delete'], env);

// 2 to 1,500 characters; no control character except a line break, no format character (zero-width, bidi, BOM) and no line or
// paragraph separator. Returns { text } or { error } (a plain sentence for the field).
export function checkReply(raw) {
  if (typeof raw !== 'string') return { error: 'Write a reply.' };
  const text = raw.replace(/\r\n?/g, '\n').trim();
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}]/u.test(text.replace(/\n/g, ''))) return { error: 'The reply has characters that cannot be sent.' };
  const n = [...text].length;
  if (n < REPLY_MIN) return { error: 'The reply must be at least 2 characters.' };
  if (n > REPLY_MAX) return { error: `The reply must be at most ${REPLY_MAX.toLocaleString('en-US')} characters.` };
  return { text };
}

export async function replyRoute(request, m, env) {
  const { user } = await requireSession(env, request, { roles: ['owner', 'admin'] });
  await limit(env, user, 'commentact');
  const b = await readJson(request, BODY_MAX);
  const ok = checkReply(b.body);
  if (ok.error) return json({ error: 'invalid', fields: { body: ok.error } }, 422);
  const id = Number(m[1]);
  const { status, body } = await engage(env, '/v1/admin/reply', { method: 'POST', body: { parent: id, body: ok.text } });
  if (status === 400) return error(409, 'cannot_reply', 'Only a published comment can get a reply.');
  if (status !== 201 && status !== 200) return refused(status);
  const replyId = whole(body?.comment?.id) ? body.comment.id : null;
  feedCache = new Map();
  await audit(env, user.id, 'comment.replied', `comment:${id}`, { id, replyId, by: user.name });
  return json({ ok: true, replyId });
}
