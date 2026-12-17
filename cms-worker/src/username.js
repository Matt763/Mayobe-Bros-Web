// Usernames (owner's decision 2026-12-14). A person signs in with a username OR their email; the username is lowercase
// letters, digits, dot, underscore and hyphen, 3 to 30 characters, unique. Pure functions, no dependencies: the Worker, the
// owner's script (scripts/owner-invite.mjs) and the tests all use this one file. The database has its own CHECK and unique
// index behind it (migration 0018).

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 30;
const SHAPE = /^[a-z0-9._-]+$/;

// Names nobody may take: roles, the company, and the words that look like staff, system or mail accounts. A name is also
// refused when it only differs by dots, underscores or hyphens ("ad.min", "mayobe_bros").
export const RESERVED = new Set([
  'admin', 'administrator', 'owner', 'root', 'system', 'support', 'mayobe', 'mayobebros', 'ceo', 'staff', 'team', 'moderator',
  'mod', 'editor', 'publisher', 'security', 'help', 'info', 'contact', 'billing', 'postmaster', 'webmaster', 'hostmaster',
  'abuse', 'noreply', 'api', 'www', 'mail', 'email', 'null', 'undefined', 'anonymous', 'guest', 'superuser', 'sysadmin',
  'official', 'service', 'bot',
]);

// A typed username as compared and stored: trimmed, ASCII letters lower-cased. Only ASCII is folded: a full toLowerCase()
// turns the Kelvin sign (U+212A) into "k" and a dotted capital I into "i" plus a mark, so a look-alike would equal a real
// name. Any other character stays as typed, fails the shape check and matches no stored name.
export const normUsername = (s) => String(s ?? '').trim().replace(/[A-Z]/g, (c) => c.toLowerCase());

// { ok: true, username } for a good one, else { ok: false, reason: 'shape' | 'reserved' }. Anything that is not a string is a bad shape.
export function checkUsername(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: 'shape' };
  const username = normUsername(raw);
  if (username.length < USERNAME_MIN || username.length > USERNAME_MAX || !SHAPE.test(username)) return { ok: false, reason: 'shape' };
  if (RESERVED.has(username) || RESERVED.has(username.replace(/[._-]/g, ''))) return { ok: false, reason: 'reserved' };
  return { ok: true, username };
}

// The look-alike form of a username: lower case, dots, underscores and hyphens left out, "rn" as "m", "vv" as "w", "0" as "o" and
// "1" or "i" as "l". Two usernames with the same skeleton are the same name to a person ("mclean.mbaga", "mclean_mbaga",
// "rnclean.mbaga" and "mclean.mbaga" would be taken for one another), so only one of them may exist.
export const usernameSkeleton = (s) => normUsername(s).replace(/[._-]/g, '').replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/0/g, 'o').replace(/[1i]/g, 'l');
