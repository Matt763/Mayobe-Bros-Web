// Who may read which stats (Task B1). The SERVER decides; the app only hides what the server refuses anyway.
//   owner, admin  every stats route (Earnings routes, Part C: owner only)
//   publisher     GET /v1/stats/posts (only their own posts) and GET /v1/stats/post/:slug for one of their own posts;
//                 every other stats route answers 403 stats_forbidden
// A publisher's own posts: the live posts whose front-matter `author` equals the user's profile NAME (the same name
// matching the app uses for "Mine"; matching is by name, not by user id, because a post file carries only the name).
// No dependencies.
import { error } from '../http.js';

export const PUBLISHER_ROUTES = Object.freeze(new Set(['posts', 'post']));
export const OWNER_ONLY_ROUTES = Object.freeze(new Set(['earnings']));
export const ROUTES = Object.freeze(new Set(['overview', 'realtime', 'posts', 'post', 'dim', 'events', 'search-terms', 'notfound', 'quality', 'earnings']));

/** The user's author name: profile name, else the invite name ('' when neither is set). */
export function profileName(user) {
  try {
    const p = JSON.parse(user?.profile_json || '{}');
    if (p && typeof p.name === 'string' && p.name.trim()) return p.name.trim();
  } catch { /* fall back to the invite name */ }
  return typeof user?.name === 'string' ? user.name.trim() : '';
}

/**
 * The scope of a user. `cat` = { posts: Map<slug, { author }> } (the live posts and their front-matter authors, see
 * routes.js statsCatalog), or null when it was not read (then a publisher's slugs are empty: nothing of theirs is shown).
 * -> { all: true, role } | { slugs: Set<string>, role }
 */
export function statsScope(user, cat) {
  const role = user?.role;
  if (role === 'owner' || role === 'admin') return { all: true, role };
  const slugs = new Set();
  const name = profileName(user);
  if (role === 'publisher' && name && cat?.posts) {
    for (const [slug, p] of cat.posts) if (typeof p?.author === 'string' && p.author.trim() === name) slugs.add(slug);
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
