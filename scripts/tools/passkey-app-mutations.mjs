// Mutation check for the passkey screens' logic (Task PK, commit 2): breaks one rule at a time in the app's own source, runs the
// vitest files that guard it and demands that they turn red; the file is put back after each mutation (and from a saved copy if the
// script is interrupted). Covers main's sign-in pairing (src/main/api.ts), the readers and sentences (src/renderer/lib/passkeys.ts)
// and the wording scan of the screens (test/wording.test.ts). The Svelte screens' behaviour is checked by e2e/passkey.spec.ts, which
// takes minutes and is not mutated here.
// Usage: node scripts/tools/passkey-app-mutations.mjs
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const APP = join(ROOT, 'admin-app');
const API = 'src/main/api.ts';
const LIB = 'src/renderer/lib/passkeys.ts';
const ROUTES = 'src/main/routes.ts';
const TESTS = ['test/passkeyApp.test.ts', 'test/wording.test.ts', 'test/passkeyErrors.test.ts'];
const SAVE = join(homedir(), '.cache', 'mayobe-passkey-app-mutations');
mkdirSync(SAVE, { recursive: true });

// [name, file, anchor (must occur once), replacement]
const MUTATIONS = [
  ['a link of any address is taken', LIB, "if (!/^https?:\\/\\/[^\\s]+\\/passkey\\/[rl]#[A-Za-z0-9_.-]+$/.test(d.url)) return null;", ''],
  ['a number of any shape is taken', LIB, "!/^[0-9]{6}$/.test(d.number) || ", ''],
  ['the number is not grouped', LIB, "`${n.slice(0, 3)} ${n.slice(3)}`", 'n'],
  ['the clock has no leading zero', LIB, ".padStart(2, '0')", ''],
  ['the clock may go below zero', LIB, "Math.max(0, s) % 60", "s % 60"],
  ['control and direction characters stay in what a server sent', LIB, "v.replace(/[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069\\ufeff]/g, '')", 'v'],
  ['the length of what a server sent is not cut', LIB, ".slice(0, max) : ''", ": ''"],
  ['the list keeps unknown fields', LIB, "id: x.id, name: str(x.name, 60), createdAt: x.createdAt,", "...x, id: x.id, name: str(x.name, 60), createdAt: x.createdAt,"],
  ['needs-adding is not read', LIB, "needsAdding: x.needsAdding === true", "needsAdding: false"],
  ['the security-alert sentence is lost', LIB, "const own = serverErrorText(r);\n  if (own) return own;", ''],
  ['a wrong authenticator OTP gets the generic sentence', LIB, "if (r.error === 'totp_wrong') return PASSKEY_TEXT.proofWrong;", ''],
  ['a sentence begins with Please', LIB, "signInTitle: 'Sign in with a passkey',", "signInTitle: 'Please sign in with a passkey',"],
  ['a sentence says code', LIB, "back: 'Back to the password',", "back: 'Back to the password code',"],
  ['a sentence ends with an exclamation mark', LIB, "signedIn: 'Signed in.',", "signedIn: 'Signed in!',"],
  ['an otp_wait ends the sign-in', API, "!['email_otp_wrong', 'email_otp_expired', 'otp_wait', 'mail_unavailable', 'rate_limited'].includes(r.error) && r.status !== 0 && r.status !== 429", "r.error !== 'email_otp_wrong' && r.error !== 'email_otp_expired' && r.status !== 0"],
  ['the number is not checked in main', API, "number: z.string().regex(/^[0-9]{6}$/), expiresIn", "number: z.string(), expiresIn"],
  ['who asked is not passed on', API, "from: a.data.from ?? null", "from: null"],
  ['the device label is not passed on', API, "label: a.data.label ?? ''", "label: ''"],
  ['the poll secret reaches the screen', API, "data: { url: a.data.url, number: a.data.number,", "data: { poll: a.data.poll, url: a.data.url, number: a.data.number,"],
  ['a refused poll does not end the pairing', API, "if (r.status !== 0 && r.error !== 'network' && r.error !== 'timeout') pk = null; // a refusal ends the pairing", ''],
  ['cancel does not forget the pairing', API, "if (op === 'cancel') {\n        pk = null;", "if (op === 'cancel') {"],
  ['an expired pairing is kept', API, "if (st === 'expired' || st === 'failed') {\n          pk = null;", "if (st === 'expired' || st === 'failed') {"],
  // review round 3: the pairing of a passkey being added keeps its poll secret in main
  ['the add pairing secret reaches the screen', API, "return { ok: true, data: rest };", "return { ok: true, data: r.data };"],
  ['a finished add pairing is kept', API, "if (add === cur && st !== 'wait') add = null;", ''],
  ['a refused add pairing is kept', API, "&& add === cur) add = null; // a refusal ends the pairing", "&& add === cur) { /* kept */ }"],
  ['cancel keeps the add pairing', API, "        pk = null;\n        add = null;", "        pk = null;"],
  ['locking keeps the add pairing', API, "      endFlow(); // a sign-in waiting for an OTP is given up too\n      add = null;", "      endFlow(); // a sign-in waiting for an OTP is given up too"],
  ['the screen may name the pairing to poll', ROUTES, "'passkey.poll': r('GET', '/v1/me/passkeys/poll', P.none)", "'passkey.poll': r('GET', '/v1/me/passkeys/poll', z.strictObject({ id: z.string(), poll: z.string() }))"],
];

const original = new Map();
const restoreAll = () => { for (const [f, text] of original) writeFileSync(join(APP, f), text); };
for (const f of new Set(MUTATIONS.map((m) => m[1]))) {
  const text = readFileSync(join(APP, f), 'utf8');
  original.set(f, text);
  writeFileSync(join(SAVE, f.replaceAll('/', '__')), text); // a copy, in case this script is killed half way
}
process.on('SIGINT', () => { restoreAll(); process.exit(130); });
process.on('SIGTERM', () => { restoreAll(); process.exit(143); });

const run = () => {
  try {
    execFileSync('npx', ['vitest', 'run', ...TESTS], { cwd: APP, stdio: 'pipe', env: process.env, timeout: 120_000 });
    return true;
  } catch {
    return false;
  }
};

let red = 0;
let bad = 0;
if (!run()) { console.log('The unmutated tests are not green: fix them first.'); process.exit(1); }
for (const [name, file, anchor, replacement] of MUTATIONS) {
  const text = original.get(file);
  const at = text.indexOf(anchor);
  if (at < 0 || text.indexOf(anchor, at + 1) >= 0) { console.log(`MISSING  ${name}`); bad++; continue; }
  writeFileSync(join(APP, file), text.replace(anchor, () => replacement));
  const green = run();
  restoreAll();
  if (green) { console.log(`SURVIVED ${name}`); bad++; } else { console.log(`killed   ${name}`); red++; }
}
console.log(`${red} of ${MUTATIONS.length} mutations turned the test red`);
if (!existsSync(join(SAVE, LIB.replaceAll('/', '__')))) console.log('no saved copy');
process.exit(bad ? 1 : 0);
