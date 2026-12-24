// What readers left on the posts of a website of the "wildlife" kind: comments and reactions per post, for the Audience screen.
//
//   GET /v1/audience/reactions -> { totals: { comments, like, amazed, sad, angry },
//                                   posts: [{ slug, title, url, comments, like, amazed, sad, angry }] }   (most reactions first)
//
// Owner and admin, enforced here. The figures come from THAT website's own readers' Worker and from nowhere else (upstream.js:
// its own address and token; never the first website's), asked at GET /v1/admin/post-stats?limit=200. The answer is checked
// whole and rebuilt field by field: anything that is not the agreed shape is refused (502 bad_upstream), so nothing that
// Worker did not mean to send reaches the app. Titles and addresses are the deployed site's own (its search index); a post
// that is not in it shows under its slug, without an address.
// Errors: 503 comments_off (no readers' Worker set up for this website: the same answer as its comments),
// 502 comments_unavailable (it did not answer), 502 bad_upstream (it refused, or sent something else).
import { json, error, safeText } from './http.js';
import { requireSession } from './session.js';
import { limit } from './limits.js';
import { askUpstream } from './upstream.js';
import { wildlifeTitles } from './wildlife.js';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KINDS = ['comments', 'like', 'amazed', 'sad', 'angry'];
const ROWS_MAX = 200;

const off = () => error(503, 'comments_off', 'Comments are not connected yet.');
const unavailable = () => error(502, 'comments_unavailable', 'The comments server did not answer.');
const isPlain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const whole = (v) => Number.isSafeInteger(v) && v >= 0;

/** The five figures of one object, or null when one of them is not a whole number from 0 up. */
function figures(o) {
  const out = {};
  for (const k of KINDS) {
    if (!whole(o[k])) return null;
    out[k] = o[k];
  }
  return out;
}

/** The readers' Worker's answer as { totals, posts: [{ slug, ...figures }] }, or null when it is not the agreed shape. */
export function readPostStats(body) {
  if (!isPlain(body) || !isPlain(body.totals) || !Array.isArray(body.posts) || body.posts.length > ROWS_MAX) return null;
  const totals = figures(body.totals);
  if (!totals) return null;
  const posts = [];
  for (const r of body.posts) {
    if (!isPlain(r) || typeof r.slug !== 'string' || r.slug.length > 200 || !SLUG_RE.test(r.slug)) return null;
    const f = figures(r);
    if (!f) return null;
    posts.push({ slug: r.slug, ...f });
  }
  return { totals, posts };
}

export async function reactionsRoute(request, _m, env) {
  const { user } = await requireSession(env, request, { roles: ['owner', 'admin'] });
  await limit(env, user, 'read');
  const { status, body } = await askUpstream(env, 'comments', `/v1/admin/post-stats?limit=${ROWS_MAX}`, {}, { off, unavailable, label: 'comments_unavailable' });
  const stats = status === 200 ? readPostStats(body) : null;
  if (!stats) return error(502, 'bad_upstream');
  const titles = await wildlifeTitles(env); // an empty map when the site cannot be read: the posts then show under their slugs
  return json({
    totals: stats.totals,
    posts: stats.posts.map(({ slug, ...f }) => {
      const t = titles.get(slug);
      return { slug, title: t ? safeText(t.t, 200) : slug, url: t ? `${env.SITE_ORIGIN}${t.u}` : null, ...f };
    }),
  });
}
