// First-login setup that is not the password: the authenticator (TOTP) with its backup OTPs (stored as recovery_codes),
// the author profile and
// the profile photo. Also authorEntry(), the user's entry for site.config.json "authors".
import { DEFAULT_SITE, maySite } from './sites.js';
import { passkeysRemainCheck, passkeysRemainNotice } from './passkey-guard.js';
import { json, error, readJson, readBytes, noContent } from './http.js';
import { newTotpSecret, totpCode, safeEqual, seal, unseal, normOtp, backupHash } from './crypto.js';
import { meOf, normEmail, parseProfile, randomCode, isKey } from './auth.js';
import { requireSession, setupDone } from './session.js';
import { checkCurrent, countedTry, codesOk } from './login.js';
import { securityNotice } from './devices.js';
import { catalog, postAuthors } from './catalog.js';
import { audit } from './audit.js';
import { webpStrict } from './webp.js';
import { isWindowsReserved } from './reserved.js';
import { SLUG_RE } from '../../scripts/lib/validate.mjs';

const JSON_LIMIT = 64 * 1024; // same as JSON_LIMIT in index.js (not imported: index.js imports this file)
const ISSUER = 'Mayobe Bros Admin';
const RECOVERY_COUNT = 10;
const PHOTO_MAX = 120 * 1024;
const PHOTO_MIN_PX = 256;
const PHOTO_MAX_PX = 1024;
const PENDING_MS = 15 * 60 * 1000; // a pending TOTP secret can be confirmed for this long
// Profile limits (the plan's Global Constraints): role line 3-80 characters, bio 150-700.
const ROLE_LINE = [3, 80];
const BIO_CHARS = [150, 700];

// ---------- phone code ----------

// The latest 30 s step (this one or one either side) whose code is `code`, or 0.
async function matchStep(secret, code, now) {
  const c = code.trim();
  if (!/^[0-9]{6}$/.test(c)) return 0;
  const step = Math.floor(now / 30000);
  let matched = 0;
  for (const s of [step - 1, step, step + 1]) {
    if (safeEqual(await totpCode(secret, s * 30), c)) matched = s;
  }
  return matched;
}

// 10 backup OTPs, each 13 characters from the unambiguous alphabet (about 64 bits, NIST SP 800-63B-4 4.2.1.1), shown
// grouped XXXX-XXXX-XXXXX.
export const BACKUP_LEN = 13;
function recoveryCodes() {
  const out = new Set();
  while (out.size < RECOVERY_COUNT) {
    const c = randomCode(BACKUP_LEN);
    out.add(`${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`);
  }
  return [...out];
}

// The stored form of a shown backup OTP for user userId (keyed, see crypto.js backupHash).
const storedBackup = (env, userId, shown) => backupHash(env.PEPPER, userId, normOtp(shown));

// POST /v1/me/totp/start {key?, totp? | backup?} -> {secret, uri}. The new secret is kept sealed as PENDING (with
// its time; it can be confirmed for 15 minutes): an active secret is replaced only by /confirm, and starting again
// replaces the pending one. Who must prove what (a session alone is never enough once setup is done):
//   - TOTP on: the current password key AND a current authenticator OTP or an unused backup OTP (the lost-phone
//     path) (400 bad_key without a key, 401 otp_needed without an OTP; a wrong key or OTP counts toward the lockout);
//   - TOTP off but setup done (the gate is open): the current password key;
//   - still in first-login setup: nothing more (the session was made from the invite or password moments ago).
export async function totpStartRoute(request, _m, env, ctx) {
  const { user } = await requireSession(env, request, { allowSetup: true });
  const body = request.body ? await readJson(request, JSON_LIMIT) : {};
  if (!codesOk(body)) return error(400, 'bad_request');
  const on = user.totp_on === 1;
  if (on || setupDone(user)) {
    if (!isKey(body.key)) return error(400, 'bad_key');
    const refused = await checkCurrent(env, request, user, { key: body.key, code: on, totp: body.totp, backup: body.backup }, 'totp_start', ctx);
    if (refused) return refused.res;
  }
  return json(await startPending(env, user));
}

// A NEW authenticator secret, kept sealed as pending (the old one keeps working until the new one is confirmed). Returns {secret, uri}.
export async function startPending(env, user) {
  const secret = newTotpSecret();
  await env.DB.prepare('UPDATE users SET totp_pending = ?, totp_pending_at = ? WHERE id = ?')
    .bind(await seal(secret, env.TOTP_KEY), Date.now(), user.id).run();
  const label = encodeURIComponent(`${ISSUER}:${user.email}`).replace(/%3A/g, ':').replace(/%40/g, '@');
  return { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}` };
}

// POST /v1/me/totp/confirm {code} -> {recoveryCodes: [10 x "XXXX-XXXX-XXXXX"]}: the backup OTPs, shown this once
// (only their keyed hashes are kept, as login checks them). Replacing an active authenticator sends the
// "authenticator changed" notice.
//   - nothing pending, or a pending secret that cannot be opened: 400 code_invalid;
//   - pending for more than 15 minutes: 400 code_expired, and the pending secret is cleared;
//   - every code checked is a try counted by the sign-in lockout (reason totp_confirm): a wrong code is 400
//     code_invalid, and a locked account or network is 429.
// The step used is recorded (totp_last_step), so the same code cannot then sign in. Earlier recovery codes are replaced,
// every other session of the user is ended (none of them gave this phone's code), and recovery_acked goes to 0, so the
// setup gate stays shut until the app says the new codes are saved. Everything happens in one batch that applies only
// while the same pending secret is still there.
export async function totpConfirmRoute(request, _m, env, ctx) {
  const { user, session } = await requireSession(env, request, { allowSetup: true });
  const { code } = await readJson(request, JSON_LIMIT);
  if (typeof code !== 'string') return error(400, 'bad_request');
  if (!user.totp_pending) return error(400, 'code_invalid');
  if (!(Date.now() - (user.totp_pending_at ?? 0) <= PENDING_MS)) {
    await env.DB.prepare('UPDATE users SET totp_pending = NULL, totp_pending_at = NULL WHERE id = ? AND totp_pending = ?')
      .bind(user.id, user.totp_pending).run();
    return error(400, 'code_expired');
  }
  let secret;
  try {
    secret = await unseal(user.totp_pending, env.TOTP_KEY);
  } catch {
    return error(400, 'code_invalid');
  }
  let step = 0;
  const refused = await countedTry(env, request, user, 'totp_confirm', async (now) => (step = await matchStep(secret, code, now)) > 0);
  if (refused) return refused.res.status === 401 ? error(400, 'code_invalid') : refused.res;

  const wasOn = user.totp_on === 1;
  const remain = wasOn && (await passkeysRemainCheck(env, user.id)); // passkeys stay after a change of one's own authenticator: say so (fail closed)
  const codes = recoveryCodes();
  const still = 'EXISTS (SELECT 1 FROM users WHERE id = ? AND totp_pending = ?)';
  const results = await env.DB.batch([
    env.DB.prepare(`DELETE FROM recovery_codes WHERE user_id = ? AND ${still}`).bind(user.id, user.id, user.totp_pending),
    ...(await Promise.all(codes.map(async (c) => env.DB.prepare(`INSERT INTO recovery_codes (user_id, code_hash) SELECT ?, ? WHERE ${still}`)
      .bind(user.id, await storedBackup(env, user.id, c), user.id, user.totp_pending)))),
    env.DB.prepare(`DELETE FROM sessions WHERE user_id = ? AND id != ? AND ${still}`).bind(user.id, session.id, user.id, user.totp_pending),
    env.DB.prepare(
      'UPDATE users SET totp_enc = totp_pending, totp_pending = NULL, totp_pending_at = NULL, totp_on = 1, totp_last_step = MAX(totp_last_step, ?), recovery_acked = 0, recovery_session = ?, recovery_at = ? WHERE id = ? AND totp_pending = ? RETURNING id',
    ).bind(step, session.id, Date.now(), user.id, user.totp_pending),
  ]);
  if (!results.at(-1)?.results?.length) return error(400, 'code_invalid');
  await audit(env, user.id, 'totp.on', `user:${user.id}`, { replaced: wasOn });
  await audit(env, user.id, 'recovery.made', `user:${user.id}`, { count: RECOVERY_COUNT });
  if (wasOn) await securityNotice(env, ctx, user, 'authenticator');
  if (remain) await passkeysRemainNotice(env, ctx, user.id);
  return json({ recoveryCodes: codes });
}

// While recovery_acked = 0 only the session that was given the codes, or one created after they were issued (it gave the
// password and the phone code), may make new setup codes or say they are saved. Every other session of the user was
// ended in the issuing batch; this also covers one that slipped past it. NULL issuer: codes from before migration 0010.
export const mayRecover = (user, session) => user.recovery_session == null || session.id === user.recovery_session
  || session.created_at >= (user.recovery_at ?? 0);

// POST /v1/setup/recovery-ack -> me. The user confirmed in the app that the recovery codes are saved; for roles that
// need TOTP this is the last part of the phone step. Idempotent (a second call changes and audits nothing).
// 409 totp_off when TOTP is not on (there are no codes to have saved).
export async function recoveryAckRoute(request, _m, env) {
  const { user, session } = await requireSession(env, request, { allowSetup: true });
  if (user.totp_on !== 1) return error(409, 'totp_off');
  if (user.recovery_acked === 0 && !mayRecover(user, session)) return error(409, 'not_allowed');
  const r = await env.DB.prepare('UPDATE users SET recovery_acked = 1 WHERE id = ? AND totp_on = 1 AND recovery_acked = 0').bind(user.id).run();
  if (r.meta?.changes) await audit(env, user.id, 'recovery.acked', `user:${user.id}`, {});
  return json(meOf(await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first()));
}

// POST /v1/setup/recovery-regenerate -> {recoveryCodes}. Only while setup is NOT done because TOTP is on and its codes
// are not yet acknowledged (the app was closed after the confirm and before "I saved them"): the earlier codes, never
// seen to be saved, are replaced by 10 new ones, shown this once. Any other time 409 not_allowed (new codes after setup
// come with a new phone, which needs the password and a current code). The sessions that can get here are the confirming
// one and later sign-ins, which needed the phone's code: the confirm ended every other session. One batch that applies
// only while still unacknowledged.
export async function recoveryRegenerateRoute(request, _m, env) {
  const { user, session } = await requireSession(env, request, { allowSetup: true });
  if (user.totp_on !== 1 || user.recovery_acked !== 0 || setupDone(user) || !mayRecover(user, session)) return error(409, 'not_allowed');
  const codes = recoveryCodes();
  const still = 'EXISTS (SELECT 1 FROM users WHERE id = ? AND totp_on = 1 AND recovery_acked = 0)';
  const results = await env.DB.batch([
    env.DB.prepare(`DELETE FROM recovery_codes WHERE user_id = ? AND ${still}`).bind(user.id, user.id),
    ...(await Promise.all(codes.map(async (c) => env.DB.prepare(`INSERT INTO recovery_codes (user_id, code_hash) SELECT ?, ? WHERE ${still} RETURNING user_id`)
      .bind(user.id, await storedBackup(env, user.id, c), user.id)))),
  ]);
  if (!results.at(-1)?.results?.length) return error(409, 'not_allowed');
  await audit(env, user.id, 'recovery.made', `user:${user.id}`, { count: RECOVERY_COUNT, regenerated: true });
  return json({ recoveryCodes: codes });
}

// POST /v1/me/recovery {key, totp} -> {recoveryCodes}: new backup OTPs from the Account screen (Task 15). Needs the
// current password key AND a current authenticator OTP (never a backup OTP: 400 for one), checked through the sign-in
// lockout (a wrong key or OTP is counted; 401 otp_needed without one counts nothing; 429 when locked). The earlier
// ones are replaced by 10 new ones, shown this once, and recovery_acked goes to 0: the setup gate stays shut until the
// app says they are saved (POST /v1/setup/recovery-ack). This is the one way setup turns undone for a set-up user, and
// it needed the password and the phone. Every other session of the user is ended in the same batch, and this session
// is recorded as the issuer (mayRecover). 409 totp_off when TOTP is not on. Sends the "backup OTPs renewed" notice.
export async function myRecoveryRoute(request, _m, env, ctx) {
  const { user, session } = await requireSession(env, request, { allowSetup: true });
  const body = await readJson(request, JSON_LIMIT);
  if (!Object.keys(body).every((k) => k === 'key' || k === 'totp')) return error(400, 'bad_request');
  if (body.totp !== undefined && typeof body.totp !== 'string') return error(400, 'bad_request');
  if (!isKey(body.key)) return error(400, 'bad_key');
  if (user.totp_on !== 1) return error(409, 'totp_off');
  const refused = await checkCurrent(env, request, user, { key: body.key, code: true, totp: body.totp }, 'recovery_regenerate', ctx);
  if (refused) return refused.res;
  const codes = recoveryCodes();
  const still = 'EXISTS (SELECT 1 FROM users WHERE id = ? AND totp_on = 1)';
  const results = await env.DB.batch([
    env.DB.prepare(`DELETE FROM recovery_codes WHERE user_id = ? AND ${still}`).bind(user.id, user.id),
    ...(await Promise.all(codes.map(async (c) => env.DB.prepare(`INSERT INTO recovery_codes (user_id, code_hash) SELECT ?, ? WHERE ${still}`)
      .bind(user.id, await storedBackup(env, user.id, c), user.id)))),
    // every other session of the user ends (plain signed_out, no reason kept): none of them gave this password and code,
    // and while the codes are unacknowledged they must not reach setup/recovery-regenerate
    env.DB.prepare(`DELETE FROM sessions WHERE user_id = ? AND id != ? AND ${still}`).bind(user.id, session.id, user.id),
    env.DB.prepare('UPDATE users SET recovery_acked = 0, recovery_session = ?, recovery_at = ? WHERE id = ? AND totp_on = 1 RETURNING id')
      .bind(session.id, Date.now(), user.id),
  ]);
  if (!results.at(-1)?.results?.length) return error(409, 'totp_off');
  await audit(env, user.id, 'recovery.regenerate', `user:${user.id}`, { count: RECOVERY_COUNT });
  await securityNotice(env, ctx, user, 'backup_renewed');
  return json({ recoveryCodes: codes });
}

// ---------- profile ----------

const FIELDS = new Set(['name', 'slug', 'roleLine', 'bio', 'photoAlt', 'social']);
const SOCIAL = {
  facebook: ['facebook.com'],
  twitter: ['x.com', 'twitter.com'],
  instagram: ['instagram.com'],
  linkedin: ['linkedin.com'],
};
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const chars = (s) => [...s].length;
// NFKC, whitespace runs (including no-break spaces) collapsed to one space, trimmed.
export const tidy = (s) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();
// The form names are compared in: tidy and lower case ('' for a non-string).
export const nameKey = (s) => (typeof s === 'string' ? tidy(s).toLowerCase() : '');
// Control and format characters (zero-width, bidi overrides, BOM...). Name and role line may hold none of them once
// trimmed; a bio may hold line breaks and tabs, nothing else of the kind.
export const HIDDEN = /[\p{Cc}\p{Cf}]/u;
const HIDDEN_BIO = /(?![\n\t])[\p{Cc}\p{Cf}]/u;
// A bio's text: \r\n and \r become \n, trimmed, 3 or more line breaks in a row become 2 (one blank line).
const tidyBio = (s) => s.replace(/\r\n?/g, '\n').trim().replace(/\n{3,}/g, '\n\n');
const isPlain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

// The body's shape: only known keys (so never __proto__, constructor or prototype), strings where strings go.
function shapeOk(b) {
  if (!Object.keys(b).every((k) => FIELDS.has(k))) return false;
  for (const k of ['name', 'slug', 'roleLine', 'bio', 'photoAlt']) {
    if (own(b, k) && b[k] !== null && typeof b[k] !== 'string') return false;
  }
  if (own(b, 'social') && b.social !== null) {
    if (!isPlain(b.social)) return false;
    for (const k of Object.keys(b.social)) {
      if (!own(SOCIAL, k) || (b.social[k] !== null && typeof b.social[k] !== 'string')) return false;
    }
  }
  return true;
}

function linkError(value, hosts) {
  if (chars(value) > 200) return { bad: 'Link can have at most 200 characters.' };
  if (!value.startsWith('https://')) return { bad: 'Link must start with https://.' };
  let u;
  try {
    u = new URL(value);
  } catch {
    return { bad: 'Link looks incorrect.' };
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (u.username || u.password || u.port || !hosts.includes(host)) return { bad: `Link must be on ${hosts.join(' or ')}.` };
  if (chars(u.href) > 200) return { bad: 'Link can have at most 200 characters.' };
  return { href: u.href }; // the parsed address is what gets stored and published
}

// Checks and tidies a profile body. Returns { profile, fields } (fields empty when all is well).
// Name and role line are NFKC-normalised with whitespace runs collapsed; name, role line and bio may not hold control
// or format characters (zero-width, bidi), which would let two names look alike.
// Words that make a name or a slug look like the team's own voice. A name is compared with letters and digits only
// (spaces, dots and hyphens dropped, case ignored), so "Ad.min" and "A d m i n" count. The owner is never held to this.
const TEAM_WORDS = ['admin', 'mayobe', 'moderator', 'team', 'staff', 'support', 'official'];
const RESERVED_SLUGS = new Set(['admin', 'administrator', 'team', 'author', 'authors', 'root', 'mayobe', 'mayobebros', 'moderator', 'staff', 'support', 'official', 'owner', 'system', 'editor', 'ceo', 'help', 'contact', 'about']);
export const squash = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// Look-alike letters of other alphabets (and digits and signs used as letters), for the team-word comparison only.
// The text is NFKC-normalised first (fullwidth forms, ligatures), lower-cased, then each look-alike becomes its Latin letter.
const LOOKALIKE = {
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'у': 'y', 'і': 'i', 'ј': 'j', 'ѕ': 's', 'һ': 'h', 'ԁ': 'd', 'к': 'k', 'м': 'm', 'т': 't', 'н': 'h', 'в': 'b',
  'ɑ': 'a', 'ο': 'o', 'ν': 'v', 'ρ': 'p', 'τ': 't', 'ι': 'i', 'κ': 'k', 'α': 'a', 'ε': 'e', 'η': 'n', 'μ': 'u', 'χ': 'x', 'υ': 'u', 'β': 'b', 'γ': 'y', 'ω': 'w',
  '0': 'o', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i',
};
// 1 may stand for i or l, so two skeletons are made.
function skeletons(text) {
  const base = [...text.normalize('NFKC').toLowerCase()].map((c) => LOOKALIKE[c] ?? c).join('');
  return ['i', 'l'].map((x) => base.replace(/1/g, x).replace(/[^\p{L}\p{N}]/gu, ''));
}
export const holdsTeamWord = (text) => skeletons(text).some((k) => TEAM_WORDS.some((w) => k.includes(w)));
// Latin letters together with Cyrillic or Greek letters in one text: how look-alike names are made.
export const mixedScript = (text) => /\p{Script=Latin}/u.test(text) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(text);

function checkProfile(b, hasPhoto, role = 'publisher', ownName = '', ownSlug = '') {
  const raw = (k) => (typeof b[k] === 'string' ? b[k] : '');
  const p = { name: tidy(raw('name')), slug: raw('slug').trim(), roleLine: tidy(raw('roleLine')), bio: tidyBio(raw('bio')) };
  const fields = {};
  const range = (k, label, min, max) => {
    if (HIDDEN.test(raw(k).trim())) fields[k] = `${label} has hidden characters.`;
    else if (!p[k]) fields[k] = `${label} is required.`;
    else if (chars(p[k]) < min || chars(p[k]) > max) fields[k] = `${label} needs ${min} to ${max} characters.`;
  };
  range('name', 'Name', 2, 60);
  if (!fields.name && role !== 'owner' && squash(p.name) !== squash(ownName) && (mixedScript(p.name) || holdsTeamWord(p.name))) fields.name = 'That name is not available.';
  if (!p.slug) fields.slug = 'Slug is required.';
  else if (!SLUG_RE.test(p.slug)) fields.slug = 'Slug can use only a to z, 0 to 9 and hyphens.';
  else if (p.slug.length < 2 || p.slug.length > 60) fields.slug = 'Slug needs 2 to 60 characters.';
  else if (isWindowsReserved(p.slug)) fields.slug = 'That slug is not available.';
  else if (role !== 'owner' && p.slug !== ownSlug && (RESERVED_SLUGS.has(p.slug) || holdsTeamWord(p.slug))) fields.slug = 'That slug is not available.';
  range('roleLine', 'Role line', ROLE_LINE[0], ROLE_LINE[1]);
  if (HIDDEN_BIO.test(p.bio)) fields.bio = 'Bio has hidden characters.';
  else if (!p.bio) fields.bio = 'Bio is required.';
  else if (chars(p.bio) < BIO_CHARS[0]) fields.bio = `Bio needs at least ${BIO_CHARS[0]} characters.`;
  else if (chars(p.bio) > BIO_CHARS[1]) fields.bio = `Bio can have at most ${BIO_CHARS[1]} characters.`;
  const alt = raw('photoAlt').trim();
  if (HIDDEN.test(alt)) fields.photoAlt = 'Alt text has hidden characters.';
  else if (chars(alt) > 140) fields.photoAlt = 'Alt text can have at most 140 characters.';
  else if (hasPhoto && !alt) fields.photoAlt = 'Alt text is required.';
  if (alt) p.photoAlt = alt;
  const social = {};
  for (const [k, v] of Object.entries(isPlain(b.social) ? b.social : {})) {
    const value = typeof v === 'string' ? v.trim() : '';
    if (!value) continue; // an empty link is no link
    const { bad, href } = linkError(value, SOCIAL[k]);
    if (bad) fields[`social.${k}`] = bad;
    else social[k] = href;
  }
  if (Object.keys(social).length) p.social = social;
  return { profile: p, fields };
}

const hasEmail = (a) => typeof a.email === 'string' && a.email.trim() !== '';

// The site author this user is: the one already stored; else the author whose email equals the user's; else, only
// among authors WITHOUT an email field, the one whose name matches the user's stored name (set by the owner at invite).
// An author with an email links only by that email, so nobody can claim it by name. Never one another user holds.
async function linkedAuthor(env, user, authors) {
  if (user.author_slug) return authors.find((a) => a.slug === user.author_slug) || { slug: user.author_slug };
  const found = authors.find((a) => hasEmail(a) && normEmail(a.email) === user.email)
    || authors.find((a) => !hasEmail(a) && nameKey(a.name) && nameKey(a.name) === nameKey(user.name));
  if (!found || typeof found.slug !== 'string') return null;
  const other = await env.DB.prepare('SELECT 1 FROM users WHERE author_slug = ? AND id != ?').bind(found.slug, user.id).first();
  return other ? null : found;
}

// How the site uses a name: as its default author (site.config.json "author") and by how many post files (front matter
// "author:"). Renaming a site author while either is true would leave those articles without an author page, and the build
// stops ("author must match an author in site.config.json"), so a linked profile cannot change that name then.
export async function siteNameUse(env, c, name) {
  const key = nameKey(name);
  const isDefault = typeof c.config.author === 'string' && nameKey(c.config.author) === key;
  const posts = (await postAuthors(env, c)).filter((a) => nameKey(a) === key).length;
  return { isDefault, posts };
}

// What a UNIQUE index refusal means for the form (a save at the same moment as another).
function uniqueFields(message) {
  if (/name_key/.test(message)) return { name: 'That name is taken.' };
  if (/author_slug/.test(message)) return { slug: 'That author page is already linked.' };
  if (/users\.slug/.test(message)) return { slug: 'That slug is taken.' };
  return null;
}

// PUT /v1/me/profile {name, slug, roleLine, bio, photoAlt?, social?} -> me. 400 bad_request for unknown keys or wrong
// types, 422 {"error":"invalid","fields":{...}} for values, 503 catalog_unavailable when the site's authors cannot be
// read (nothing is saved). Name (compared as nameKey) and slug must be free among the other users and the site's
// authors, except the site author this user is linked to (stored on the first save). name_key and slug are UNIQUE in
// the database too, so two saves at the same moment cannot both win.
export async function profileRoute(request, _m, env) {
  const { user } = await requireSession(env, request, { allowSetup: true });
  const body = await readJson(request, JSON_LIMIT);
  if (!shapeOk(body)) return error(400, 'bad_request');
  const { profile, fields } = checkProfile(body, user.photo_key != null, user.role, user.name, user.slug ?? '');
  if (Object.keys(fields).length) return json({ error: 'invalid', fields }, 422);

  let authors = [];
  let siteAuthor;
  let cat;
  // The author list is the first website's. Someone who does not work there is checked against the other accounts only:
  // nothing of that website is read for them, and they are linked to no author page.
  if (maySite(user, DEFAULT_SITE)) {
    try {
      cat = await catalog(env);
      authors = cat.authors.filter(isPlain);
      siteAuthor = cat.config.author;
    } catch {
      return error(503, 'catalog_unavailable');
    }
  }
  const linked = cat ? await linkedAuthor(env, user, authors) : null;
  const others = authors.filter((a) => !linked || a.slug !== linked.slug);
  const takenNames = new Set(others.map((a) => nameKey(a.name)));
  if (typeof siteAuthor === 'string' && !(linked && nameKey(linked.name) === nameKey(siteAuthor))) takenNames.add(nameKey(siteAuthor));
  const takenSlugs = new Set(others.map((a) => a.slug));
  const { results } = await env.DB.prepare('SELECT name, name_key, slug FROM users WHERE id != ?').bind(user.id).all();
  for (const u of results) {
    takenNames.add(u.name_key || nameKey(u.name));
    if (u.slug) takenSlugs.add(u.slug);
  }
  const key = nameKey(profile.name);
  if (takenNames.has(key)) fields.name = 'That name is taken.';
  if (takenSlugs.has(profile.slug)) fields.slug = 'That slug is taken.';
  // a linked author's name is the one articles name: keep it while any article (or the site's default author) uses it
  if (!fields.name && linked && typeof linked.name === 'string' && nameKey(profile.name) !== nameKey(linked.name)) {
    let use;
    try {
      use = await siteNameUse(env, cat, linked.name);
    } catch {
      return error(503, 'catalog_unavailable');
    }
    if (use.isDefault || use.posts > 0) {
      const n = use.posts;
      fields.name = `The website uses the name “${linked.name}”${n ? ` on ${n} ${n === 1 ? 'article' : 'articles'}` : ' as its default author'}. Keep this name here.`;
    }
  }
  if (Object.keys(fields).length) return json({ error: 'invalid', fields }, 422);

  try {
    await env.DB.prepare('UPDATE users SET name = ?, name_key = ?, slug = ?, profile_json = ?, author_slug = COALESCE(author_slug, ?) WHERE id = ?')
      .bind(profile.name, key, profile.slug, JSON.stringify(profile), linked?.slug ?? null, user.id).run();
  } catch (e) {
    const taken = uniqueFields(String(e?.message));
    if (taken) return json({ error: 'invalid', fields: taken }, 422);
    throw e;
  }
  await audit(env, user.id, 'profile.saved', `user:${user.id}`, { slug: profile.slug });
  return json(meOf(await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first()));
}

// ---------- photo ----------

const invalidPhoto = (msg) => json({ error: 'invalid', fields: { photo: msg } }, 422);

// PUT /v1/me/photo (body image/webp, at most 120 KB) -> 204. Square, 256 to 1024 px, not animated (read from the
// header). Stored in R2 as photos/<userId>.webp.
export async function photoPutRoute(request, _m, env) {
  const { user } = await requireSession(env, request, { allowSetup: true });
  const type = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (type !== 'image/webp') return error(415, 'unsupported_type');
  const bytes = await readBytes(request, PHOTO_MAX);
  const info = webpStrict(bytes);
  if (info.error === 'bad') return invalidPhoto('Photo must be a WebP picture.');
  if (info.error) return invalidPhoto('Photo must be a still picture.');
  if (info.width !== info.height) return invalidPhoto('Photo must be square.');
  if (info.width < PHOTO_MIN_PX || info.width > PHOTO_MAX_PX) return invalidPhoto('Photo must be 256 to 1024 pixels wide.');
  const key = `photos/${user.id}.webp`;
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: 'image/webp' } });
  await env.DB.prepare('UPDATE users SET photo_key = ? WHERE id = ?').bind(key, user.id).run();
  await audit(env, user.id, 'photo.saved', `user:${user.id}`, { px: info.width, bytes: bytes.byteLength });
  return noContent();
}

// GET /v1/me/photo -> the WebP, or 404 not_found.
export async function photoGetRoute(request, _m, env) {
  const { user } = await requireSession(env, request, { allowSetup: true });
  const obj = user.photo_key ? await env.MEDIA.get(user.photo_key) : null;
  if (!obj) return error(404, 'not_found');
  return new Response(obj.body, {
    status: 200,
    headers: { 'content-type': 'image/webp', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

// ---------- site.config.json ----------

// The user's entry for site.config.json "authors": { name, slug, role, bio, photo?, photoAlt?, social? }. The photo is
// included only when one was uploaded AND it has alt text; it is published as assets/img/authors/<slug>.webp.
export function authorEntry(user) {
  const p = parseProfile(user.profile_json) || {};
  const entry = { name: p.name, slug: p.slug, role: p.roleLine, bio: p.bio };
  if (user.photo_key && p.photoAlt) {
    entry.photo = `assets/img/authors/${p.slug}.webp`;
    entry.photoAlt = p.photoAlt;
  }
  if (isPlain(p.social) && Object.keys(p.social).length) entry.social = { ...p.social };
  return entry;
}
