// Who is reading a website of the "wildlife" kind now, and its real readers per day, for the Audience screen.
//
//   GET /v1/audience/live -> { now, last30, today, pages: [{ path, title, readers }], days: [{ day, readers }] }
//
// Owner and admin, enforced here. The figures come from THAT website's own readers' Worker and from nowhere else (upstream.js:
// its own address and token; never the first website's), asked at GET /v1/admin/live. The answer is checked whole and
// rebuilt field by field. Titles are the deployed site's own (its search index); a page that is not in it shows its path.
// Errors: 503 live_off (no readers' Worker, or one that does not count yet), 502 comments_unavailable (it did not answer),
// 502 bad_upstream (it refused, or sent something else).
import { json, error, safeText } from './http.js';
import { requireSession } from './session.js';
import { limit } from './limits.js';
import { askUpstream } from './upstream.js';
import { wildlifeTitles } from './wildlife.js';

const PATH_RE = /^\/(?:[a-z0-9._-]+\/){0,8}[a-z0-9._-]*$/i;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const PAGES_MAX = 10;
const DAYS_MAX = 31;

const off = () => error(503, 'live_off', 'The reader count is not set up yet.');
const unavailable = () => error(502, 'comments_unavailable', 'The comments server did not answer.');
const isPlain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const whole = (v) => Number.isSafeInteger(v) && v >= 0;

/** The readers' Worker's answer as the agreed shape, or null when it is anything else. */
export function readLive(body) {
  if (!isPlain(body) || ![body.now, body.last30, body.today].every(whole)) return null;
  const { pages, days } = body;
  if (!Array.isArray(pages) || pages.length > PAGES_MAX || !Array.isArray(days) || days.length > DAYS_MAX) return null;
  if (!pages.every((p) => isPlain(p) && typeof p.path === 'string' && p.path.length <= 200 && PATH_RE.test(p.path) && whole(p.readers))) return null;
  if (!days.every((d) => isPlain(d) && typeof d.day === 'string' && DAY_RE.test(d.day) && whole(d.readers))) return null;
  return {
    now: body.now,
    last30: body.last30,
    today: body.today,
    pages: pages.map((p) => ({ path: p.path, readers: p.readers })),
    days: days.map((d) => ({ day: d.day, readers: d.readers })),
  };
}

export async function liveRoute(request, _m, env) {
  const { user } = await requireSession(env, request, { roles: ['owner', 'admin'] });
  await limit(env, user, 'read');
  const { status, body } = await askUpstream(env, 'comments', '/v1/admin/live', {}, { off, unavailable, label: 'comments_unavailable' });
  if (status === 404) return off(); // a readers' Worker from before it counted
  const live = status === 200 ? readLive(body) : null;
  if (!live) return error(502, 'bad_upstream');
  const titles = new Map([...(await wildlifeTitles(env)).values()].map((v) => [v.u, v.t]));
  const titleOf = (path) => (path === '/' ? 'Home page' : titles.has(path) ? safeText(titles.get(path), 200) : path);
  return json({ ...live, pages: live.pages.map((p) => ({ path: p.path, title: titleOf(p.path), readers: p.readers })) });
}
