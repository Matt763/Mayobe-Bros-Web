// What the Android app asks while it is locked (a phone in a pocket, at night), so that its notices still come.
//   POST /v1/me/notice-key                          -> { key }: made in an open session; an earlier key of the session stops working
//   GET  /v1/notices/me                             -> { id, role }
//   GET  /v1/notices/comments?site=&since=<id>      -> { rows: [{ id, status, postTitle }], latest, more, counts }
//   GET  /v1/notices/subscribers?site=&since=<ms>   -> { latest, fresh, total }
//   GET  /v1/notices/necta?site=                    -> { found, run, history }: exam names and states only
// The key opens these four addresses and nothing else; no commenter's name or words and no reader's address is in an answer. A session's
// token does not open them, and the key is no session: it changes nothing, and asking with it does NOT count as use, so the session still
// locks after its hour (session.js). It ends with the session, at the latest 24 hours after the full sign-in.
import { json, error } from './http.js';
import { randomToken, sha256Hex } from './crypto.js';
import { requireSession, setupDone } from './session.js';
import { limit } from './limits.js';
import { DEFAULT_SITE, featuresOf, maySite, siteById, siteEnv } from './sites.js';
import { commentFeed } from './comments.js';
import { subscriberFeed } from './subscribers.js';
import { nectaState } from './necta.js';

const KEY_RE = /^Bearer ([A-Za-z0-9_-]{43})$/;
const ROLES = { comments: ['owner', 'admin'], subscribers: ['owner'], necta: ['owner'] };

export async function noticeKeyRoute(request, _m, env) {
  const { user, session } = await requireSession(env, request, { roles: ['owner', 'admin'] });
  await limit(env, user, 'noticekey');
  const key = randomToken(32);
  const r = await env.DB.prepare('UPDATE sessions SET notice_hash = ? WHERE id = ?').bind(await sha256Hex(key), session.id).run();
  if (!r.meta?.changes) return error(401, 'signed_out'); // ended a moment ago
  return json({ key });
}

// Whose key this is. THROWS 401 signed_out (unknown, or the session is gone), session_ended (the 24 hours are over).
async function holder(env, request) {
  const m = (request.headers.get('authorization') || '').match(KEY_RE);
  if (!m) throw error(401, 'signed_out');
  const s = await env.DB.prepare('SELECT user_id, expires_at FROM sessions WHERE notice_hash = ?').bind(await sha256Hex(m[1])).first();
  if (!s) throw error(401, 'signed_out');
  if (Date.now() >= s.expires_at) throw json({ error: 'session_ended', reason: 'daily' }, 401);
  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(s.user_id).first();
  if (!user || user.active !== 1) throw error(401, 'signed_out');
  if (!setupDone(user)) throw error(403, 'setup_required');
  await limit(env, user, 'notices');
  return user;
}

const TRIM = {
  comments: (d) => ({ rows: d.rows.map((r) => ({ id: r.id, status: r.status, postTitle: r.postTitle })), latest: d.latest, more: d.more, counts: d.counts }),
  subscribers: (d) => ({ latest: d.latest, fresh: d.fresh, total: d.total }),
  necta: (d) => ({
    found: d.found.map((f) => ({ exam: f.exam, supported: f.supported === true || !!f.label })),
    run: d.run ? { id: d.run.id, exam: d.run.exam, state: d.run.state, steps: (d.run.steps ?? []).map((x) => ({ state: x.state, at: x.at })) } : null,
    history: d.history.map((h) => ({ id: h.id, exam: h.exam, state: h.state })),
  }),
};

export async function noticesRoute(request, m, env) {
  const user = await holder(env, request);
  const kind = m[1];
  if (kind === 'me') return json({ id: user.id, role: user.role });
  if (!ROLES[kind].includes(user.role)) return error(403, 'forbidden');
  const id = new URL(request.url).searchParams.get('site') || DEFAULT_SITE;
  const site = siteById(env, id);
  if (!site || !maySite(user, site.id)) return error(404, 'site_not_found');
  if (kind === 'necta' ? site.id !== DEFAULT_SITE : !featuresOf(site).includes(kind)) return error(404, 'not_for_this_site');
  const at = siteEnv(env, site);
  const r = await (kind === 'comments' ? commentFeed(request, at) : kind === 'subscribers' ? subscriberFeed(request, at) : nectaState(at));
  return r.status === 200 ? json(TRIM[kind](await r.json())) : r;
}
