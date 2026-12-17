// The one layout of every CMS email (mail.js): the site's email look (worker/src/mail-templates.js shell) cut down to
// what a sign-in or security email needs. Navy-on-white card with the logo, the green and blue bar, one calm column,
// a near-black footer band. Tables and inline CSS only (Outlook's Word engine), system fonts, no web fonts, no
// tracking pixel, no link, one picture (the logo). Dark mode is a prefers-color-scheme block that restyles classes;
// the light colours stand on their own. Every value arrives already escaped by the caller (esc below).
import { LIGHT as L, DARK as D, FONT_SANS, FONT_MONO } from './mail-tokens.js';

export const SITE_ORIGIN = 'https://mayobebros.com';
export const LOGO_URL = `${SITE_ORIGIN}/assets/email/logo.png`;
const SANS = `font-family:${FONT_SANS};`;

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function kicker(text) {
  return `<p class="mb-kicker" style="margin:0 0 12px;${SANS}font-size:13px;line-height:1.5;font-weight:bold;letter-spacing:1.5px;color:${L.kicker};">${esc(text.toUpperCase())}</p>`;
}
export function heading(text) {
  return `<h1 class="mb-h1 mb-heading" style="margin:0 0 16px;${SANS}font-size:26px;line-height:1.25;font-weight:800;letter-spacing:-0.3px;color:${L.heading};">${esc(text)}</h1>`;
}
export function para(text, { muted = false, size = 16, mb = 16 } = {}) {
  return `<p class="${muted ? 'mb-muted' : 'mb-body'}" style="margin:0 0 ${mb}px;${SANS}font-size:${size}px;line-height:1.6;color:${muted ? L.muted : L.body};">${esc(text)}</p>`;
}

// The OTP: a big, centred, letter-spaced monospace block on the tinted colour with the site's blue rule on the left.
export function otpBlock(shown) {
  return `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="margin:8px 0 12px;"><tr>`
    + `<td class="mb-quote mb-otp" align="center" bgcolor="${L.quote}" style="background:${L.quote};border-left:4px solid ${L.quoteRule};border-radius:0 10px 10px 0;padding:22px 12px;">`
    + `<span class="mb-heading" style="font-family:${FONT_MONO};font-size:40px;line-height:1.2;font-weight:bold;letter-spacing:8px;color:${L.heading};white-space:nowrap;">${esc(shown)}</span>`
    + '</td></tr></table>';
}

// A temporary password: the same tinted block as the OTP, but sized for 12 characters (it must fit a 320 px phone on one
// line: 26 px monospace with 2 px spacing is about 210 px) and shown exactly as it must be typed.
export function secretBlock(shown) {
  return `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="margin:8px 0 12px;"><tr>`
    + `<td class="mb-quote mb-otp" align="center" bgcolor="${L.quote}" style="background:${L.quote};border-left:4px solid ${L.quoteRule};border-radius:0 10px 10px 0;padding:22px 8px;">`
    + `<span class="mb-heading" style="font-family:${FONT_MONO};font-size:26px;line-height:1.3;font-weight:bold;letter-spacing:2px;color:${L.heading};white-space:nowrap;">${esc(shown)}</span>`
    + '</td></tr></table>';
}

// Label / value rows; the label stacks above the value on phones.
export function details(rows) {
  const tr = rows.map(([k, v]) => `<tr><td class="mb-muted mb-rule mb-dt" width="96" style="padding:10px 16px 8px 0;border-top:1px solid ${L.rule};width:96px;vertical-align:top;${SANS}font-size:14px;line-height:1.6;font-weight:bold;color:${L.muted};">${esc(k)}</td>`
    + `<td class="mb-body mb-rule mb-dd" style="padding:8px 0;border-top:1px solid ${L.rule};vertical-align:top;${SANS}font-size:16px;line-height:1.6;color:${L.body};word-break:break-word;">${esc(v)}</td></tr>`).join('');
  return `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="margin:8px 0 16px;">${tr}</table>`;
}

// "Was this not you?" panel: tinted, with the blue rule; fixed wording from the caller.
export function callout(title, lines) {
  return `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="margin:0;"><tr>`
    + `<td class="mb-quote" bgcolor="${L.quote}" style="background:${L.quote};border-left:4px solid ${L.quoteRule};border-radius:0 8px 8px 0;padding:16px 20px;">`
    + `<p class="mb-heading" style="margin:0 0 6px;${SANS}font-size:15px;line-height:1.5;font-weight:bold;color:${L.heading};">${esc(title)}</p>`
    + lines.map((t, i) => `<p class="mb-body" style="margin:0 0 ${i === lines.length - 1 ? 0 : 8}px;${SANS}font-size:15px;line-height:1.6;color:${L.body};">${esc(t)}</p>`).join('')
    + '</td></tr></table>';
}

const PREHEADER_FILL = '&#847;&zwnj;&nbsp;'.repeat(30);
const CSS = `:root{color-scheme:light dark;supported-color-schemes:light dark}
body{margin:0;padding:0;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}
@media (max-width:620px){.mb-wrap{width:100%!important}.mb-outer{padding:0 0 24px!important}.mb-frame{border-width:0 0 1px!important;border-radius:0!important}.mb-head,.mb-card{border-radius:0!important}.mb-head{padding:12px 28px 12px 8px!important}.mb-card{padding:28px 24px 32px!important}.mb-footband{padding:0!important}.mb-foot{padding:32px 24px 40px!important}.mb-h1{font-size:23px!important}.mb-dt,.mb-dd{display:block!important;width:auto!important}.mb-dt{padding:12px 0 0!important}.mb-dd{border-top:0!important;padding:0 0 12px!important}}
@media (prefers-color-scheme: dark){.mb-page{background:${D.page}!important}.mb-frame{background:${D.card}!important;border-color:${D.border}!important}.mb-head{background:${D.header}!important}.mb-card{background:${D.card}!important}.mb-heading{color:${D.heading}!important}.mb-body{color:${D.body}!important}.mb-muted{color:${D.muted}!important}.mb-kicker{color:${D.kicker}!important}.mb-quote{background:${D.quote}!important;border-left-color:${D.quoteRule}!important}.mb-rule{border-color:${D.rule}!important}.mb-logo{color:${D.logoAlt}!important}}`;

export function shell({ title, preheader, bodyHtml, why }) {
  const bar = (c) => `<td width="50%" height="4" bgcolor="${c}" style="background:${c};height:4px;line-height:4px;mso-line-height-rule:exactly;">&nbsp;</td>`;
  return `<!DOCTYPE html>
<html lang="en" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${esc(title)}</title>
<!--[if gte mso 9]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
<style>${CSS}</style>
</head>
<body class="mb-page" style="margin:0;padding:0;background:${L.page};">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;opacity:0;">${esc(preheader)}${PREHEADER_FILL}</div>
<table role="presentation" class="mb-page" width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="${L.page}" style="background:${L.page};">
<tr><td class="mb-outer" align="center" style="padding:32px 16px 40px;">
<table role="presentation" class="mb-wrap" width="600" border="0" cellpadding="0" cellspacing="0" style="width:600px;max-width:600px;">
<tr><td class="mb-frame" bgcolor="${L.card}" style="background:${L.card};border:1px solid ${L.border};border-radius:14px;">
<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">
<tr><td class="mb-head" style="background:${L.header};border-radius:13px 13px 0 0;padding:24px 40px 20px 20px;">
<img class="mb-logo" src="${LOGO_URL}" width="212" height="48" alt="Mayobe Bros" style="display:block;border:0;width:100%;max-width:212px;height:auto;${SANS}font-size:20px;line-height:1.2;font-weight:bold;color:${L.logoAlt};">
</td></tr>
<tr><td><table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0"><tr>${bar(L.barGreen)}${bar(L.barBlue)}</tr></table></td></tr>
<tr><td class="mb-card" bgcolor="${L.card}" style="background:${L.card};border-radius:0 0 13px 13px;padding:40px;word-break:break-word;">
${bodyHtml}
</td></tr>
</table>
</td></tr>
</table>
</td></tr>
<tr><td class="mb-footband" bgcolor="${L.footer}" align="center" style="background:${L.footer};border-top:1px solid ${L.footerRule};padding:0 16px;">
<table role="presentation" class="mb-wrap" width="600" border="0" cellpadding="0" cellspacing="0" style="width:600px;max-width:600px;">
<tr><td class="mb-foot" style="padding:36px 40px 44px;">
<p style="margin:0 0 6px;${SANS}font-size:20px;line-height:1.3;font-weight:800;letter-spacing:-0.2px;color:${L.wordmark};">Mayobe <span style="color:${L.footerAccent};">Bros</span> Admin</p>
<p style="margin:0;${SANS}font-size:14px;line-height:1.6;color:${L.footerText};">${esc(why)}</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}
