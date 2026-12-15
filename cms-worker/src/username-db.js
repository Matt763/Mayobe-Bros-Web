// The database side of the username rule: a username is taken when ANY other person's name has the same look-alike form (username.js
// usernameSkeleton: capitals, dots, underscores and hyphens do not count, "rn" is "m", "0" is "o", "1" and "i" are "l"). The unique
// indexes of the database (migration 0018 and 0020) are the last lock for the plain cases; this is the full rule, used by every
// route that sets a username (an invitation, a person's own change, the owner's edit).
import { usernameSkeleton } from './username.js';

// True when another person (not `exceptId`) already has a username that looks like `username`.
export async function usernameClash(env, username, exceptId = 0) {
  const want = usernameSkeleton(username);
  const { results } = await env.DB.prepare('SELECT username FROM users WHERE username IS NOT NULL AND id != ?').bind(exceptId).all();
  return results.some((r) => usernameSkeleton(r.username) === want);
}
