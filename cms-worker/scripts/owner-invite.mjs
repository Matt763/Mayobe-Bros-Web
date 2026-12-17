#!/usr/bin/env node
// The owner's first invite, and the owner's break-glass (lost access). Prints the invitation key and the SQL with the
// exact wrangler commands to run them. It never runs wrangler itself.
//   node cms-worker/scripts/owner-invite.mjs --email you@example.com --name "Your Name"   first owner
//   node cms-worker/scripts/owner-invite.mjs --email you@example.com --reset              owner lost access
//   node cms-worker/scripts/owner-invite.mjs --email you@example.com --unlock             clear the owner's lock only
// The invitation key is stored keyed with the Worker's PEPPER secret (HMAC-SHA-256(PEPPER, "inv:" + key)), so the
// first and --reset need it in the environment variable CMS_PEPPER (the same value as `wrangler secret put PEPPER`).
// Later people are invited from the app; this script only makes or resets the owner.
//
// THE OWNER'S FIRST RUN (owner's decision 2026-12-14): no invitation key. The owner chooses an initial password, puts it
// and the PEPPER in the environment ONLY (never as an argument: the shell would keep it in its history and the process
// list), and runs
//   bash                                   (read -rs is bash; the login shell may be sh)
//   IFS= read -rs CMS_PEPPER; IFS= read -rs CMS_FIRST_PASSWORD        (no export: they stay out of later commands)
//   CMS_PEPPER="$CMS_PEPPER" CMS_FIRST_PASSWORD="$CMS_FIRST_PASSWORD" node cms-worker/scripts/owner-invite.mjs --first-run --email you@example.com --name "Your Name" --username your.name
//   unset CMS_PEPPER CMS_FIRST_PASSWORD     (at once, BEFORE the printed wrangler commands, which need neither)
// The script derives the KEY the admin app derives from that password (Argon2id over the owner's salt) and stores only
// HMAC-SHA-256(PEPPER, "boot:" + key) with 24 hours (users.bootstrap_hash). The password is never printed or stored.
// In the app the owner signs in with the username and that password; the Worker emails a temporary password to the
// owner's email; with it the owner creates the real password. --renew-first-run gives a lapsed first run (or a lost
// initial password) a new 24 hours, same rules.
import nodeCrypto, { randomBytes, createHmac } from 'node:crypto'; // default import: argon2Sync is missing on Node before 24.7
import { realpathSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkUsername } from '../src/username.js';

const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // same as cms-worker/src/auth.js
const CODE_LEN = 16; // same as INVITE_LEN in cms-worker/src/auth.js
const INVITE_MS = 7 * 24 * 3600 * 1000;
const MIN_PEPPER = 16; // same as crypto.js: a missing secret must never become a key
// Simple shape check. Characters that mean something inside a double-quoted shell string are refused,
// so the printed command can be pasted as it is.
const EMAIL_RE = /^[^\s@"`$\\!]+@[^\s@"`$\\!]+\.[^\s@"`$\\!]+$/;
const NAME_BAD = /[\u0000-\u001f\u007f-\u009f"`$\\!]/;

const sqlText = (s) => `'${s.replace(/'/g, "''")}'`;
const command = (s) => `npx wrangler d1 execute mayobe-cms --remote --command "${s}"`;

function inviteCode(rand) {
  let out = '';
  while (out.length < CODE_LEN) {
    for (const b of rand(16)) if (b < 248 && out.length < CODE_LEN) out += CODE_ALPHABET[b % 31]; // 248 = 8 * 31: no bias
  }
  return out;
}

function checkEmail(email) {
  if (typeof email !== 'string') throw new Error('Email is required.');
  const e = email.trim().toLowerCase();
  if (e.length > 254 || !EMAIL_RE.test(e)) throw new Error('Email looks incorrect.');
  return e;
}

// HMAC-SHA-256(PEPPER, "inv:" + key) as hex: what cms-worker/src/crypto.js inviteHash stores.
function inviteHash(pepper, code) {
  if (typeof pepper !== 'string' || pepper.length < MIN_PEPPER) throw new Error('CMS_PEPPER is missing or too short.');
  return createHmac('sha256', pepper).update(`inv:${code}`).digest('hex');
}

// Returns { code, salt, sql: [user, invite], commands }. Throws on an invalid email, name or pepper.
export function ownerInviteSql({ email, name, pepper, now = Date.now(), rand = randomBytes }) {
  const e = checkEmail(email);
  if (typeof name !== 'string') throw new Error('Email and name are required.');
  const n = name.trim();
  if (n.length < 2 || n.length > 60 || NAME_BAD.test(n)) throw new Error('Name must be 2 to 60 characters.');
  const salt = Buffer.from(rand(16)).toString('base64url');
  const code = inviteCode(rand);
  const hash = inviteHash(pepper, code);
  const sql = [
    `INSERT INTO users (email, name, role, salt, created_at) VALUES (${sqlText(e)}, ${sqlText(n)}, 'owner', ${sqlText(salt)}, ${Math.trunc(now)});`,
    // Does nothing once the owner has a password: the first owner only (a lost password is --reset).
    `INSERT INTO invites (user_id, code_hash, expires_at) SELECT id, ${sqlText(hash)}, ${Math.trunc(now) + INVITE_MS} FROM users WHERE email = ${sqlText(e)} AND role = 'owner' AND pw_hash IS NULL;`,
  ];
  return { code, salt, sql, commands: sql.map(command) };
}

// The SQL that clears the owner's ACCOUNT lockout (count, lock and doubling) and the lock after 100 wrong OTPs in a
// row (users.otp_fails, otp_locked_at). Returns { sql, commands }.
export function ownerUnlockSql({ email }) {
  const e = checkEmail(email);
  const sql = [
    `DELETE FROM login_fails WHERE key = ${sqlText(`acct:${e}`)};`,
    `UPDATE users SET otp_fails = 0, otp_locked_at = NULL WHERE email = ${sqlText(e)} AND role = 'owner';`,
  ];
  return { sql, commands: sql.map(command) };
}

// The owner's break-glass: like the team reset (POST /v1/team/:id/reset) but for the owner, who has nobody above them.
// Clears the password (new salt), the authenticator and its backup OTPs and the account lockout, ends every session,
// forgets the devices, ends every passkey and open pairing, and makes a new 7-day invitation. Keeps the profile, name and drafts. Every statement applies
// only to the active owner with that email. Returns { code, salt, sql, commands }.
export function ownerResetSql({ email, pepper, now = Date.now(), rand = randomBytes }) {
  const e = checkEmail(email);
  const salt = Buffer.from(rand(16)).toString('base64url');
  const code = inviteCode(rand);
  const hash = inviteHash(pepper, code);
  const t = Math.trunc(now);
  const owner = `(SELECT id FROM users WHERE email = ${sqlText(e)} AND role = 'owner' AND active = 1)`;
  const sql = [
    `UPDATE users SET pw_hash = NULL, salt = ${sqlText(salt)}, totp_enc = NULL, totp_on = 0, totp_pending = NULL, totp_pending_at = NULL, totp_last_step = 0, bootstrap_hash = NULL, bootstrap_expires_at = NULL WHERE id = ${owner};`,
    `DELETE FROM recovery_codes WHERE user_id = ${owner};`,
    `DELETE FROM sessions WHERE user_id = ${owner};`,
    // Passkeys do not outlive a compromise recovery (the same two statements as endPasskeys() in src/passkey-guard.js; a test keeps them equal).
    `UPDATE passkey_pairings SET state = 'dead' WHERE state IN ('wait', 'ready') AND (user_id = ${owner} OR approved_credential IN (SELECT id FROM passkeys WHERE user_id = ${owner}));`,
    `UPDATE passkeys SET revoked_at = ${t} WHERE user_id = ${owner} AND revoked_at IS NULL;`,
    `UPDATE devices SET removed_at = ${t} WHERE user_id = ${owner} AND removed_at IS NULL;`,
    ...ownerUnlockSql({ email: e }).sql,
    `INSERT INTO invites (user_id, code_hash, expires_at, kind, tries, created_at) SELECT id, ${sqlText(hash)}, ${t + INVITE_MS}, 'invite', 0, ${t} FROM users WHERE id = ${owner} ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, kind = 'invite', tries = 0, locked_until = NULL, created_at = excluded.created_at;`,
  ];
  return { code, salt, sql, commands: sql.map(command) };
}

// ---------- the owner's first run ----------

export const FIRST_RUN_MS = 24 * 3600 * 1000;
export const FIRST_PASSWORD_MIN = 8; // the initial password only has to be hard to guess for 24 hours; the real one follows the policy
export const FIRST_PASSWORD_MAX = 1024; // the app's own guard (kdf.ts MAX_PASSWORD)
// The server's key-derivation parameters: cms-worker/src/auth.js KDF and admin-app/src/main/kdf.ts SERVER_KDF (a test pins all three).
export const FIRST_RUN_KDF = Object.freeze({ alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 });

const bootHash = (pepper, key) => createHmac('sha256', pepper).update(`boot:${key}`).digest('hex');

// What the app does with a salt (kdf.ts saltBytes): canonical base64url, 16 to 64 bytes.
function saltBytes(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]{22,86}$/.test(s) || s.length % 4 === 1) throw new Error('The salt is not valid.');
  const bytes = Buffer.from(s, 'base64url');
  if (bytes.length < 16 || bytes.length > 64 || bytes.toString('base64url') !== s) throw new Error('The salt is not valid.');
  return bytes;
}

// hash-wasm is the app's own engine (admin-app/node_modules, installed by `npm ci` in admin-app/): not a dependency of this script.
const appRequire = createRequire(new URL('../../admin-app/package.json', import.meta.url));
export const hasWasmEngine = () => existsSync(fileURLToPath(new URL('../../admin-app/node_modules/hash-wasm/package.json', import.meta.url)));
export const hasNodeEngine = () => typeof nodeCrypto.argon2Sync === 'function';

// key = base64url(Argon2id(NFC(password), salt bytes)), 43 characters: EXACTLY what the admin app derives
// (admin-app/src/main/kdf.ts deriveKey) for the same password and salt. Two engines give the same bytes (a test compares
// both with the app's, byte for byte): Node's own crypto.argon2Sync (Node 24.7 or newer, nothing to install; used first,
// so the owner needs no `npm ci` for this) and hash-wasm from admin-app/node_modules (the app's engine; used on an older
// Node). `engine` is 'auto' (default), 'node' or 'wasm'. Never logs or returns the password.
export async function deriveFirstKey(password, saltB64url, { engine = 'auto' } = {}) {
  if (typeof password !== 'string' || password.length === 0 || password.length > FIRST_PASSWORD_MAX) throw new Error('The initial password is not valid.');
  const salt = saltBytes(saltB64url);
  const msg = password.normalize('NFC');
  const k = FIRST_RUN_KDF;
  const use = engine === 'auto' ? (hasNodeEngine() ? 'node' : 'wasm') : engine;
  if (use === 'node') {
    if (!hasNodeEngine()) throw new Error('This Node has no crypto.argon2Sync (needs Node 24.7 or newer). Update Node, or run `npm ci` in admin-app/ and try again.');
    const out = nodeCrypto.argon2Sync('argon2id', { message: Buffer.from(msg, 'utf8'), nonce: salt, parallelism: k.p, tagLength: k.len, memory: k.m, passes: k.t });
    return Buffer.from(out).toString('base64url');
  }
  if (!hasWasmEngine()) throw new Error('No Argon2 engine: use Node 24.7 or newer, or run `npm ci` in admin-app/ and try again.');
  const { argon2id } = appRequire('hash-wasm');
  const out = await argon2id({ password: msg, salt, parallelism: k.p, iterations: k.t, memorySize: k.m, hashLength: k.len, outputType: 'binary' });
  return Buffer.from(out).toString('base64url');
}

function checkFirstSecrets(pepper, password) {
  if (typeof pepper !== 'string' || pepper.length < MIN_PEPPER) throw new Error('CMS_PEPPER is missing or too short.');
  if (typeof password !== 'string' || password.length < FIRST_PASSWORD_MIN) throw new Error(`CMS_FIRST_PASSWORD is missing or shorter than ${FIRST_PASSWORD_MIN} characters.`);
  if (password.length > FIRST_PASSWORD_MAX) throw new Error('CMS_FIRST_PASSWORD is too long.');
}

function checkUsernameArg(raw) {
  const c = checkUsername(raw);
  if (c.ok) return c.username;
  throw new Error(c.reason === 'reserved' ? 'Username is not available (a reserved word).' : 'Username needs 3 to 30 letters, digits, dots, underscores or hyphens.');
}

// The first owner with a first run instead of an invitation key. Prints (returns) 2 statements: the owner's row (name,
// username, a new salt, bootstrap_hash = HMAC(PEPPER, "boot:" + key), 24 hours; the email is UNIQUE, so a second run of the
// same statement fails) and one audit row. `derive(password, salt)` makes the key (default deriveFirstKey); a test may pass
// a stand-in. Returns { salt, sql, commands }; never the password, the key or the hash in the audit row.
export async function ownerFirstRunSql({ email, name, username, pepper, password, now = Date.now(), rand = randomBytes, derive = deriveFirstKey }) {
  const e = checkEmail(email);
  if (typeof name !== 'string') throw new Error('Email, name and username are required.');
  const n = name.trim();
  if (n.length < 2 || n.length > 60 || NAME_BAD.test(n)) throw new Error('Name must be 2 to 60 characters.');
  const u = checkUsernameArg(username);
  checkFirstSecrets(pepper, password);
  const salt = Buffer.from(rand(16)).toString('base64url');
  const key = await derive(password, salt);
  const t = Math.trunc(now);
  const sql = [
    `INSERT INTO users (email, name, username, role, salt, created_at, bootstrap_hash, bootstrap_expires_at) VALUES (${sqlText(e)}, ${sqlText(n)}, ${sqlText(u)}, 'owner', ${sqlText(salt)}, ${t}, ${sqlText(bootHash(pepper, key))}, ${t + FIRST_RUN_MS});`,
    `INSERT INTO audit (at, actor_id, action, target, detail_json) SELECT ${t}, NULL, 'owner.first_run_prepared', 'user:' || id, '{}' FROM users WHERE email = ${sqlText(e)};`,
  ];
  return { salt, sql, commands: sql.map(command), email: e, check: ownerCheckSql(e), checkCommand: command(ownerCheckSql(e)) };
}

// The row the owner reads after the commands: which email the temporary password will go to, the username and when the first run
// ends. No row = nothing matched (a typo in the email).
export const ownerCheckSql = (email) => `SELECT email, username, bootstrap_expires_at FROM users WHERE role = 'owner' AND pw_hash IS NULL AND email = ${sqlText(email)};`;

// A plain warning for an initial password that others could know or guess (owner's decision 2026-12-14: the script goes on).
// Never includes the password. null when it is long enough and not all digits.
export function weakPasswordWarning(password) {
  if (typeof password !== 'string') return null;
  if (!/^[0-9]+$/.test(password) && password.length >= 12) return null;
  return 'Warning: the initial password is '
    + (/^[0-9]+$/.test(password) ? 'all digits' : 'short')
    + (password.length < 12 && /^[0-9]+$/.test(password) ? ' and shorter than 12 characters' : '')
    + '. Anyone who knows the username and this value can make the server email you a temporary password; they cannot read it. Valid 24 hours. A longer password with letters is safer; go on only if you accept this.';
}

// A new 24 hours for the owner who still has NO password (the first run lapsed, or the initial password was changed):
// a new salt, a new first-run hash, the owner's lockout and any temporary password cleared. Does nothing for an owner who
// already has a password (every statement applies only while pw_hash IS NULL; that case is --reset). Also clears the burned
// first-run emails (temp_mail_log) and, with `newEmail`, corrects an email that was typed wrongly at --first-run (only while the
// owner has no password; the UNIQUE email index refuses an address someone else holds). 4 statements; the owner then reads
// `check` (no row = the email did not match: nothing was changed).
export async function ownerRenewFirstRunSql({ email, newEmail, pepper, password, now = Date.now(), rand = randomBytes, derive = deriveFirstKey }) {
  const e = checkEmail(email);
  const ne = newEmail === undefined ? e : checkEmail(newEmail);
  checkFirstSecrets(pepper, password);
  const salt = Buffer.from(rand(16)).toString('base64url');
  const key = await derive(password, salt);
  const t = Math.trunc(now);
  const pending = `SELECT id FROM users WHERE email = ${sqlText(e)} AND role = 'owner' AND active = 1 AND pw_hash IS NULL`;
  const sql = [
    `DELETE FROM invites WHERE kind = 'temp' AND user_id IN (${pending});`,
    `DELETE FROM temp_mail_log WHERE user_id IN (${pending});`,
    `DELETE FROM login_fails WHERE key IN (${sqlText(`acct:${e}`)}, ${sqlText(`acct:${ne}`)}) AND EXISTS (${pending});`,
    `UPDATE users SET email = ${sqlText(ne)}, salt = ${sqlText(salt)}, bootstrap_hash = ${sqlText(bootHash(pepper, key))}, bootstrap_expires_at = ${t + FIRST_RUN_MS}, otp_fails = 0, otp_locked_at = NULL WHERE id IN (${pending});`,
  ];
  return { salt, sql, commands: sql.map(command), email: ne, check: ownerCheckSql(ne), checkCommand: command(ownerCheckSql(ne)) };
}

// True when a command-line argument carries a secret: the NAME of an option that would hold one, or the VALUE of
// CMS_FIRST_PASSWORD or CMS_PEPPER anywhere in an argument (even inside another option's value). Never returns the argument.
export function refuseSecretArgs(argv, secrets = []) {
  const named = /^-{0,2}(?:cms[-_])?(?:first[-_])?(?:pass(?:word|phrase|wd)?|secret|pepper|key|token)(?:$|=)/i;
  return argv.some((a) => typeof a === 'string' && (named.test(a) || /^CMS_[A-Z_]+=/.test(a) || secrets.some((s) => typeof s === 'string' && s.length >= 8 && a.includes(s))));
}

const USAGE = `Usage:
  node cms-worker/scripts/owner-invite.mjs --first-run --email <email> --name "<name>" --username <username>
                                                              the first owner, with a first run (no invitation key)
  node cms-worker/scripts/owner-invite.mjs --renew-first-run --email <email> [--new-email <email>]
                                                              the owner's first run lapsed or its emails were used up: a new 24 hours
                                                              (--new-email corrects an email typed wrongly, while there is no password)
  node cms-worker/scripts/owner-invite.mjs --email <email> --name "<name>"   the first owner, with an invitation key (older way)
  node cms-worker/scripts/owner-invite.mjs --email <email> --reset           the owner lost access: new invitation
  node cms-worker/scripts/owner-invite.mjs --email <email> --unlock          clear the owner's sign-in locks only
Secrets are read from environment variables ONLY, never from arguments (an argument stays in the shell history and the
process list): CMS_PEPPER (the Worker's PEPPER secret) for everything but --unlock, and CMS_FIRST_PASSWORD (the owner's
initial password, 8 or more characters) for --first-run and --renew-first-run. In bash, set them without echo and WITHOUT export,
so they are in the environment of this one command only:
  IFS= read -rs CMS_PEPPER; IFS= read -rs CMS_FIRST_PASSWORD
  CMS_PEPPER="$CMS_PEPPER" CMS_FIRST_PASSWORD="$CMS_FIRST_PASSWORD" node cms-worker/scripts/owner-invite.mjs ...
  unset CMS_PEPPER CMS_FIRST_PASSWORD
It prints SQL and wrangler commands; it never runs wrangler or prints a secret.
Invite other people from the admin app.`;

const SECRET_ARGS = 'A password or key is never given as an argument. Set CMS_PEPPER and CMS_FIRST_PASSWORD as environment variables (IFS= read -rs CMS_FIRST_PASSWORD, then CMS_FIRST_PASSWORD="$CMS_FIRST_PASSWORD" node ...) and run the script again with no secret on the command line.';

async function main() {
  const argv = process.argv.slice(2);
  // Before anything else, and without echoing the argument: a secret on the command line is refused.
  if (refuseSecretArgs(argv, [process.env.CMS_FIRST_PASSWORD, process.env.CMS_PEPPER])) {
    console.error(SECRET_ARGS);
    process.exit(1);
  }
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        email: { type: 'string' }, 'new-email': { type: 'string' }, name: { type: 'string' }, username: { type: 'string' }, role: { type: 'string' },
        'first-run': { type: 'boolean' }, 'renew-first-run': { type: 'boolean' },
        reset: { type: 'boolean' }, unlock: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch {
    // Not the error's own text: it can quote the argument.
    console.error(`${SECRET_ARGS}\n\n${USAGE}`);
    process.exit(1);
  }
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (values.role !== undefined && values.role !== 'owner') {
    console.error('This script only invites the owner. Invite other people from the app.');
    process.exit(1);
  }
  const modes = ['first-run', 'renew-first-run', 'reset', 'unlock'].filter((m) => values[m]);
  if (modes.length > 1) {
    console.error(`Use only one of --${modes.join(', --')}.`);
    process.exit(1);
  }
  if (values.username !== undefined && !values['first-run']) {
    console.error('--username is for --first-run only. Give people their username when you invite them in the app.');
    process.exit(1);
  }
  if (values['new-email'] !== undefined && !values['renew-first-run']) {
    console.error('--new-email is for --renew-first-run only.');
    process.exit(1);
  }
  let out;
  try {
    if (values.unlock) out = ownerUnlockSql({ email: values.email });
    else if (values.reset) out = ownerResetSql({ email: values.email, pepper: process.env.CMS_PEPPER });
    else if (values['first-run']) {
      out = await ownerFirstRunSql({ email: values.email, name: values.name, username: values.username, pepper: process.env.CMS_PEPPER, password: process.env.CMS_FIRST_PASSWORD });
    } else if (values['renew-first-run']) {
      out = await ownerRenewFirstRunSql({ email: values.email, newEmail: values['new-email'], pepper: process.env.CMS_PEPPER, password: process.env.CMS_FIRST_PASSWORD });
    } else out = ownerInviteSql({ email: values.email, name: values.name, pepper: process.env.CMS_PEPPER });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  if (values['first-run'] || values['renew-first-run']) {
    const warn = weakPasswordWarning(process.env.CMS_FIRST_PASSWORD);
    if (warn) console.error(`${warn}\n`);
    console.log(`The temporary password will be emailed to: ${out.email}`);
    console.log('Check this is YOUR address before you run the commands: a wrong address sends it to a stranger.\n');
  }
  if (out.code) console.log(`Invitation key (shown once, valid 7 days): ${out.code}\n`);
  console.log('SQL:');
  for (const s of out.sql) console.log(`  ${s}`);
  console.log(`\nRun ${out.commands.length === 1 ? 'this command' : 'these commands'} in cms-worker/, in this order:`);
  for (const c of out.commands) console.log(c);
  if (out.code) console.log('\nThen accept the invitation in the admin app with this invitation key and your username (your email only if you have no username).');
  else if (values['first-run'] || values['renew-first-run']) {
    console.log('\nThen read the row back:');
    console.log(out.checkCommand);
    console.log(`It must show your email and username and an end time about 24 hours away. If it shows no row, the email did not match and nothing was changed${values['renew-first-run'] ? '' : '; if the row shows a wrong email, correct it with --renew-first-run --email <that wrong email> --new-email <yours> before you sign in'}.`);
    console.log('\nIf you have not yet: unset CMS_PEPPER CMS_FIRST_PASSWORD');
    console.log('Open the admin app, sign in with your username and your initial password within 24 hours, and create your password with the temporary password emailed to you.');
  } else console.log('\nThen sign in again in the admin app.');
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self)) main();
