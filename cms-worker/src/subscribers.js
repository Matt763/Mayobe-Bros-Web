// The subscribers of a website's newsletter, for the admin app. THE OWNER ONLY, enforced here (requireSession roles), not by
// the menu: an admin and a publisher get 403 forbidden on every route.
//
//   GET  /v1/subscribers?status=active|pending|unsubscribed&q=&cursor=<id>&limit=<1..100>   the list, newest first
//   GET  /v1/subscribers/feed?since=<ms>          how many subscribed on the website since then, and the total (three numbers)
//   POST /v1/subscribers/add { emails: [1..50], welcome, source: 'manual' | 'import', again? }   added by hand, no confirm step
//   POST /v1/subscribers/:id/unsubscribe          stays on the list as unsubscribed (never mailed again)
//   POST /v1/subscribers/:id/remove               the address is erased
//
// All of it is a proxy of the website's own readers' Worker (upstream.js: each website its own address and token, never
// another's). The answer is rebuilt field by field, so nothing that Worker did not mean to send (an unsubscribe token, an IP)
// can reach the app. Errors: 503 subscribers_off (nothing set up for this website), 502 subscribers_unavailable (it did not
// answer, refused the token or sent something unreadable), 404 not_found.
// Every change is audited with numbers and ids only: an address is NEVER written to the audit log. Buckets `subscribers`
// (reading) and `subscriberact` (changing).
import { json, error, readJson, safeText } from './http.js';
import { requireSession } from './session.js';
import { limit } from './limits.js';
import { audit } from './audit.js';
import { askUpstream, auditTarget } from './upstream.js';

const BODY_MAX = 24 * 1024;
const VIEWS = ['active', 'pending', 'unsubscribed'];
const SOURCES = ['site', 'manual', 'import'];
const OUTCOMES = ['added', 'confirmed', 'already', 'invalid', 'unsubscribed', 'resubscribed', 'suppressed'];
const ADD_MAX = 50;
export const MAIL_MAX = 5; // addresses in one request that also get the "you are subscribed" message
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const off = () => error(503, 'subscribers_off', 'Subscribers are not connected yet.');
const unavailable = () => error(502, 'subscribers_unavailable', 'The newsletter server did not answer.');
const ask = (env, path, init) => askUpstream(env, 'subscribers', path, init, { off, unavailable, label: 'subscribers_unavailable' });

const whole = (v, max = Number.MAX_SAFE_INTEGER) => Number.isInteger(v) && v >= 0 && v <= max;
const time = (v) => (whole(v) && v > 0 ? v : null);

async function owner(env, request, bucket) {
  const { user } = await requireSession(env, request, { roles: ['owner'] });
  await limit(env, user, bucket);
  return user;
}

// One subscriber of the readers' Worker's answer, rebuilt; null for a row that is not what it should be.
function readRow(r) {
  if (!r || typeof r !== 'object' || !whole(r.id) || r.id < 1 || typeof r.email !== 'string' || r.email.length > 254 || !EMAIL_RE.test(r.email)) return null;
  if (!VIEWS.includes(r.status) || !whole(r.at)) return null;
  const email = safeText(r.email, 254);
  if (email !== r.email) return null; // an address with a character that cannot be shown is not shown at all
  return { id: r.id, email, status: r.status, source: SOURCES.includes(r.source) ? r.source : 'site', at: r.at, confirmedAt: time(r.confirmedAt), unsubscribedAt: time(r.unsubscribedAt) };
}

const readCounts = (c) => ({ active: whole(c?.active, 1e9) ? c.active : 0, pending: whole(c?.pending, 1e9) ? c.pending : 0, unsubscribed: whole(c?.unsubscribed, 1e9) ? c.unsubscribed : 0 });

export async function listRoute(request, _m, env) {
  await owner(env, request, 'subscribers');
  const p = new URL(request.url).searchParams;
  const view = p.get('status') ?? 'active';
  const cursor = p.get('cursor');
  const rawLimit = p.get('limit');
  const q = p.get('q') ?? '';
  if (!VIEWS.includes(view) || (cursor !== null && !/^[0-9]{1,15}$/.test(cursor))) return error(400, 'bad_request');
  if (rawLimit !== null && (!/^[0-9]{1,3}$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 100)) return error(400, 'bad_request');
  if (q.length > 100 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(q)) return error(400, 'bad_request');
  const query = `view=${view}&limit=${rawLimit ?? 50}${cursor ? `&before=${cursor}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
  const { status, body } = await ask(env, `/v1/admin/newsletter/people?${query}`);
  if (status !== 200 || !body || typeof body !== 'object' || !Array.isArray(body.rows) || body.rows.length > 100) throw unavailable();
  return json({ view, rows: body.rows.map(readRow).filter(Boolean), next: whole(body.next) && body.next > 0 ? body.next : null, counts: readCounts(body.counts) });
}

export async function feedRoute(request, _m, env) {
  await owner(env, request, 'subscribers');
  return subscriberFeed(request, env);
}

// The feed itself, for a caller that was already checked (this route, and notices.js).
export async function subscriberFeed(request, env) {
  const raw = new URL(request.url).searchParams.get('since');
  let q = '';
  if (raw !== null && raw !== '') {
    if (!/^[0-9]{1,15}$/.test(raw)) return error(400, 'bad_request');
    q = `?since=${raw}`;
  }
  const { status, body } = await ask(env, `/v1/admin/newsletter/feed${q}`);
  if (status !== 200 || !body || typeof body !== 'object' || !whole(body.latest) || !whole(body.fresh, 1e9) || !whole(body.total, 1e9)) throw unavailable();
  return json({ latest: body.latest, fresh: body.fresh, total: body.total });
}

// The request of an add, checked: { emails, welcome, source, again } or null.
function readAdd(b) {
  const known = ['emails', 'welcome', 'source', 'again'];
  if (Object.keys(b).some((k) => !known.includes(k))) return null;
  if (!Array.isArray(b.emails) || b.emails.length < 1 || b.emails.length > ADD_MAX) return null;
  if (!b.emails.every((e) => typeof e === 'string' && e.length >= 1 && e.length <= 254)) return null;
  if (typeof b.welcome !== 'boolean' || (b.source !== 'manual' && b.source !== 'import')) return null;
  if (b.again !== undefined && typeof b.again !== 'boolean') return null;
  if (b.welcome && b.emails.length > MAIL_MAX) return null;
  return { emails: b.emails, welcome: b.welcome, source: b.source, ...(b.again === true ? { again: true } : {}) };
}

export async function addRoute(request, _m, env) {
  const user = await owner(env, request, 'subscriberact');
  const input = readAdd(await readJson(request, BODY_MAX));
  if (!input) return error(400, 'bad_request');
  const { status, body } = await ask(env, '/v1/admin/newsletter/add', { method: 'POST', body: input });
  if (status !== 200 || !body || typeof body !== 'object' || !Array.isArray(body.results) || body.results.length > ADD_MAX) throw unavailable();
  const results = [];
  for (const r of body.results) {
    if (!r || typeof r !== 'object' || typeof r.email !== 'string' || !OUTCOMES.includes(r.outcome)) continue;
    results.push({ email: safeText(r.email, 254), outcome: r.outcome, mail: r.mail === 'sent' || r.mail === 'skipped' ? r.mail : 'none' });
  }
  const n = (list) => results.filter((r) => list.includes(r.outcome)).length;
  const mailed = results.filter((r) => r.mail === 'sent').length;
  const notMailed = results.filter((r) => r.mail === 'skipped').length;
  // numbers only: who was added is never written here
  await audit(env, user.id, 'subscriber.added', auditTarget(env, 'subscribers'), {
    source: input.source, asked: input.emails.length, added: n(['added', 'confirmed', 'resubscribed']), already: n(['already']), leftOut: n(['invalid', 'unsubscribed', 'suppressed']), mailed,
  });
  return json({ results, mailed, notMailed });
}

async function oneRoute(request, m, env, action) {
  const user = await owner(env, request, 'subscriberact');
  const id = Number(m[1]);
  const { status, body } = await ask(env, `/v1/admin/newsletter/people/${id}`, { method: 'POST', body: { action } });
  if (status === 404) return error(404, 'not_found', 'That subscriber is no longer on the list.');
  if (status !== 200 || body?.ok !== true) throw unavailable();
  await audit(env, user.id, action === 'remove' ? 'subscriber.removed' : 'subscriber.unsubscribed', auditTarget(env, `subscriber:${id}`), { id });
  return json({ ok: true });
}

export const unsubscribeRoute = (request, m, env) => oneRoute(request, m, env, 'unsubscribe');
export const removeRoute = (request, m, env) => oneRoute(request, m, env, 'remove');
