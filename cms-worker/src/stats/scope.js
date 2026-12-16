// Who may read which stats (Task B1). The SERVER decides; the app only hides what the server refuses anyway.
//   owner, admin  every stats route (Earnings routes, Part C: owner only)
//   publisher     GET /v1/stats/posts (only their own posts) and GET /v1/stats/post/:slug for one of their own posts;
//                 every other stats route answers 403 stats_forbidden
// A publisher's own posts: the live posts whose NEWEST PUBLISHED draft carries the publisher's user id in
// drafts.published_author_id (set at publish time from the user the author resolved to; migration 0015). Never by name:
// a name can be freed by a rename and taken by someone else, and an author changed in git keeps no link. A post with no
// such row (every post published before 0015, or outside the app) or with a NULL id is in nobody's publisher scope.
// Unpublished drafts never grant scope. Owner and admin see every post.
// No dependencies.
import { error } from '../http.js';

export const PUBLISHER_ROUTES = Object.freeze(new Set(['posts', 'post']));
export const OWNER_ONLY_ROUTES = Object.freeze(new Set(['earnings']));
export const ROUTES = Object.freeze(new Set(['overview', 'realtime', 'posts', 'post', 'dim', 'events', 'search-terms', 'notfound', 'quality', 'search', 'indexing', 'speed', 'cloudflare-dims', 'earnings']));

/**
 * The scope of a user. `cat` = { posts: Map<slug, { authorId }> } (the live posts and the user id of their newest
 * published draft, see routes.js statsCatalog), or null when it was not read (then a publisher's slugs are empty).
 * -> { all: true, role } | { slugs: Set<string>, role }
 */
export function statsScope(user, cat) {
  const role = user?.role;
  if (role === 'owner' || role === 'admin') return { all: true, role };
  const slugs = new Set();
  const id = user?.id;
  if (role === 'publisher' && Number.isInteger(id) && id > 0 && cat?.posts) {
    for (const [slug, p] of cat.posts) if (Number.isInteger(p?.authorId) && p.authorId === id) slugs.add(slug);
  }
  return { slugs, role };
}

const forbidden = () => error(403, 'stats_forbidden');

/** Throws 403 stats_forbidden (a ready Response) unless the scope may read `route` (and `slug` for 'post'). */
export function assertStats(scope, route, slug) {
  if (!scope || !ROUTES.has(route)) throw forbidden();
  if (OWNER_ONLY_ROUTES.has(route)) {
    if (scope.role !== 'owner') throw forbidden();
    return;
  }
  if (scope.all === true && (scope.role === 'owner' || scope.role === 'admin')) return;
  if (!PUBLISHER_ROUTES.has(route) || scope.role !== 'publisher' || !(scope.slugs instanceof Set)) throw forbidden();
  if (route === 'post' && (typeof slug !== 'string' || !scope.slugs.has(slug))) throw forbidden();
}
