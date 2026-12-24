// Team management and the activity log. Every route is the owner's only (admin and publisher get 403 forbidden).
// Users are never deleted (audit rows and drafts point at them): they are deactivated. Every change is audited,
// never with a code, key or token in the detail.
import { json, error, readJson, noContent } from './http.js';
import { tempHash } from './crypto.js';
import { createInvite, newSalt, normEmail } from './auth.js';
import { accountKey } from './lockout.js';
import { requireSession, setupDone, recordEnds } from './session.js';
import { tidy, nameKey, HIDDEN } from './profile.js';
import { catalog } from './catalog.js';
import { audit } from './audit.js';
import { checkUsername } from './username.js';
import { usernameClash } from './username-db.js';
import { newTempPassword, TEMP_RESET_MS } from './temp-password.js';
import { TEMP_UPSERT } from './first-run.js';
import { sendMail, tempPasswordEmail } from './mail.js';
import { countDaily } from './challenge.js';
import { limit } from './limits.js';
import { NOT_LAST_OWNER } from './owner-guard.js';
import { endPasskeys } from './passkey-guard.js';
import { DEFAULT_SITE, maySite, sitesChoiceOf, storedSites } from './sites.js';

const JSON_LIMIT = 64 * 1024; // same as JSON_LIMIT in index.js (not imported: index.js imports this file)
const TEAM_ROLES = ['admin', 'publisher']; // the roles the owner can give; never a second owner
const AUDIT_DEFAULT = 50;
const AUDIT_MAX = 100;
// An invited address is plain ASCII local@domain.tld: letters, digits and . _ % + - in the local part (no leading, trailing or
// doubled dot), ASCII domain labels joined by dots, the last one letters only (so never an IP address), no trailing dot.
// Checked on what was typed, BEFORE any case folding, so a look-alike (Kelvin sign, Cyrillic a) never becomes a real letter.
const LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
export function emailOk(raw) {
  if (typeof raw !== 'string' || raw.length > 254) return false;
  const at = raw.indexOf('@');
  if (at < 1 || at !== raw.lastIndexOf('@')) return false;
  const local = raw.slice(0, at);
  const labels = raw.slice(at + 1).split('.');
  if (local.length > 64 || !/^[A-Za-z0-9._%+-]+$/.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  return labels.length >= 2 && labels.every((l) => LABEL_RE.test(l)) && /^[A-Za-z]{2,}$/.test(labels[labels.length - 1]);
}
export const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
export const owner = (env, request) => requireSession(env, request, { roles: ['owner'] });
export const invalid = (fields) => json({ error: 'invalid', fields }, 422);
export const target = (id) => `user:${id}`;

const userById = (env, id) => env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(Number(id)).first();

// One team entry. lastSeen: the newest seen_at of the user's sessions, or null. locked: the account lockout is running
// (login_fails 'acct:<email>' until in the future) or the lock after 100 wrong OTPs is set: the owner's Unlock clears both.
function entryOf(env, u, lastSeen, acctUntil, now) {
  const locked = u.otp_locked_at != null || (acctUntil != null && acctUntil > now);
  return { id: u.id, email: u.email, username: u.username ?? null, name: u.name, role: u.role, active: u.active === 1, setupDone: setupDone(u), lastSeen: lastSeen ?? null, deviceCount: u.device_count ?? 0, locked, sites: sitesChoiceOf(env, u) };
}

const LOCK_UNTIL = "(SELECT f.until FROM login_fails f WHERE f.key = 'acct:' || lower(trim(u.email)))";

export async function entry(env, id) {
  const u = await env.DB.prepare(
    `SELECT u.*, (SELECT MAX(seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen, (SELECT COUNT(*) FROM devices dv WHERE dv.user_id = u.id AND dv.removed_at IS NULL) AS device_count, ${LOCK_UNTIL} AS acct_until FROM users u WHERE u.id = ?`,
  ).bind(Number(id)).first();
  return entryOf(env, u, u.last_seen, u.acct_until, Date.now());
}

// GET /v1/team -> [{id, email, username, name, role, active, setupDone, lastSeen, deviceCount, locked}] (deviceCount: remembered devices, a count only) (username: null when none)
export async function teamListRoute(request, _m, env) {
  await owner(env, request);
  const { results } = await env.DB.prepare(
    `SELECT u.*, (SELECT MAX(seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen, (SELECT COUNT(*) FROM devices dv WHERE dv.user_id = u.id AND dv.removed_at IS NULL) AS device_count, ${LOCK_UNTIL} AS acct_until FROM users u ORDER BY u.id`,
  ).all();
  const now = Date.now();
  return json(results.map((u) => entryOf(env, u, u.last_seen, u.acct_until, now)));
}

// POST /v1/team/invite {email, name, role: admin|publisher, username?} -> {code, linksTo?} (the invitation key, shown once; only
// its keyed hash is stored; linksTo = the slug of the site author the user will be linked to). 400 bad_request for unknown keys or wrong
// types; 422 fields for values (a name equal, as compared by nameKey, to a user's or to a site author's other than the
// one it links to is taken; a username that is not 3 to 30 of a-z 0-9 . _ - or is a reserved word, see username.js);
// 409 user_exists for any existing email (a reset is the way back in); 409 username_taken for a username (any case) that
// belongs to someone already; 503 catalog_unavailable when the site's authors cannot be read. The username is optional
// (a person without one signs in by email); the app asks for it.
export async function inviteRoute(request, _m, env) {
  const { user } = await owner(env, request);
  await limit(env, user, 'invite');
  const body = await readJson(request, JSON_LIMIT);
  if (!Object.keys(body).every((k) => ['email', 'name', 'role', 'username', 'sites'].includes(k))) return error(400, 'bad_request');
  // the websites this person will work on: 'all' (also when nothing is sent) or a list of site ids
  const sites = storedSites(env, own(body, 'sites') ? body.sites : 'all');
  if (sites === undefined) return error(400, 'bad_request');
  const onFirst = maySite({ role: body.role, sites }, DEFAULT_SITE);
  if (typeof body.email !== 'string' || typeof body.name !== 'string' || typeof body.role !== 'string') return error(400, 'bad_request');
  if (own(body, 'username') && typeof body.username !== 'string') return error(400, 'bad_request');

  const email = normEmail(body.email);
  const emailOkNow = emailOk(body.email.trim());
  const name = tidy(body.name);
  const fields = {};
  if (!emailOkNow) fields.email = 'Email looks incorrect.';
  if (HIDDEN.test(body.name.trim())) fields.name = 'Name has hidden characters.';
  else if ([...name].length < 2 || [...name].length > 60) fields.name = 'Name needs 2 to 60 characters.';
  if (!TEAM_ROLES.includes(body.role)) fields.role = 'Role must be admin or publisher.';
  let username = null;
  if (own(body, 'username')) {
    const c = checkUsername(body.username);
    if (c.ok) username = c.username;
    else fields.username = c.reason === 'reserved' ? 'That username is not available.' : 'Username needs 3 to 30 letters, digits, dots, underscores or hyphens.';
  }
  if (Object.keys(fields).length) return invalid(fields);

  if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) return error(409, 'user_exists');
  if (username && await usernameClash(env, username)) return error(409, 'username_taken'); // also dots, underscores, hyphens and look-alike letters

  let authors;
  try {
    authors = (await catalog(env)).authors;
  } catch {
    return error(503, 'catalog_unavailable');
  }
  // The site author this invite will link to, as profile.js linkedAuthor() will on the first profile save: the author
  // whose email is the invited email; else an author WITHOUT an email whose name is the invited name. Never one another
  // user already holds. That author's name is free for this invite; every other author's name, and every user's, is taken.
  const key = nameKey(name);
  const { results } = await env.DB.prepare('SELECT name, name_key, author_slug FROM users').all();
  const held = new Set(results.map((u) => u.author_slug).filter(Boolean));
  const listed = authors.filter((a) => a && typeof a === 'object' && typeof a.name === 'string' && typeof a.slug === 'string');
  const hasEmail = (a) => typeof a.email === 'string' && a.email.trim() !== '';
  const byEmail = listed.find((a) => hasEmail(a) && normEmail(a.email) === email);
  // an author page belongs to the first website: someone who does not work there is linked to none
  const link = !onFirst ? null : byEmail
    ? (held.has(byEmail.slug) ? null : byEmail)
    : listed.find((a) => !hasEmail(a) && !held.has(a.slug) && nameKey(a.name) === key) || null;
  const taken = new Set(authors.filter((a) => a && typeof a.name === 'string' && a !== link).map((a) => nameKey(a.name)));
  for (const u of results) taken.add(u.name_key || nameKey(u.name));
  if (taken.has(key)) return invalid({ name: 'That name is taken.' });

  let code;
  try {
    code = await createInvite(env, { email, name, role: body.role }, { nameKey: key, onlyNew: true, username, sites });
  } catch (e) {
    if (e?.code === 'user_exists') return error(409, 'user_exists');
    const msg = String(e?.message);
    if (/name_key/.test(msg)) return invalid({ name: 'That name is taken.' }); // an invite at the same moment
    if (/username/.test(msg)) return error(409, 'username_taken'); // the same username at the same moment
    if (/UNIQUE/i.test(msg)) return error(409, 'user_exists');
    throw e;
  }
  const u = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  await audit(env, user.id, 'team.invite', target(u.id), { email, role: body.role, sites: sites === null ? 'all' : JSON.parse(sites), ...(link ? { linksTo: link.slug } : {}) });
  return json(link ? { code, linksTo: link.slug } : { code });
}

// The team member :id, or a ready Response: 404 not_found, or 403 forbidden for the owner (never a target).
export async function member(env, id, { allowOwner = false } = {}) {
  const u = await userById(env, id);
  if (!u) throw error(404, 'not_found');
  if (u.role === 'owner' && !allowOwner) throw error(403, 'forbidden');
  return u;
}

// PATCH /v1/team/:id {role?: admin|publisher, active?: boolean} -> the team entry.
// A role change ends all the user's sessions (what setup asks for depends on the role); deactivation ends them too;
// reactivation makes none. The owner cannot be changed (so cannot deactivate themselves), and nobody becomes owner.
export async function patchRoute(request, m, env) {
  const { user } = await owner(env, request);
  const body = await readJson(request, JSON_LIMIT);
  const keys = Object.keys(body);
  if (!keys.length || !keys.every((k) => k === 'role' || k === 'active' || k === 'sites')) return error(400, 'bad_request');
  const sites = own(body, 'sites') ? storedSites(env, body.sites) : undefined;
  if (own(body, 'sites') && sites === undefined) return error(400, 'bad_request');
  if (own(body, 'role') && typeof body.role !== 'string') return error(400, 'bad_request');
  if (own(body, 'active') && typeof body.active !== 'boolean') return error(400, 'bad_request');
  if (own(body, 'role') && !TEAM_ROLES.includes(body.role)) return invalid({ role: 'Role must be admin or publisher.' });
  const u = await member(env, m[1]);

  const steps = [];
  const notes = [];
  if (own(body, 'role') && body.role !== u.role) {
    steps.push(env.DB.prepare(`UPDATE users SET role = ? WHERE id = ? AND role != 'owner' AND ${NOT_LAST_OWNER}`).bind(body.role, u.id));
    notes.push(['team.role', { from: u.role, to: body.role }]);
  }
  // the websites: only the owner reaches this route. The person is signed out, so their app starts again on what they have now.
  let movedSites = false;
  if (own(body, 'sites') && (sites ?? null) !== (u.sites ?? null)) {
    // someone who comes to the first website: their profile was saved without a look at its authors (profile.js reads
    // nothing of that website for an outsider), so the name and the address are compared now. Refused when either belongs
    // to an author they are not linked to; they change it in Author profile first.
    if (!maySite(u, DEFAULT_SITE) && maySite({ role: u.role, sites }, DEFAULT_SITE)) {
      let authors;
      try {
        authors = (await catalog(env)).authors.filter((a) => a && typeof a === 'object');
      } catch {
        return error(503, 'catalog_unavailable');
      }
      const key = u.name_key || nameKey(u.name);
      // their own author entry (the one stored, or the one with their email) is theirs; a name alone never makes it theirs here
      const mine = u.author_slug ?? authors.find((a) => typeof a.email === 'string' && a.email.trim().toLowerCase() === u.email)?.slug ?? null;
      const clash = authors.some((a) => a.slug !== mine && ((u.slug && a.slug === u.slug) || (typeof a.name === 'string' && nameKey(a.name) === key)));
      if (clash) return error(409, 'profile_conflict');
    }
    steps.push(env.DB.prepare(`UPDATE users SET sites = ? WHERE id = ? AND role != 'owner'`).bind(sites, u.id));
    notes.push(['team.sites', { from: sitesChoiceOf(env, u), to: sites === null ? 'all' : JSON.parse(sites) }]);
    movedSites = true;
  }
  const active = own(body, 'active') ? (body.active ? 1 : 0) : u.active;
  if (active !== u.active) {
    steps.push(env.DB.prepare(`UPDATE users SET active = ? WHERE id = ? AND role != 'owner' AND ${NOT_LAST_OWNER}`).bind(active, u.id));
    notes.push(['team.active', { active: active === 1 }]);
  }
  // a deactivated person's app is told why (account_off); a role change only signs out
  if (active === 0) steps.push(...recordEnds(env, 'deactivated', 'user_id = ?', [u.id]), ...endPasskeys(env, u.id)); // passkeys end with the account's access
  if (notes.some(([a]) => a === 'team.role') || movedSites || active === 0) steps.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id));
  // deactivation forgets the person's devices too, so a sign-in after reactivation alerts again
  if (active === 0) steps.push(env.DB.prepare('UPDATE devices SET removed_at = ? WHERE user_id = ? AND removed_at IS NULL').bind(Date.now(), u.id));
  if (steps.length) await env.DB.batch(steps);
  for (const [action, detail] of notes) await audit(env, user.id, action, target(u.id), detail);
  return json(await entry(env, u.id));
}

// POST /v1/team/:id/reset -> {temp, expiresIn: 86400, emailed}. Clears the password (with a new salt), the authenticator
// (secret, pending secret, last step), the backup OTPs and the account lockout, ends every session, forgets the person's
// devices (the next sign-in from any of them alerts again), and makes a TEMPORARY PASSWORD valid 24 hours (temp-password.js):
// returned ONCE here, to the owner, and emailed to the member's own address (emailed: false when the send failed or was
// held back: the owner still has it; the failure is audited mail.fail with the error code only). It replaces any earlier
// invitation or temporary password (one credential per person). The member then uses it with POST /v1/temp-password/accept
// to create a new password and goes through first-login setup again (the authenticator included). Keeps the profile,
// author link, username, name and drafts. A deactivated user is 409 inactive (reactivate first). Owner only; the owner is
// never a target (403 forbidden). Audited team.reset without the password.
export async function resetRoute(request, m, env) {
  const { user } = await owner(env, request);
  const u = await member(env, m[1]);
  if (u.active !== 1) return error(409, 'inactive'); // reactivate first; an inactive user could not use the password
  const now = Date.now();
  const temp = newTempPassword();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET pw_hash = NULL, salt = ?, totp_enc = NULL, totp_on = 0, totp_pending = NULL, totp_pending_at = NULL, totp_last_step = 0, otp_fails = 0, otp_locked_at = NULL, bootstrap_hash = NULL, bootstrap_expires_at = NULL WHERE id = ? AND role != 'owner'",
    ).bind(newSalt(), u.id),
    env.DB.prepare('DELETE FROM login_fails WHERE key = ?').bind(accountKey(u.email)),
    env.DB.prepare('DELETE FROM recovery_codes WHERE user_id = ?').bind(u.id),
    ...recordEnds(env, 'reset', 'user_id = ?', [u.id]),
    ...endPasskeys(env, u.id, now), // a reset is a recovery: passkeys do not outlive it
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id),
    env.DB.prepare('UPDATE devices SET removed_at = ? WHERE user_id = ? AND removed_at IS NULL').bind(now, u.id),
    env.DB.prepare(TEMP_UPSERT).bind(u.id, await tempHash(env.PEPPER, temp), now + TEMP_RESET_MS, now),
  ]);
  await audit(env, user.id, 'team.reset', target(u.id));
  let emailed = false;
  if (await countDaily(env, now)) {
    const sent = await sendMail(env, { to: u.email, ...tempPasswordEmail({ password: temp, purpose: 'reset', at: now }) });
    emailed = sent.ok;
    if (!sent.ok) await audit(env, u.id, 'mail.fail', target(u.id), { code: sent.code });
  } else {
    await audit(env, u.id, 'mail.fail', target(u.id), { code: 'E_DAILY_LIMIT_CMS' });
  }
  return json({ temp, expiresIn: TEMP_RESET_MS / 1000, emailed });
}

// POST /v1/team/:id/unlock (owner only) -> {ok: true}. Clears the person's ACCOUNT lockout (count, lock and doubling),
// for someone locked out by others' wrong tries, and the lock after 100 wrong OTPs in a row (users.otp_fails,
// otp_locked_at); the owner may clear their own too. Network locks are not touched.
// Audited team.lock_cleared. 404 when there is no such person.
export async function unlockMemberRoute(request, m, env) {
  const { user } = await owner(env, request);
  const u = await member(env, m[1], { allowOwner: true });
  const [r] = await env.DB.batch([
    env.DB.prepare('DELETE FROM login_fails WHERE key = ?').bind(accountKey(u.email)),
    env.DB.prepare('UPDATE users SET otp_fails = 0, otp_locked_at = NULL WHERE id = ?').bind(u.id),
  ]);
  await audit(env, user.id, 'team.lock_cleared', target(u.id), { cleared: (r.meta?.changes ?? 0) > 0, otpLock: u.otp_locked_at != null });
  return json({ ok: true });
}

// GET /v1/team/:id/sessions -> {sessions: [{id, device, created_at, seen_at, expires_at}]}. Never a token hash.
export async function teamSessionsRoute(request, m, env) {
  await owner(env, request);
  const u = await member(env, m[1], { allowOwner: true });
  const { results } = await env.DB.prepare('SELECT id, device, created_at, seen_at, expires_at FROM sessions WHERE user_id = ? ORDER BY seen_at DESC')
    .bind(u.id).all();
  return json({ sessions: results });
}

// DELETE /v1/team/:id/sessions -> 204. Ends every session of the user.
export async function teamEndSessionsRoute(request, m, env) {
  const { user } = await owner(env, request);
  const u = await member(env, m[1], { allowOwner: true });
  const r = await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id).run();
  await audit(env, user.id, 'team.sessions_end', target(u.id), { count: r.meta?.changes ?? 0 });
  return noContent();
}

function parseDetail(text) {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

// GET /v1/audit?before=<id>&limit=<1..100> -> {items: [{id, at, actorId, actorName, action, target, detail}], next}.
// Newest first by id; next is the last id when more exist, else null. 400 bad_request for any other value.
export async function auditRoute(request, _m, env) {
  await owner(env, request);
  const q = new URL(request.url).searchParams;
  const int = (k, fallback) => {
    if (!q.has(k)) return fallback;
    const v = q.get(k);
    return /^[1-9][0-9]{0,15}$/.test(v) ? Number(v) : NaN;
  };
  const limit = int('limit', AUDIT_DEFAULT);
  const before = int('before', null);
  if (Number.isNaN(limit) || limit > AUDIT_MAX || Number.isNaN(before)) return error(400, 'bad_request');
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.at, a.actor_id, a.action, a.target, a.detail_json, COALESCE(u.name, json_extract(CASE WHEN json_valid(a.detail_json) THEN a.detail_json ELSE '{}' END, '$.actor_label')) AS actor_name
     FROM audit a LEFT JOIN users u ON u.id = a.actor_id
     ${before == null ? '' : 'WHERE a.id < ?'} ORDER BY a.id DESC LIMIT ?`,
  ).bind(...(before == null ? [] : [before]), limit + 1).all();
  const more = results.length > limit;
  const items = results.slice(0, limit).map((a) => ({
    id: a.id, at: a.at, actorId: a.actor_id, actorName: a.actor_name ?? null, action: a.action, target: a.target, detail: parseDetail(a.detail_json),
  }));
  return json({ items, next: more ? items[items.length - 1].id : null });
}
