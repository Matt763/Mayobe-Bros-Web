#!/usr/bin/env node
// The owner's first invite. Prints the invite code and the two SQL statements (the owner user with a fresh salt,
// then the invite) with the exact wrangler commands to run them. It never runs wrangler itself.
//   node cms-worker/scripts/owner-invite.mjs --email you@example.com --name "Your Name"
// Later people are invited from the app; this script only makes the owner.
import { randomBytes, createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // same as cms-worker/src/auth.js
const CODE_LEN = 10;
const INVITE_MS = 7 * 24 * 3600 * 1000;
// Simple shape check. Characters that mean something inside a double-quoted shell string are refused,
// so the printed command can be pasted as it is.
const EMAIL_RE = /^[^\s@"`$\\!]+@[^\s@"`$\\!]+\.[^\s@"`$\\!]+$/;
const NAME_BAD = /[\u0000-\u001f\u007f-\u009f"`$\\!]/;

const sqlText = (s) => `'${s.replace(/'/g, "''")}'`;

function inviteCode(rand) {
  let out = '';
  while (out.length < CODE_LEN) {
    for (const b of rand(16)) if (b < 248 && out.length < CODE_LEN) out += CODE_ALPHABET[b % 31]; // 248 = 8 * 31: no bias
  }
  return out;
}

// Returns { code, salt, sql: [user, invite], commands }. Throws on an invalid email or name.
export function ownerInviteSql({ email, name, now = Date.now(), rand = randomBytes }) {
  if (typeof email !== 'string' || typeof name !== 'string') throw new Error('Email and name are required.');
  const e = email.trim().toLowerCase();
  const n = name.trim();
  if (e.length > 254 || !EMAIL_RE.test(e)) throw new Error('Email looks incorrect.');
  if (n.length < 2 || n.length > 60 || NAME_BAD.test(n)) throw new Error('Name must be 2 to 60 characters.');
  const salt = Buffer.from(rand(16)).toString('base64url');
  const code = inviteCode(rand);
  const hash = createHash('sha256').update(code).digest('hex');
  const sql = [
    `INSERT INTO users (email, name, role, salt, created_at) VALUES (${sqlText(e)}, ${sqlText(n)}, 'owner', ${sqlText(salt)}, ${Math.trunc(now)});`,
    // Does nothing once the owner has a password: this script makes the first owner only, it never resets one.
    `INSERT INTO invites (user_id, code_hash, expires_at) SELECT id, ${sqlText(hash)}, ${Math.trunc(now) + INVITE_MS} FROM users WHERE email = ${sqlText(e)} AND role = 'owner' AND pw_hash IS NULL;`,
  ];
  const commands = sql.map((s) => `npx wrangler d1 execute mayobe-cms --remote --command "${s}"`);
  return { code, salt, sql, commands };
}

const USAGE = `Usage: node cms-worker/scripts/owner-invite.mjs --email <email> --name "<name>"
Creates the first owner only: prints an invite code and the SQL to run with wrangler.
It never runs wrangler, and it cannot reset the password of an owner who already has one.
Invite other people from the admin app.`;

function main() {
  let values;
  try {
    ({ values } = parseArgs({ options: { email: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' }, help: { type: 'boolean', short: 'h' } } }));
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
  let out;
  try {
    out = ownerInviteSql({ email: values.email, name: values.name });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  console.log(`Invite code (shown once, valid 7 days): ${out.code}\n`);
  console.log('SQL:');
  for (const s of out.sql) console.log(`  ${s}`);
  console.log('\nRun these two commands in cms-worker/, in this order:');
  for (const c of out.commands) console.log(c);
  console.log('\nThen accept the invite in the admin app with your email and this code.');
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self)) main();
