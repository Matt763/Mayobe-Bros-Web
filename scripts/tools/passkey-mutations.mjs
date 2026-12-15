// Mutation check for the passkey code (Task PK). Copies cms-worker/ and scripts/lib/ with the passkey test into a scratch folder,
// then, one at a time, breaks one rule in the copy and runs the test: EVERY mutation must turn it red. The real files are never touched.
// Usage: node scripts/tools/passkey-mutations.mjs [--list]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const V = 'cms-worker/src/passkey.js';
const R = 'cms-worker/src/passkey-routes.js';
const P = 'cms-worker/src/passkey-page.js';
const M = 'cms-worker/migrations/0021_passkeys.sql';
const G = 'cms-worker/src/passkey-guard.js';
const T = 'cms-worker/src/team.js';
const A = 'cms-worker/src/account.js';
const L = 'cms-worker/src/login.js';
const S = 'cms-worker/src/session.js';
const O = 'cms-worker/scripts/owner-invite.mjs';

// [name, file, find, replace]; `find` must occur in the file (the first occurrence is replaced).
const MUTATIONS = [
  ['user verification flag ignored', V, "if (!(flags & FLAG.UV)) refuse('user_verification');", ''],
  ['user presence flag ignored', V, "if (!(flags & FLAG.UP)) refuse('user_presence');", ''],
  ['origin unchecked', V, "if (typeof data.origin !== 'string' || !safeEqual(data.origin, origin)) refuse('origin');", ''],
  ['rpIdHash unchecked', V, "if (!sameBytes(b.slice(0, 32), await sha256(enc.encode(rpId)))) refuse('rp_id');", ''],
  ['challenge unchecked', V, "if (typeof data.challenge !== 'string' || !safeEqual(data.challenge, challenge)) refuse('challenge');", ''],
  ['client data type unchecked', V, "if (data.type !== type) refuse('type');", ''],
  ['signature check skipped', V, "if (!ok) refuse('signature');", ''],
  ['alg confusion accepted', V, "if (map.get(3) !== -7) refuse('cose_alg');", ''],
  ['attestation fmt not restricted', V, "att.get('fmt') !== 'none'", 'false'],
  ['non-empty attestation statement accepted', V, 'stmt.size !== 0', 'false'],
  ['crossOrigin ignored', V, "if (data.crossOrigin !== undefined && data.crossOrigin !== false) refuse('cross_origin');", ''],
  ['topOrigin ignored', V, "if (data.topOrigin !== undefined) refuse('cross_origin');", ''],
  ['counter regress accepted', V, "((stored !== 0 || next !== 0) && next <= stored ? 'suspect' : 'ok')", "'ok'"],
  ['zero counters refused', V, '(stored !== 0 || next !== 0) &&', ''],
  ['attested credential data not required', V, "if (!(flags & FLAG.AT)) refuse('no_credential');", ''],
  ['backed up without eligible accepted', V, "if ((flags & FLAG.BS) && !(flags & FLAG.BE)) refuse('flags');", ''],
  ['repeated CBOR map key accepted', V, "if (out.has(k)) refuse('cbor');", ''],
  ['trailing CBOR bytes accepted', V, "if (end !== bytes.length) refuse('cbor');", ''],
  ['http origin accepted', V, "url.protocol !== 'https:' ||", 'false ||'],
  ['origin host not tied to the RP ID', V, 'if (!(host === rpId || host.endsWith(`.${rpId}`))) return { error: \'misconfigured\' };', ''],
  ['non-minimal DER signature accepted', V, "if (int.length > 1 && int[0] === 0 && !(int[1] & 0x80)) refuse('sig'); // not minimal", ''],
  ['credential id length cap removed', V, 'idLen > CRED_ID_MAX ||', ''],
  ['pairing never expires (link)', R, "row.state !== 'wait' || row.expires_at <= now) return null;", "row.state !== 'wait') return null;"],
  ['approval race not guarded', R, "if (!won) throw new PasskeyError('race'); // another phone approved this pairing first", ''],
  ['poll secret not checked', R, 'return row && safeEqual(given, row.poll_hash) ? row : null;', 'return row || null;'],
  ['number in the link', R, "url: pageUrl(cfg, 'login', p.id, p.one),", "url: pageUrl(cfg, 'login', p.id, p.one) + p.number,"],
  ['number stored in the clear', R, 'number == null ? null : await pairingHash.number(env, id, number)', 'number'],
  ['passkeys off still answering', R, "if (c === null) throw error(404, 'passkeys_off');", "if (c === null) return { rpId: 'admin.example.com', origin: 'https://admin.example.com' };"],
  ['unknown passkey answers differently', R, "throw new PasskeyError('unknown');", "return json({ error: 'unknown_passkey' }, 404);"],
  ['new-device email OTP skipped', R, 'if (await deviceNeedsEmail(env, u.id, deviceHash, now)) {', 'if (false) {'],
  ['deactivated account accepted at the page', R, 'if (!stored || stored.u_active !== 1) {', 'if (!stored) {'],
  ['origin check removed', R, "if (request.headers.get('origin') !== cfg.origin || (site && site !== 'same-origin')) throw error(403, 'bad_origin');", ''],
  ['counter rollback not acted on', R, "if (counterVerdict(stored.counter, res.counter) === 'suspect') {", 'if (false) {'],
  ['owner not told of a counter anomaly', R, "await notify(env, ctx, stored.user_id, 'passkey_suspect');", ''],
  ['step-up proof not required to add', R, 'async function peekProof(env, user, session) {', 'async function peekProof(env, user, session) {\n  return;'],
  ['step-up proof not used up', R, "DELETE FROM step_up_once WHERE session_id = ? AND purpose = 'passkey' AND at > ? AND at <= ? RETURNING at", "SELECT at FROM step_up_once WHERE session_id = ? AND purpose = 'passkey' AND at > ? AND at <= ?"],
  ['limit of five removed', R, 'if ((await activeCount(env, user.id, cfg.rpId)) >= MAX_PASSKEYS)', 'if (false)'],
  ['user handle not checked', R, "if (!h || !safeEqual(r.userHandle, h.handle)) throw new PasskeyError('handle');", ''],
  ['second poll also gets the session', R, 'if (!claimed) {\n    await refundAll(env, slots);', 'if (false) {\n    await refundAll(env, slots);'],
  ['begin not rate limited', R, "await rateNet(env, request, 'begin', 30, 10 * 60e3);", ''],
  ['tries not counted', R, 'SET tries = tries + 1 WHERE id', 'SET tries = tries + 0 WHERE id'],
  ['lockout not applied to the poll', R, 'if (wait) return lockedAnswer(wait);', ''],
  ['the 100-wrong-OTP lock ignored', R, "if (u.otp_locked_at != null) {\n    await refundAll(env, slots);\n    return error(403, 'account_locked'); // checked", 'if (false) {\n    await refundAll(env, slots);\n    return error(403, \'account_locked\'); // checked'],
  ['owner reset of a password keeps passkeys', T, '...endPasskeys(env, u.id, now), // a reset is a recovery: passkeys do not outlive it', ''],
  ['deactivation keeps passkeys', T, ', ...endPasskeys(env, u.id)); // passkeys end', '); //'],
  ['owner reset of the authenticator keeps passkeys', A, '...endPasskeys(env, u.id, now), // an owner', '// an owner'],
  ['owner change of the username keeps passkeys', A, 'steps.push(...endPasskeys(env, u.id)); // the owner changed how they sign in', '// the owner changed how they sign in'],
  ['owner change of the email keeps passkeys', A, "got.row.new_email, '', Date.now(), { endKeys: true }", "got.row.new_email, '', Date.now(), { endKeys: false }"],
  ['open pairings left open by a recovery', G, "state IN ('wait', 'ready') AND (user_id = ?1", "state IN ('dead') AND (user_id = ?1"],
  ['recovery revokes nothing', G, 'UPDATE passkeys SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', 'UPDATE passkeys SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND 0'],
  ['own password change not fail-closed on the notice', L, 'const remain = await passkeysRemainCheck(env, user.id);', 'const remain = true;'],
  ['own password change does not tell passkeys remain', L, 'if (remain) await passkeysRemainNotice(env, ctx, user.id);', ''],
  ['registration accepted without the number', R, "  const wrong = await numberRefusal(env, row, b, tries);\n  if (wrong) return wrong;\n  const cred", '  const cred'],
  ['registration number in the link', R, "url: pageUrl(cfg, 'register', p.id, p.one),", "url: pageUrl(cfg, 'register', p.id, p.one) + p.number,"],
  ['registration pairing has no number', R, "kind: 'register', userId: user.id, label: name, withNumber: true", "kind: 'register', userId: user.id, label: name, withNumber: false"],
  ['the page cannot show what is being added', R, "kind: 'register',\n    label: row.device_label,", "kind: 'register',"],
  ['page script drops the number form for adding', P, "form.hidden = false;\n      say('Passkey accepted.", "say('Passkey accepted."],
  ['page shows no device label', P, "deviceEl.hidden = false;", ''],
  ['the number is not required (sign-in and adding)', R, '  if (ok) return null;', '  if (true) return null;'],
  ['the team route may remove the owner\'s own passkey', R, 'const u = await member(env, m[1]); // never an owner', 'const u = await member(env, m[1], { allowOwner: true }); // never an owner'],
  ['a hard-locked account may sign in with a passkey', R, '  if (u.otp_locked_at != null) {', '  if (false) {'],
  ['BE may change at sign-in', V, "if (typeof expect.eligible === 'boolean' && a.backupEligible !== expect.eligible) refuse('flags');", ''],
  ['adding: no notice before the passkey exists', R, "  await notifyFirst(env, row.user_id, 'passkey_added');", ''],
  ['removing: no notice before the passkey ends', R, "  await notifyFirst(env, user.id, 'passkey_removed'); // the notice first", '  // the notice first'],
  ['owner removing: no notice before the passkey ends', R, "  await notifyFirst(env, u.id, 'passkey_removed_owner'); // the member", '  // the member'],
  ['a notice that did not go out is not an error', G, "if (!(await deliver(env, userId, kind))) throw", "if (false) throw"],
  ['a public suffix is accepted as RP ID', V, ' || PUBLIC_SUFFIXES.has(rpId)', ''],
  ['a stale RP ID credential may sign in', R, "  if (stored.rp_id !== cfg.rpId) throw new PasskeyError('rp_id');", ''],
  ['the challenge is kept after a wrong number', R, `  await env.DB.prepare("UPDATE passkey_pairings SET challenge = ? WHERE id = ? AND state = 'wait'").bind(randomToken(32), row.id).run();`, ''],
  ['no daily cap on anonymous pairings', R, "  await rate(env, 'pk:begin:all', 2000, 86400e3);", ''],
  ['no per-computer cap on pairings', R, "  await rate(env, `pk:begin:dev:${deviceHash}`, 10, 10 * 60e3);", ''],
  ['rename without a proof', R, 'await takeProof(env, user, session); // a renamed', '// a renamed'],
  ['the page does not show who is asking', P, "askerEl.hidden = false;", ''],
  ['the page has no warning', P, '<p id="warn" class="warn">${t.warn}</p>', ''],
  ['the page does not ask again after a wrong number', P, '          loadOptions(true);\n', ''],
  ['page without a CSP', P, "'content-security-policy': PAGE_CSP,", ''],
  ['inline script in the page', P, '<script src="/passkey/page.js"></script>', '<script src="/passkey/page.js"></script><script>1</script>'],
  ['page without a referrer policy', P, "'referrer-policy': 'no-referrer',", ''],
  ['fragment kept in the address bar', P, 'history.replaceState(', 'history.noop('],
  ['proof table refuses the passkey purpose', M, "('email', 'authreset', 'delete', 'passkey')", "('email', 'authreset', 'delete')"],
  // review round 3
  ['owner reset leaves passkeys alive', O, "`UPDATE passkeys SET revoked_at = ${t} WHERE user_id = ${owner} AND revoked_at IS NULL;`,", ''],
  ['owner reset leaves open pairings alive', O, "`UPDATE passkey_pairings SET state = 'dead' WHERE state IN ('wait', 'ready') AND (user_id = ${owner} OR approved_credential IN (SELECT id FROM passkeys WHERE user_id = ${owner}));`,", ''],
  ['session issue ignores the extra conditions', S, "(guard ? ` AND (${guard.sql})` : '')", "''"],
  ['finish does not pass the conditions on', L, 'deviceId: dev.id, now, guard });', 'deviceId: dev.id, now });'],
  ['poll route does not give the conditions', R, "method: 'passkey', emailOk: false, guard: issueGuard(a.p.id, row.id) }", "method: 'passkey', emailOk: false }"],
  ['email OTP route does not give the conditions', R, "method: 'passkey+email', emailOk: true, guard: issueGuard(a.p.id, row.id) }", "method: 'passkey+email', emailOk: true }"],
  ['conditions forget the passkey', R, "EXISTS (SELECT 1 FROM passkeys WHERE id = ? AND revoked_at IS NULL) AND ", ''],
  ['conditions forget the pairing', R, " AND EXISTS (SELECT 1 FROM passkey_pairings WHERE id = ? AND state = 'used')", ''],
  ['notice room counts one copy only', G, 'return used + count <= NOTICE_CAP[0]', 'return used + 1 <= NOTICE_CAP[0]'],
  ['half a notice may be sent', G, "if (!(await roomFor(env, userId, to.length))) {", 'if (false) {'],
  ['approve page lists the requester-chosen name first', P, '<p id="asker" hidden></p>\n<p id="device" hidden></p>', '<p id="device" hidden></p>\n<p id="asker" hidden></p>'],
  ['approve page does not say the name is unchecked', P, 'The name and the browser are given by whoever started this. They are not checked.', 'The name and the browser.'],
];

if (process.argv.includes('--list')) {
  for (const [n] of MUTATIONS) console.log(n);
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(process.env.MUTATION_TMP || os.tmpdir(), 'pk-mut-'));
const copy = (rel) => fs.cpSync(path.join(root, rel), path.join(tmp, rel), { recursive: true });
for (const rel of ['cms-worker', 'scripts/lib', 'scripts/tests/cms-passkey.test.mjs']) copy(rel);
const test = path.join(tmp, 'scripts/tests/cms-passkey.test.mjs');

const run = () => spawnSync(process.execPath, ['--no-warnings', '--test', test], { cwd: tmp, encoding: 'utf8', timeout: 120000 });
const base = run();
if (base.status !== 0) { console.error('the unmutated copy is not green'); console.error(base.stdout.slice(-2000)); process.exit(2); }

let survived = 0;
for (const [name, file, find, replace] of MUTATIONS) {
  const target = path.join(tmp, file);
  const original = fs.readFileSync(path.join(root, file), 'utf8');
  if (!original.includes(find)) { console.log(`MISSING  ${name}`); survived += 1; continue; }
  fs.writeFileSync(target, original.replace(find, () => replace));
  const r = run();
  fs.writeFileSync(target, original);
  const red = r.status !== 0;
  if (!red) survived += 1;
  console.log(`${red ? 'killed  ' : 'SURVIVED'} ${name}`);
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${MUTATIONS.length - survived} of ${MUTATIONS.length} mutations turned the test red`);
process.exit(survived ? 1 : 0);
