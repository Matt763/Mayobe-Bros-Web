// Lints every CMS email (cms-worker/src/mail.js): size, structure, forbidden CSS, one picture with alt text, no link,
// token-only colours that equal the site's, WCAG contrast, hostile input escaped, no OTP or secret in a subject, and the
// owner's wording rules for the admin app ("code" never shown; no "Sorry", "Please" or "!" after a word).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../cms-worker/src/mail.js';
import * as K from '../../cms-worker/src/mail-tokens.js';
import * as SITE from '../../worker/src/mail-tokens.js';

const LOGO = 'https://mayobebros.com/assets/email/logo.png';
const EVIL = `<script>alert(1)</script> "quoted" 'single' & <b>bold</b>\r\nBcc: x@y.z`;
const AT = Date.UTC(2026, 11, 9, 14, 5);
const KINDS = ['password', 'authenticator', 'backup_renewed', 'backup_used', 'lock', 'lock_otp', 'otp_locked'];

function all() {
  const out = [];
  for (const device of [EVIL, 'Office laptop', '']) {
    for (const purpose of ['login', 'accept']) out.push([`otp-${purpose}`, M.codeEmail({ code: 'K7P3M', device, at: AT, purpose })]);
    out.push(['alert', M.alertEmail({ name: EVIL, device, at: AT })]);
  }
  for (const kind of KINDS) for (const owner of [false, true]) {
    out.push([`notice-${kind}`, M.noticeEmail({ kind, name: owner ? 'Owen' : EVIL, owner, left: 2, minutes: 15, at: AT })]);
  }
  // Settings > Connections (the key vault): the owner's notice after every change, and the test message of a new email key
  for (const action of ['put', 'delete', 'restore', 'plain', 'plain_delete']) for (const forced of [false, true]) {
    out.push([`key-notice-${action}`, M.keyNoticeEmail({ what: EVIL, action, name: EVIL, at: AT, forced })]);
  }
  out.push(['key-notice-plain-words', M.keyNoticeEmail({ what: 'Cloudflare statistics token', action: 'put', name: 'Owen', at: AT })]);
  out.push(['key-test', M.keyTestEmail({ at: AT })]);
  // account management (Part A): the email OTP for a new address and the fixed-wording notices
  out.push(['email-change-otp', M.emailChangeOtpEmail({ otp: 'K7P3M9XZ', at: AT })]);
  for (const kind of M.ACCOUNT_NOTICE_KINDS) out.push([`account-${kind}`, M.accountNoticeEmail({ kind, name: EVIL, at: AT })]);
  return out;
}
const visible = (html) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ');

test('cms email tokens equal the site email tokens, and every text pair has 4.5:1', () => {
  for (const [name, mine, site] of [['LIGHT', K.LIGHT, SITE.LIGHT], ['DARK', K.DARK, SITE.DARK]]) {
    for (const [k, v] of Object.entries(mine)) assert.equal(v, site[k], `${name}.${k} differs from worker/src/mail-tokens.js`);
  }
  assert.equal(K.FONT_SANS, SITE.FONT_SANS);
  for (const [fg, bg, label] of K.PAIRS) assert.ok(K.contrast(fg, bg) >= 4.5, `${label}: ${K.contrast(fg, bg).toFixed(2)}`);
  assert.ok(K.PAIRS.length >= 15);
});

test('cms emails: structure, size, no link, one picture with alt, table layout, preheader, plain-text twin', () => {
  for (const [name, m] of all()) {
    assert.ok(Buffer.byteLength(m.html) < 40000, `${name} size`);
    assert.match(m.html, /^<!DOCTYPE html>/);
    assert.match(m.html, /<html lang="en"/);
    assert.match(m.html, /<meta name="viewport"/);
    assert.match(m.html, /<meta name="color-scheme" content="light dark">/);
    assert.match(m.html, /@media \(prefers-color-scheme: dark\)/);
    assert.match(m.html, /<title>[^<]+<\/title>/);
    const pre = /<div style="display:none[^>]*>([^<]*)/.exec(m.html);
    assert.ok(pre && pre[1].replace(/&[^;]+;/g, '').trim().length >= 20 && pre[1].replace(/&[^;]+;/g, '').trim().length <= 130, `${name} preheader`);
    assert.equal((m.html.match(/<img\b/g) || []).length, 1, `${name} pictures`);
    assert.match(m.html, new RegExp(`<img class="mb-logo" src="${LOGO.replace(/\./g, '\\.')}" width="212" height="48" alt="Mayobe Bros"`));
    assert.equal((m.html.match(/<div\b/g) || []).length, 1, `${name}: only the preheader is a div`);
    assert.doesNotMatch(m.html, /<a\s|href=|<form|<input|<button|<iframe|<object|<embed|<svg|<video/i, name);
    assert.deepEqual(m.html.match(/https?:\/\/[^\s"'<>)]+/g)?.filter((u) => !u.startsWith('http://www.w3.org') && !u.startsWith('urn:')) ?? [], [LOGO], `${name}: the logo is the only address`);
    assert.doesNotMatch(m.text, /https?:\/\//, `${name} text`);
    assert.match(m.text, /\n--\nMayobe Bros Admin\n/);
    assert.ok(m.text.endsWith('\n'));
  }
});

test('cms emails: forbidden CSS and web fonts are absent, fonts are the site system stack, colours are tokens', () => {
  const tokens = new Set([...Object.values(K.LIGHT), ...Object.values(K.DARK)].map((c) => c.toLowerCase()));
  for (const [name, m] of all()) {
    assert.doesNotMatch(m.html, /@import|@font-face|url\(|gradient|rgba?\(|hsla?\(|position\s*:|float\s*:|display\s*:\s*(flex|grid)|background-image|var\(|calc\(|<link|fonts\.googleapis/i, name);
    for (const hex of m.html.match(/#[0-9a-fA-F]{3,8}\b/g) || []) assert.ok(tokens.has(hex.toLowerCase()) || hex === '#847', `${name}: ${hex} is not a token`);
    for (const f of m.html.matchAll(/font-family:([^;"]+)/g)) assert.ok(f[1] === K.FONT_SANS || f[1] === K.FONT_MONO, `${name}: font ${f[1]}`);
    for (const px of [...m.html.matchAll(/font-size:(\d+)px/g)].map((x) => Number(x[1]))) assert.ok(px >= 13, `${name}: ${px}px is too small`);
    // every class that carries colour is restyled by the dark block
    const dark = /@media \(prefers-color-scheme: dark\)\{([\s\S]*?)\}\}/.exec(m.html)[1];
    for (const c of ['mb-page', 'mb-frame', 'mb-head', 'mb-card', 'mb-heading', 'mb-body', 'mb-muted', 'mb-kicker', 'mb-quote', 'mb-rule', 'mb-logo']) assert.ok(dark.includes(`.${c}{`) || dark.includes(`.${c},`), `${name}: dark rule for ${c}`);
  }
});

test('cms emails: hostile input is escaped, stays on one line, and no OTP or secret is in a subject', () => {
  for (const [name, m] of all()) {
    assert.doesNotMatch(m.html, /<script|<b>bold|alert\(1\)<\//, name);
    assert.doesNotMatch(m.subject, /[\r\n<>]|K7P/, name);
    assert.equal(m.text.split('\n').some((l) => /^(Bcc|X-Evil)/.test(l)), false, name);
    assert.equal(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/.test(m.text), false, name);
  }
  const m = M.alertEmail({ name: 'A', device: `<b> "q" & 's'`, at: AT });
  assert.match(m.html, /&lt;b&gt; &quot;q&quot; &amp; &#39;s&#39;/);
  const o = M.codeEmail({ code: 'K7P3M', device: 'x', at: AT });
  assert.match(o.html, /K7P 3M/);
  assert.match(o.html, /letter-spacing:8px/);
  assert.match(o.html, /font-size:40px/);
  assert.match(o.html, /Menlo,Consolas/);
  assert.match(o.html, /10 minutes/);
  assert.match(o.html, /Never share this OTP/);
  assert.match(o.html, /tell the owner/);
});

test('cms emails: the owner wording rules hold in subject, text and html', () => {
  for (const [name, m] of all()) {
    for (const part of [m.subject, m.text, visible(m.html)]) {
      const t = part.replace(/\bQR code\b/g, '');
      assert.doesNotMatch(t, /\bcodes?\b/i, `${name}: the word "code"`);
      assert.doesNotMatch(t, /\bsorry\b/i, name);
      assert.doesNotMatch(t, /\bplease\b/i, name);
      assert.doesNotMatch(t, /\w!/, name);
    }
    assert.doesNotMatch(m.html, /mb-code|class="[^"]*code/i, name);
  }
  const first = M.codeEmail({ code: 'K7P3M', device: 'x', at: AT }).text;
  assert.match(first, /one-time password \(OTP\)/);
});
