// Emails from the CMS, sent with Cloudflare Email Service (the `send_email` binding EMAIL) from MAIL_FROM.
// Three kinds: the email one-time password (OTP), the new-device alert and the security notices (password changed,
// authenticator changed, backup OTPs renewed, a backup OTP used, an account lock started, the account locked after 100 wrong OTPs). Plain text plus simple HTML:
// no links, no pictures, no tracking. Every value put into a message is cleaned (control characters and line breaks
// become spaces, so a device name can never start a new header or line) and, in the HTML, escaped. The word "code"
// is never shown to a person (owner's decision 2026-12-09): "one-time password (OTP)" on first mention, then "OTP".

const NAME_MAX = 80;
const DEVICE_SHOWN = 40; // a device name in the OTP email: at most this many characters
const EAT_MS = 3 * 3600 * 1000; // East Africa Time (Africa/Dar_es_Salaam) is UTC+3 all year, no daylight saving
const OTP_SUBJECT = 'Your Mayobe Bros Admin one-time password (OTP)';
const ALERT_SUBJECT = 'New sign-in to Mayobe Bros Admin';

// The Cloudflare send errors that are temporary (its rate limit and daily limit). Only these let a backup OTP stand in
// for the email OTP for 10 minutes (challenge.js opensHatch). An error without a code (E_UNKNOWN) or any other code
// is treated as a setup problem and opens nothing.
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

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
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

function html(lines) {
  const body = lines.map(([kind, text]) => (kind === 'code'
    ? `<p style="font-size:28px;font-weight:700;letter-spacing:4px;font-family:monospace;margin:16px 0">${esc(text)}</p>`
    : `<p style="margin:0 0 12px">${esc(text)}</p>`)).join('');
  return `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;font-size:15px;color:#111;line-height:1.5">${body}</body></html>`;
}

const textOf = (lines) => `${lines.map(([, t]) => t).join('\n\n')}\n`;

// The device name as the OTP email shows it: on one line, at most 40 characters, and only letters, digits, spaces and
// . - _ ' ( ); anything else (the name is chosen by whoever typed the password) is shown as "Not named".
export function deviceLabel(name) {
  const s = [...oneLine(name)].slice(0, DEVICE_SHOWN).join('').trim();
  return /^[\p{L}\p{N} ._'()-]+$/u.test(s) ? s : 'Not named';
}

// The email OTP. code: the 5 characters; device: the name the app gave (may be empty); at: ms; purpose: 'login' or
// 'accept' (invite acceptance). The OTP is never in the subject.
export function codeEmail({ code, device, at, purpose = 'login' }) {
  const shown = `${code.slice(0, 3)} ${code.slice(3)}`;
  const lines = [
    ['p', purpose === 'accept'
      ? 'Your one-time password (OTP) to accept your invitation to Mayobe Bros Admin:'
      : 'Your one-time password (OTP) to sign in to Mayobe Bros Admin:'],
    ['code', shown],
    ['p', 'It expires in 10 minutes.'],
    ['p', `Device: ${deviceLabel(device)}`],
    ['p', `Time: ${when(at)}`],
    ['p', 'Never share this OTP. Mayobe Bros never asks for it.'],
    ['p', 'If this was not you, change your password.'],
  ];
  return { subject: OTP_SUBJECT, text: textOf(lines), html: html(lines) };
}

const OTP_LOCK_AT = 100; // lockout.js OTP_FAIL_MAX
const leftLine = (n) => (n === 1 ? '1 backup one-time password (OTP) is left.' : `${n} backup one-time passwords (OTPs) are left.`);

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
  const lines = [
    ['p', head],
    ...(extra ? [['p', extra]] : []),
    ['p', `Person: ${oneLine(name) || 'Not named'}`],
    ['p', `Time: ${when(at)}`],
    ['p', next],
  ];
  return { subject, text: textOf(lines), html: html(lines) };
}

// The new-device alert. name: the person who signed in; device: the device name; at: ms.
export function alertEmail({ name, device, at }) {
  const lines = [
    ['p', 'Someone signed in to Mayobe Bros Admin from a new device.'],
    ['p', `Person: ${oneLine(name) || 'Not named'}`],
    ['p', `Device: ${oneLine(device, DEVICE_SHOWN) || 'Not named'}`],
    ['p', `Time: ${when(at)}`],
    ['p', 'If this was not you, change your password and tell the owner.'],
  ];
  return { subject: ALERT_SUBJECT, text: `${lines.map(([, t]) => t).join('\n\n')}\n`, html: html(lines) };
}

// MAIL_FROM "Name <address>" or "address" -> the binding's from value.
function fromOf(v) {
  const m = /^\s*(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(String(v || ''));
  if (m) return m[1] ? { email: m[2], name: oneLine(m[1]) } : m[2];
  const a = String(v || '').trim();
  return /^[^\s@<>]+@[^\s@<>]+$/.test(a) ? a : null;
}

// Sends one message. Never throws: { ok: true } or { ok: false, code } with the binding's error code
// (E_RECIPIENT_NOT_ALLOWED, E_SENDER_NOT_VERIFIED, E_RATE_LIMIT_EXCEEDED, ...), E_BAD_REQUEST for a TypeError
// (malformed message), E_NOT_CONFIGURED without a binding or MAIL_FROM, E_UNKNOWN otherwise.
export async function sendMail(env, { to, subject, text, html: body }) {
  const from = fromOf(env.MAIL_FROM);
  if (!env.EMAIL || typeof env.EMAIL.send !== 'function' || !from) return { ok: false, code: 'E_NOT_CONFIGURED' };
  try {
    await env.EMAIL.send({ to: oneLine(to, 254), from, subject: oneLine(subject, 200), text, html: body });
    return { ok: true };
  } catch (e) {
    if (typeof e?.code === 'string' && /^[A-Z0-9_]{1,60}$/.test(e.code)) return { ok: false, code: e.code };
    return { ok: false, code: e instanceof TypeError ? 'E_BAD_REQUEST' : 'E_UNKNOWN' };
  }
}
