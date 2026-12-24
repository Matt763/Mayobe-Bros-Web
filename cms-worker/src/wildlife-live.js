// Who is reading a website of the "wildlife" kind now, and its real readers per day, for the Audience screen.
//
//   GET /v1/audience/live -> { now, last30, today, pages: [{ path, title, readers }], days: [{ day, readers }],
//                             views?: { today, pages: [{ path, title, views }], days: [{ day, views }] } }   (page views, when it counts them)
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

// a list of pages or of days, each with one count, rebuilt field by field; null when it is anything else
const pagesOf = (list, count) => (Array.isArray(list) && list.length <= PAGES_MAX
  && list.every((p) => isPlain(p) && typeof p.path === 'string' && p.path.length <= 200 && PATH_RE.test(p.path) && whole(p[count]))
  ? list.map((p) => ({ path: p.path, [count]: p[count] })) : null);
const daysOf = (list, count) => (Array.isArray(list) && list.length <= DAYS_MAX
  && list.every((d) => isPlain(d) && typeof d.day === 'string' && DAY_RE.test(d.day) && whole(d[count]))
  ? list.map((d) => ({ day: d.day, [count]: d[count] })) : null);

/** The readers' Worker's answer as the agreed shape, or null when it is anything else. */
export function readLive(body) {
  if (!isPlain(body) || ![body.now, body.last30, body.today].every(whole)) return null;
  const pages = pagesOf(body.pages, 'readers');
  const days = daysOf(body.days, 'readers');
  if (!pages || !days) return null;
  const live = { now: body.now, last30: body.last30, today: body.today, pages, days };
  if (body.views === undefined) return live; // a readers' Worker from before it counted page views
  if (!isPlain(body.views) || !whole(body.views.today)) return null;
  const views = { today: body.views.today, pages: pagesOf(body.views.pages, 'views'), days: daysOf(body.views.days, 'views') };
  return views.pages && views.days ? { ...live, views } : null;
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
  const titled = (list) => list.map(({ path, ...count }) => ({ path, title: titleOf(path), ...count }));
  return json({ ...live, pages: titled(live.pages), ...(live.views ? { views: { ...live.views, pages: titled(live.views.pages) } } : {}) });
}
