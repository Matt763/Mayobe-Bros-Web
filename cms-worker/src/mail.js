// Emails from the CMS, sent through Resend (https://api.resend.com/emails, secret RESEND_API_KEY) from MAIL_FROM.
// Three kinds: the email one-time password (OTP), the new-device alert and the security notices (password changed,
// authenticator changed, backup OTPs renewed, a backup OTP used, an account lock started, the account locked after
// 100 wrong OTPs). Each is a plain-text part plus one HTML layout (mail-layout.js, the site's email look): no link, no
// tracking, one picture (the logo). Every value put into a message is cleaned (control characters and line breaks
// become spaces, so a device name can never start a new header or line) and, in the HTML, escaped. The word "code" is
// never shown to a person (owner's decision 2026-12-09): "one-time password (OTP)" on first mention, then "OTP".
import { shell, kicker, heading, para, otpBlock, secretBlock, details, callout } from './mail-layout.js';
import { withVault } from './vault.js';

const NAME_MAX = 80;
const DEVICE_SHOWN = 40; // a device name in the OTP email: at most this many characters
const EAT_MS = 3 * 3600 * 1000; // East Africa Time (Africa/Dar_es_Salaam) is UTC+3 all year, no daylight saving
const OTP_SUBJECT = 'Your Mayobe Bros Admin one-time password (OTP)';
const ALERT_SUBJECT = 'New sign-in to Mayobe Bros Admin';
const RESEND_URL = 'https://api.resend.com/emails';
const TIMEOUT_MS = 10000; // env.MAIL_TIMEOUT_MS (tests) may only shorten it
const WHY = 'You are getting this email because of a sign-in or a security change on a Mayobe Bros Admin account. Nobody at Mayobe Bros will ever ask you for an OTP.';

// The send errors that are temporary: Resend's rate limit and its daily quota (HTTP 429). Only these let a backup OTP
// stand in for the email OTP for 10 minutes (challenge.js opensHatch). Every other failure (a timeout, a 5xx, a refused
// key or sender, a malformed message, E_UNKNOWN) is treated as a setup problem and opens nothing.
export const TRANSIENT_MAIL = Object.freeze(['E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED']);

// One line of plain text: unpaired surrogates and zero-width, bidirectional and format controls (U+200B-U+200F,
// U+202A-U+202E, U+2066-U+2069, U+FEFF) are dropped; control characters (also DEL, the C1 range and the Unicode line
// and paragraph separators) become spaces, runs of spaces collapse, at most `max` characters.
export function oneLine(value, max = NAME_MAX) {
  const s = String(value ?? '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '') // unpaired surrogates
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '') // zero-width, direction and format controls
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...s].slice(0, max).join('');
}

const pad = (n) => String(n).padStart(2, '0');
const hhmm = (d) => `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

// "2026-12-09 14:05 UTC (17:05 East Africa Time)"; the East Africa date is added when it is another day.
export function when(ms) {
  const u = new Date(ms);
  const e = new Date(ms + EAT_MS);
  const eatDay = ymd(e) === ymd(u) ? '' : `${ymd(e)} `;
  return `${ymd(u)} ${hhmm(u)} UTC (${eatDay}${hhmm(e)} East Africa Time)`;
}

// One email from structured parts: the HTML (layout) and a plain-text twin written from the same parts, in the same
// order: intro, OTP, OTP note, rows, tail, the "not you" panel. Every value is plain text here; mail-layout escapes it.
function compose({ subject, kick, title, preheader, intro = [], otp = null, otpNote = null, secret = false, rows = [], tail = [], notYou = null, why = WHY }) {
  const bodyHtml = kicker(kick) + heading(title) + intro.map((t) => para(t)).join('')
    + (otp ? (secret ? secretBlock : otpBlock)(otp) + para(otpNote, { muted: true, size: 14, mb: 20 }) : '')
    + (rows.length ? details(rows) : '') + tail.map((t) => para(t)).join('')
    + (notYou ? callout(notYou[0], notYou.slice(1)) : '');
  const out = [...intro, ...(otp ? [otp, otpNote] : []), ...(rows.length ? [rows.map(([k, v]) => `${k}: ${v}`).join('\n')] : []), ...tail, ...(notYou ? notYou.slice(1) : [])];
  return {
    subject,
    text: `${out.join('\n\n')}\n\n--\nMayobe Bros Admin\n${why}\n`,
    html: shell({ title: subject, preheader: oneLine(preheader, 120), bodyHtml, why }),
  };
}

// The device name as the OTP email shows it: on one line, at most 40 characters, and only letters, digits, spaces and
// . - _ ' ( ); anything else (the name is chosen by whoever typed the password) is shown as "Not named".
export function deviceLabel(name) {
  const s = [...oneLine(name)].slice(0, DEVICE_SHOWN).join('').trim();
  return /^[\p{L}\p{N} ._'()-]+$/u.test(s) ? s : 'Not named';
}

// The email OTP. code: the 5 characters; device: the name the app gave (may be empty); at: ms; purpose: 'login' or
// 'accept' (invite acceptance). The OTP is never in the subject.
export function codeEmail({ code, device, at, purpose = 'login' }) {
  const accept = purpose === 'accept';
  return compose({
    subject: OTP_SUBJECT,
    kick: accept ? 'Invitation' : 'Sign-in',
    title: accept ? 'Your one-time password to accept your invitation' : 'Your one-time password to sign in',
    preheader: 'Your email OTP is inside. It expires in 10 minutes.',
    intro: [accept
      ? 'Your one-time password (OTP) to accept your invitation to Mayobe Bros Admin:'
      : 'Your one-time password (OTP) to sign in to Mayobe Bros Admin:'],
    otp: `${code.slice(0, 3)} ${code.slice(3)}`,
    otpNote: 'It expires in 10 minutes.',
    rows: [['Device', deviceLabel(device)], ['Time', when(at)]],
    tail: ['Never share this OTP. Mayobe Bros never asks for it.'],
    notYou: ['Was this not you?', 'If this was not you, change your password.', 'Then tell the owner.'],
  });
}

const OTP_LOCK_AT = 100; // lockout.js OTP_FAIL_MAX
const leftLine = (n) => (n === 1 ? '1 backup one-time password (OTP) is left.' : `${n} backup one-time passwords (OTPs) are left.`);
const KICK = { password: 'Security notice', authenticator: 'Security notice', backup_renewed: 'Security notice', backup_used: 'Security notice', lock: 'Sign-in paused', lock_otp: 'Sign-in paused', otp_locked: 'Account locked' };
const TITLE = {
  password: 'Your password was changed', authenticator: 'Your authenticator was changed', backup_renewed: 'New backup OTPs were made',
  backup_used: 'A backup OTP was used', lock: 'Sign-in is paused after wrong passwords', lock_otp: 'Sign-in is paused after wrong OTPs',
  otp_locked: 'Your account is locked',
};

// The security notices (to the person, and to the owner when the person is not the owner). kind: password |
// authenticator | backup_renewed | backup_used | lock (wrong passwords) | lock_otp (right password, wrong OTPs) |
// otp_locked (100 wrong OTPs in a row: locked until the owner clears it). name: the person; owner: true when the person is the owner (the
// next step differs: nobody above them can reset the account); left: unused backup OTPs (backup_used); minutes: how
// long sign-in is paused (lock); at: ms.
export function noticeEmail({ kind, name, owner = false, left = 0, minutes = 15, at }) {
  const reset = owner ? 'follow "Lost access (owner)" in the CMS README now.' : 'tell the owner now: they can reset the account.';
  const all = {
    password: ['Your Mayobe Bros Admin password was changed',
      'The password of a Mayobe Bros Admin account was changed.', null, `If this was not you, ${reset}`],
    authenticator: ['Your Mayobe Bros Admin authenticator was changed',
      'A new authenticator app was set up for a Mayobe Bros Admin account. The earlier one no longer works.', null, `If this was not you, ${reset}`],
    backup_renewed: ['New backup one-time passwords (OTPs) for Mayobe Bros Admin',
      'New backup one-time passwords (OTPs) were made for a Mayobe Bros Admin account. The earlier ones no longer work.', null, `If this was not you, ${reset}`],
    backup_used: ['A backup one-time password (OTP) was used for Mayobe Bros Admin',
      'A backup one-time password (OTP) was used for a Mayobe Bros Admin account.', leftLine(left),
      `If this was not you, change your password and ${owner ? 'make new backup OTPs in Account & Security.' : 'tell the owner now.'}`],
    lock: ['Several sign-in attempts failed on Mayobe Bros Admin',
      `Wrong passwords were tried several times on a Mayobe Bros Admin account. Sign-in to it is paused for up to ${minutes} minutes.`,
      'None of these passwords was right.',
      `If this was not you, your password is still safe. ${owner ? 'Sign-in works again within an hour.' : 'If you cannot sign in, the owner can clear the lock.'}`],
    lock_otp: ['Your Mayobe Bros Admin password was used with a wrong one-time password (OTP)',
      `Your password was used with a wrong one-time password (OTP) several times on Mayobe Bros Admin. Sign-in to it is paused for up to ${minutes} minutes.`,
      'The password was right; the one-time passwords (OTPs) were not.',
      `If this was not you, change your password now and ${owner ? 'make new backup OTPs in Account & Security.' : 'tell the owner.'}`],
    otp_locked: ['Your Mayobe Bros Admin account is locked',
      `Your password was used with a wrong one-time password (OTP) ${OTP_LOCK_AT} times in a row on Mayobe Bros Admin. The account is locked.`,
      'The password was right; the one-time passwords (OTPs) were not.',
      owner ? 'Follow "Lost access (owner)" in the CMS README to reset the account, and choose a new password.'
        : 'Ask the owner to clear the lock, then change your password.'],
  };
  const [subject, head, extra, next] = all[kind];
  return compose({
    subject,
    kick: KICK[kind],
    title: TITLE[kind],
    preheader: head,
    intro: [head, ...(extra ? [extra] : [])],
    rows: [['Person', oneLine(name) || 'Not named'], ['Time', when(at)]],
    notYou: ['What to do', next],
  });
}

// The new-device alert. name: the person who signed in; device: the device name; at: ms.
export function alertEmail({ name, device, at }) {
  return compose({
    subject: ALERT_SUBJECT,
    kick: 'New device',
    title: 'Someone signed in from a new device',
    preheader: 'A sign-in to Mayobe Bros Admin came from a device not seen before.',
    intro: ['Someone signed in to Mayobe Bros Admin from a new device.'],
    rows: [['Person', oneLine(name) || 'Not named'], ['Device', oneLine(device, DEVICE_SHOWN) || 'Not named'], ['Time', when(at)]],
    notYou: ['Was this not you?', 'If this was not you, change your password and tell the owner.'],
  });
}

const TEMP_SUBJECT = 'Your Mayobe Bros Admin temporary password';

// The temporary password (the owner's first run, or a reset by the owner). password: the 12 characters, shown in a block and
// repeated on a line of their own in the plain text; purpose: 'first_run' (valid 15 minutes) or 'reset' (24 hours); at: ms.
// The password is never in the subject. It is useless without the person's username, which the email does not repeat.
export function tempPasswordEmail({ password, purpose = 'reset', at }) {
  const first = purpose === 'first_run';
  const valid = first ? '15 minutes' : '24 hours';
  return compose({
    subject: TEMP_SUBJECT,
    kick: first ? 'First sign-in' : 'Password reset',
    title: 'Your temporary password',
    preheader: `Your temporary password is inside. It expires in ${valid}.`,
    intro: [first
      ? 'Your temporary password to finish your first sign-in to Mayobe Bros Admin:'
      : 'The owner reset your Mayobe Bros Admin password. Your temporary password:'],
    otp: password,
    secret: true,
    otpNote: `It expires in ${valid}. Use it once, to create your new password.`,
    rows: [['Time', when(at)]],
    tail: ['Never share this temporary password. Mayobe Bros never asks for it.'],
    notYou: first
      ? ['Was this not you?', 'If you did not just start a sign-in, do not use this temporary password. It stops working by itself.', 'Then renew the first sign-in with a new initial password (see "Usernames, first run and temporary passwords" in the CMS README).']
      : ['Was this not you?', 'If you did not expect a reset, do not use this temporary password.', 'Then tell the owner.'],
  });
}

// ---------- account changes (Part A, 2026-12-15) ----------
// Fixed wording only: no name, username or address typed by anyone is put into these messages (the only values are the
// person's own name, cleaned by oneLine, and the time). The email OTP for a change of address goes to the NEW address only.

const EMAIL_OTP_SUBJECT = 'Your Mayobe Bros Admin one-time password (OTP) to confirm a new email address';

// The email OTP that confirms a new address. otp: 8 characters, shown as two groups of four; at: ms. Sent to the NEW address.
export function emailChangeOtpEmail({ otp, at }) {
  return compose({
    subject: EMAIL_OTP_SUBJECT,
    kick: 'Email change',
    title: 'Confirm your new email address',
    preheader: 'Your email OTP is inside. It expires in 10 minutes.',
    intro: ['Someone asked to use this address for a Mayobe Bros Admin account. Your one-time password (OTP) to confirm it:'],
    otp: `${otp.slice(0, 4)} ${otp.slice(4)}`,
    otpNote: 'It expires in 10 minutes.',
    rows: [['Time', when(at)]],
    tail: ['Never share this OTP. Mayobe Bros never asks for it.'],
    notYou: ['Was this not you?', 'If you did not ask for this, ignore this email. Nothing changes until the OTP is given back in the app.'],
  });
}

const ACCOUNT_NOTICES = {
  username: {
    subject: 'Your Mayobe Bros Admin sign-in name was changed',
    kick: 'Security notice',
    title: 'Your sign-in name was changed',
    intro: ['The sign-in name of a Mayobe Bros Admin account was changed.'],
    notYou: ['Was this not you?', 'If this was not you, change your password now and tell the owner.'],
  },
  email_old: {
    subject: 'The email address of your Mayobe Bros Admin account was changed',
    kick: 'Security notice',
    title: 'Your email address was changed',
    intro: ['The email address of a Mayobe Bros Admin account was changed. From now on, sign-in emails go to the new address, not to this one.'],
    notYou: ['Was this not you?', 'If this was not you, tell the owner now. The owner can put the account right and reset the password.'],
  },
  identity: {
    subject: 'The owner changed your Mayobe Bros Admin account details',
    kick: 'Account change',
    title: 'Your account details were changed',
    intro: ['The owner changed the name or the sign-in name of your Mayobe Bros Admin account. You are still signed in.'],
    notYou: ['Questions?', 'If this surprises you, ask the owner.'],
  },
  email_owner: {
    subject: 'The owner changed the email address of your Mayobe Bros Admin account',
    kick: 'Security notice',
    title: 'Your email address was changed by the owner',
    intro: ['The owner changed the email address of your Mayobe Bros Admin account. Your sessions were signed out. Sign-in emails go to the new address from now on.'],
    notYou: ['Questions?', 'If this surprises you, ask the owner.'],
  },
  authenticator_owner: {
    subject: 'The owner reset the authenticator of your Mayobe Bros Admin account',
    kick: 'Security notice',
    title: 'Your authenticator was reset',
    intro: ['The owner turned off the authenticator of your Mayobe Bros Admin account and signed you out everywhere. At your next sign-in you will set up a new authenticator.'],
    notYou: ['Was this not expected?', 'If you did not ask for this, tell the owner.'],
  },
  passkey_added: {
    subject: 'A passkey was added to your Mayobe Bros Admin account',
    kick: 'Security notice',
    title: 'A passkey was added',
    intro: ['A passkey was added to a Mayobe Bros Admin account. It can now be used to sign in with the fingerprint, face, PIN or security key of that device.'],
    notYou: ['Was this not you?', 'If this was not you, change your password now, remove the passkey in Account and tell the owner.'],
  },
  passkey_removed: {
    subject: 'A passkey was removed from your Mayobe Bros Admin account',
    kick: 'Security notice',
    title: 'A passkey was removed',
    intro: ['A passkey was removed from a Mayobe Bros Admin account. It can no longer be used to sign in.'],
    notYou: ['Was this not you?', 'If this was not you, change your password now and tell the owner.'],
  },
  passkey_removed_owner: {
    subject: 'The owner removed a passkey from your Mayobe Bros Admin account',
    kick: 'Security notice',
    title: 'A passkey was removed by the owner',
    intro: ['The owner removed a passkey from your Mayobe Bros Admin account. It can no longer be used to sign in. Your password and authenticator still work.'],
    notYou: ['Questions?', 'If this surprises you, ask the owner.'],
  },
  passkeys_remain: {
    subject: 'Your passkeys still work on Mayobe Bros Admin',
    kick: 'Security notice',
    title: 'Your passkeys still work',
    intro: ['You changed your password or authenticator for Mayobe Bros Admin. Passkeys added to your account still work after this change.'],
    notYou: ['Was this not you?', 'Remove every passkey you do not know in Account, change your password and tell the owner.'],
  },
  passkey_suspect: {
    subject: 'A passkey of a Mayobe Bros Admin account was ended for safety',
    kick: 'Security notice',
    title: 'A passkey was ended for safety',
    intro: ['A passkey of a Mayobe Bros Admin account sent a sign-in counter that went backwards, which can mean the passkey was copied. It was ended and cannot be used again. No one was signed in with it.'],
    notYou: ['What to do', 'Add a new passkey in Account if you want one. If you did not expect this, tell the owner.'],
  },
  sessions: {
    subject: 'You were signed out everywhere on Mayobe Bros Admin',
    kick: 'Security notice',
    title: 'Other sessions were signed out',
    intro: ['All other sessions of a Mayobe Bros Admin account were signed out. The one that asked stays signed in.'],
    notYou: ['Was this not you?', 'If this was not you, change your password now and tell the owner.'],
  },
};
export const ACCOUNT_NOTICE_KINDS = Object.freeze(Object.keys(ACCOUNT_NOTICES));

// kind: one of ACCOUNT_NOTICE_KINDS. name: the person (cleaned); at: ms.
export function accountNoticeEmail({ kind, name, at }) {
  const n = ACCOUNT_NOTICES[kind];
  return compose({
    subject: n.subject,
    kick: n.kick,
    title: n.title,
    preheader: n.intro[0],
    intro: n.intro,
    rows: [['Person', oneLine(name) || 'Not named'], ['Time', when(at)]],
    notYou: n.notYou,
  });
}

const KEY_SUBJECT ='A connection key was changed in Mayobe Bros Admin';
const KEY_CHANGE = {
  put: 'A new value was saved',
  delete: 'Removed: the server\'s own value is used again',
  restore: 'The previous value was put back',
  plain: 'A setting was changed',
  plain_delete: 'A setting was removed: the server\'s own value is used again',
};

// The notice to the owner after a change in Settings > Connections. what: the plain name of the key or setting (never its
// value); action: put | delete | restore | plain | plain_delete; forced: it was saved although its test had failed; name: the
// person; at: ms. No key, hint or value is ever in it.
export function keyNoticeEmail({ what, action, name, at, forced = false }) {
  return compose({
    subject: KEY_SUBJECT,
    kick: 'Security notice',
    title: 'A connection key was changed',
    preheader: 'A key or setting of Mayobe Bros Admin was changed. The key itself is never shown.',
    intro: ['A key or setting in Settings > Connections was changed on Mayobe Bros Admin.'],
    rows: [
      ['Key', oneLine(what, 60) || 'Not named'],
      ['Change', KEY_CHANGE[action] || KEY_CHANGE.put],
      ...(forced ? [['Test', 'It was saved although its test had failed']] : []),
      ['Person', oneLine(name) || 'Not named'],
      ['Time', when(at)],
    ],
    tail: ['The key itself is never shown in an email.'],
    notYou: ['Was this not you?', 'If this was not you, change your password now and follow "Lost access (owner)" in the CMS README.'],
  });
}

// The message the test of a NEW Resend key sends to the owner (Settings > Connections). It proves the key can send, and says so.
export function keyTestEmail({ at }) {
  return compose({
    subject: 'Test message from Mayobe Bros Admin',
    kick: 'Key test',
    title: 'The new email key works',
    preheader: 'This is the test of a new email key. Nothing else needs doing.',
    intro: ['This test message was sent with the new email key you are checking in Settings > Connections. If you can read it, the key can send email.'],
    rows: [['Time', when(at)]],
    tail: ['Nothing else needs doing. You can delete this message.'],
  });
}

// NECTA Results: one email to the owner for each thing worth knowing. name: "CSEE 2026"; note: the sentence the app shows after a stop.
const NECTA_MAIL = {
  found: (n) => [`NECTA has published ${n} results`, 'New results', `${n} results are on NECTA's website and not yet on mayobebros.com.`, 'Open NECTA Results in the app to create the post or to ignore them. Nothing starts by itself.'],
  'new label': (n) => [`NECTA has published ${n} results`, 'New results', `${n} results are on NECTA's website. mayobebros.com has no label for this exam yet.`, 'Open NECTA Results in the app to add the label and create the post, or to ignore the results. Nothing starts by itself.'],
  unsupported: (n) => [`NECTA has published ${n} results`, 'New results', `${n} results are on NECTA's website. mayobebros.com has no label for this exam yet, and the app cannot read its pages.`, 'Tell Claude if you want this exam on the website. There is nothing to press in the app.'],
  'ready to preview': (n) => [`${n}: the preview is ready`, 'Preview', `The ${n} results are downloaded, checked and prepared.`, 'Open NECTA Results in the app, look at the live preview, and publish when you are happy with it. Nothing is public yet.'],
  'needs attention': (n) => [`${n}: the work has stopped`, 'Needs attention', `The work on the ${n} results has stopped and waits for you.`, 'Open NECTA Results in the app to see how things stand and what to press.'],
  live: (n) => [`${n} results are live`, 'Published', `The ${n} results are live on mayobebros.com.`, 'Open NECTA Results in the app to view the post.'],
};
const NECTA_WHY = 'You are getting this email because you are the owner in Mayobe Bros Admin, and NECTA Results has news. Nobody at Mayobe Bros will ever ask you for an OTP.';
export function nectaEmail({ kind, name, note = '', at }) {
  const [subject, kick, intro, tail] = NECTA_MAIL[kind](oneLine(name, 20));
  return compose({ subject, kick, title: subject, preheader: intro, intro: [intro], rows: [...(note ? [['Reason', oneLine(note, 300)]] : []), ['Time', when(at)]], tail: [tail], why: NECTA_WHY });
}

// MAIL_FROM "Name <address>" or "address" -> the header value Resend takes ("Name <address>" or "address"), or null.
export function fromOf(v) {
  const m = /^\s*(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(String(v || ''));
  if (m) {
    const name = oneLine(m[1]).replace(/["<>\\,;]/g, '');
    return name ? `${name} <${m[2]}>` : m[2];
  }
  const a = String(v || '').trim();
  return /^[^\s@<>]+@[^\s@<>]+$/.test(a) ? a : null;
}

// Resend's answer -> the error code the callers know (challenge.js, devices.js store only this code).
// 429 is split by Resend's own error name; every other failure is E_UNKNOWN or a setup code, never a transient one.
function codeOfFailure(status, name) {
  if (status === 429) return name === 'daily_quota_exceeded' || name === 'monthly_quota_exceeded' ? 'E_DAILY_LIMIT_EXCEEDED' : 'E_RATE_LIMIT_EXCEEDED';
  if (status === 401) return 'E_NOT_CONFIGURED'; // a missing, invalid or revoked key
  if (status === 403) return 'E_SENDER_NOT_VERIFIED'; // a restricted key, or a sender domain that is not verified
  if (status === 400 || status === 422) return 'E_VALIDATION_ERROR';
  return 'E_UNKNOWN';
}

// Sends one message. Never throws: { ok: true } or { ok: false, code } with E_RATE_LIMIT_EXCEEDED, E_DAILY_LIMIT_EXCEEDED,
// E_NOT_CONFIGURED (no key or no MAIL_FROM, or Resend refused the key), E_SENDER_NOT_VERIFIED, E_VALIDATION_ERROR or
// E_UNKNOWN (a network error, a timeout, a 5xx, anything else). The key and the message are never written to a log or
// returned. env.MAIL_FETCH (tests and the dev server) stands in for fetch.
// The key and the sender are the vault's (the owner's change in Settings > Connections, src/vault.js) or else the Worker's own
// RESEND_API_KEY and MAIL_FROM. `use` ({ apiKey, from }) stands in for them: the test of a NEW key sends with that key
// without saving it.
export async function sendMail(env, { to, subject, text, html: body, once }, use = {}) {
  const e = use.apiKey !== undefined && use.from !== undefined ? env : await withVault(env);
  const apiKey = use.apiKey !== undefined ? use.apiKey : e.RESEND_API_KEY;
  const from = fromOf(use.from !== undefined ? use.from : e.MAIL_FROM);
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!key || !from) return { ok: false, code: 'E_NOT_CONFIGURED' };
  const doFetch = typeof env.MAIL_FETCH === 'function' ? env.MAIL_FETCH : fetch;
  const limit = Number.isFinite(env.MAIL_TIMEOUT_MS) && env.MAIL_TIMEOUT_MS > 0 ? Math.min(env.MAIL_TIMEOUT_MS, TIMEOUT_MS) : TIMEOUT_MS;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), limit);
  try {
    const res = await doFetch(RESEND_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'User-Agent': 'mayobe-cms/1.0', ...(once ? { 'Idempotency-Key': once } : {}) }, // the same key within a day is the same email: Resend sends it once
      body: JSON.stringify({ from, to: [oneLine(to, 254)], subject: oneLine(subject, 200), text, html: body }),
      redirect: 'manual', // never follow a redirect with the key in the header
      signal: ctl.signal,
    });
    if (res.ok) return { ok: true };
    let name = '';
    try { name = String((await res.json())?.name ?? ''); } catch { /* not JSON */ }
    return { ok: false, code: codeOfFailure(res.status, name) };
  } catch {
    return { ok: false, code: 'E_UNKNOWN' }; // network error or timeout; nothing from the error is kept
  } finally {
    clearTimeout(timer);
  }
}
