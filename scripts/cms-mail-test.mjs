#!/usr/bin/env node
// Owner-run: sends ONE sample sign-in OTP email of the CMS to ONE address through the real Resend API, to look at it in
// Gmail, Outlook and Yahoo on a phone. The OTP in it is a made-up sample (it opens nothing).
//
//   RESEND_API_KEY=re_xxx node scripts/cms-mail-test.mjs <to> --yes [--kind otp|alert|notice]
//   node scripts/cms-mail-test.mjs <to> --dry        prints the subject and text part; needs no key, sends nothing
//
// Nothing is sent without --yes. The key comes only from the environment and is never printed; neither is Resend's reply.
// MAIL_FROM (environment, optional) defaults to the Worker's value. Uses the same sendMail as the Worker.
import { sendMail, codeEmail, alertEmail, noticeEmail } from '../cms-worker/src/mail.js';

const args = process.argv.slice(2);
const flags = args.filter((a) => a.startsWith('--'));
const rest = args.filter((a) => !a.startsWith('--'));
const kind = flags.includes('--kind') ? args[args.indexOf('--kind') + 1] : 'otp';
const to = rest.find((a) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(a));
if (!to) { console.error('Give the address to send to: node scripts/cms-mail-test.mjs <to> --yes'); process.exit(2); }

const at = Date.now();
const built = kind === 'alert' ? alertEmail({ name: 'Sample Person', device: 'Sample laptop', at })
  : kind === 'notice' ? noticeEmail({ kind: 'password', name: 'Sample Person', at })
    : codeEmail({ code: 'K7P3M', device: 'Sample laptop', at });

if (flags.includes('--dry')) {
  console.log(`Subject: ${built.subject}\n\n${built.text}`);
  process.exit(0);
}
if (!flags.includes('--yes')) {
  console.error(`Refusing to send. This would send a sample "${kind}" email to ${to} through Resend. Add --yes to do it.`);
  process.exit(2);
}
const env = { RESEND_API_KEY: process.env.RESEND_API_KEY || '', MAIL_FROM: process.env.MAIL_FROM || 'Mayobe Bros Admin <admin@mayobebros.com>' };
const r = await sendMail(env, { to, subject: built.subject, text: built.text, html: built.html });
console.log(r.ok ? `sent: kind=${kind}. Look in the inbox (and the spam folder).` : `not sent: ${r.code}. E_NOT_CONFIGURED = no or wrong key; E_SENDER_NOT_VERIFIED = the key cannot send from this address; E_RATE_LIMIT_EXCEEDED = try later.`);
process.exitCode = r.ok ? 0 : 1;
