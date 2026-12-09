#!/usr/bin/env node
// The owner's first invite, and the owner's break-glass (lost access). Prints the invitation key and the SQL with the
// exact wrangler commands to run them. It never runs wrangler itself.
//   node cms-worker/scripts/owner-invite.mjs --email you@example.com --name "Your Name"   first owner
//   node cms-worker/scripts/owner-invite.mjs --email you@example.com --reset              owner lost access
//   node cms-worker/scripts/owner-invite.mjs --email you@example.com --unlock             clear the owner's lock only
// The invitation key is stored keyed with the Worker's PEPPER secret (HMAC-SHA-256(PEPPER, "inv:" + key)), so the
// first and --reset need it in the environment variable CMS_PEPPER (the same value as `wrangler secret put PEPPER`).
// Later people are invited from the app; this script only makes or resets the owner.
import { randomBytes, createHmac } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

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
// forgets the devices, and makes a new 7-day invitation. Keeps the profile, name and drafts. Every statement applies
// only to the active owner with that email. Returns { code, salt, sql, commands }.
export function ownerResetSql({ email, pepper, now = Date.now(), rand = randomBytes }) {
  const e = checkEmail(email);
  const salt = Buffer.from(rand(16)).toString('base64url');
  const code = inviteCode(rand);
  const hash = inviteHash(pepper, code);
  const t = Math.trunc(now);
  const owner = `(SELECT id FROM users WHERE email = ${sqlText(e)} AND role = 'owner' AND active = 1)`;
  const sql = [
    `UPDATE users SET pw_hash = NULL, salt = ${sqlText(salt)}, totp_enc = NULL, totp_on = 0, totp_pending = NULL, totp_pending_at = NULL, totp_last_step = 0 WHERE id = ${owner};`,
    `DELETE FROM recovery_codes WHERE user_id = ${owner};`,
    `DELETE FROM sessions WHERE user_id = ${owner};`,
    `UPDATE devices SET removed_at = ${t} WHERE user_id = ${owner} AND removed_at IS NULL;`,
    ...ownerUnlockSql({ email: e }).sql,
    `INSERT INTO invites (user_id, code_hash, expires_at) SELECT id, ${sqlText(hash)}, ${t + INVITE_MS} FROM users WHERE id = ${owner} ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at;`,
  ];
  return { code, salt, sql, commands: sql.map(command) };
}

const USAGE = `Usage:
  node cms-worker/scripts/owner-invite.mjs --email <email> --name "<name>"   the first owner
  node cms-worker/scripts/owner-invite.mjs --email <email> --reset           the owner lost access: new invitation
  node cms-worker/scripts/owner-invite.mjs --email <email> --unlock          clear the owner's sign-in locks only
The first owner and --reset need CMS_PEPPER in the environment (the Worker's PEPPER secret).
It prints SQL and wrangler commands; it never runs wrangler. Invite other people from the admin app.`;

function main() {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        email: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' },
        reset: { type: 'boolean' }, unlock: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch {
    console.error(USAGE);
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
  if (values.reset && values.unlock) {
    console.error('Use --reset or --unlock, not both (--reset also clears the lock).');
    process.exit(1);
  }
  let out;
  try {
    if (values.unlock) out = ownerUnlockSql({ email: values.email });
    else if (values.reset) out = ownerResetSql({ email: values.email, pepper: process.env.CMS_PEPPER });
    else out = ownerInviteSql({ email: values.email, name: values.name, pepper: process.env.CMS_PEPPER });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  if (out.code) console.log(`Invitation key (shown once, valid 7 days): ${out.code}\n`);
  console.log('SQL:');
  for (const s of out.sql) console.log(`  ${s}`);
  console.log(`\nRun ${out.commands.length === 1 ? 'this command' : 'these commands'} in cms-worker/, in this order:`);
  for (const c of out.commands) console.log(c);
  if (out.code) console.log('\nThen accept the invitation in the admin app with your email and this invitation key.');
  else console.log('\nThen sign in again in the admin app.');
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self)) main();
