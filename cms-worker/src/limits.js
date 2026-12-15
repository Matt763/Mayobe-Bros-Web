// Per-person budgets for the routes that cost something (GitHub calls, storage, mail). One counter per person and
// bucket in login_fails (keys "rl:<bucket>:<user id>"), the same atomic statement the salt route uses. A refused call
// answers 429 rate_limited with Retry-After; the counter keeps counting refused calls inside the window.
import { throttle } from './lockout.js';

export const BUDGETS = {
  publish: [30, 10 * 60 * 1000], // publish, unpublish and delete together
  upload: [60, 10 * 60 * 1000], // draft pictures
  draft: [120, 60 * 60 * 1000], // new drafts
  invite: [20, 60 * 60 * 1000], // team invitations
  read: [2000, 10 * 60 * 1000], // the routes that read the site from GitHub (posts list, one post, site)
  vault: [30, 10 * 60 * 1000], // Settings > Connections: every call of the screen, tests and changes together
};

// THROWS a ready 429 Response when `user` has used up the bucket.
export async function limit(env, user, bucket) {
  const [max, windowMs] = BUDGETS[bucket];
  const r = await throttle(env, `rl:${bucket}:${user.id}`, max, windowMs, Date.now());
  if (r.ok) return;
  throw new Response(JSON.stringify({ error: 'rate_limited' }), {
    status: 429,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'retry-after': String(r.wait),
    },
  });
}
