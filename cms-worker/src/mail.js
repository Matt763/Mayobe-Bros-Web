// Emails from the CMS, sent with Cloudflare Email Service (the `send_email` binding EMAIL) from MAIL_FROM.
// Two kinds: the sign-in code and the new-device alert. Plain text plus simple HTML: no links, no pictures, no tracking.
// Every value put into a message is cleaned (control characters and line breaks become spaces, so a device name can
// never start a new header or line) and, in the HTML, escaped.

const NAME_MAX = 80;
const EAT_MS = 3 * 3600 * 1000; // East Africa Time (Africa/Dar_es_Salaam) is UTC+3 all year, no daylight saving
const CODE_SUBJECT = 'Your Mayobe Bros Admin sign-in code';
const ALERT_SUBJECT = 'New sign-in to Mayobe Bros Admin';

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

// The sign-in code email. code: the 5 characters; device: the name the app gave (may be empty); at: ms.
export function codeEmail({ code, device, at }) {
  const shown = `${code.slice(0, 3)} ${code.slice(3)}`;
  const dev = oneLine(device) || 'Not named';
  const lines = [
    ['p', 'Your sign-in code for Mayobe Bros Admin:'],
    ['code', shown],
    ['p', 'It works for 10 minutes.'],
    ['p', `Device: ${dev}`],
    ['p', `Time: ${when(at)}`],
    ['p', 'If this was not you, change your password and tell the owner.'],
  ];
  return { subject: CODE_SUBJECT, text: `${lines.map(([, t]) => t).join('\n\n')}\n`, html: html(lines) };
}

// The new-device alert. name: the person who signed in; device: the device name; at: ms.
export function alertEmail({ name, device, at }) {
  const lines = [
    ['p', 'Someone signed in to Mayobe Bros Admin from a new device.'],
    ['p', `Person: ${oneLine(name) || 'Not named'}`],
    ['p', `Device: ${oneLine(device) || 'Not named'}`],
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
