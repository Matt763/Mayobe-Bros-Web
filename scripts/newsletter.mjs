#!/usr/bin/env node
// Newsletter tools for the owner. Needs the Worker to be deployed (see worker/README.md).
//
//   node scripts/newsletter.mjs list [active|pending|unsubscribed|all] [--csv]   subscribers (default: active)
//   node scripts/newsletter.mjs count                                          totals, today's news units, posts still being sent
//   node scripts/newsletter.mjs remove <email> --yes                           delete one address with its tokens and send log (cannot be undone; refused without --yes)
//   node scripts/newsletter.mjs dry-run                                        what the next run would do; changes nothing, sends nothing
//   node scripts/newsletter.mjs send-now --yes                                 runs the morning job NOW instead of waiting for it: sends what dry-run lists (without --yes: only the dry run)
//   node scripts/newsletter.mjs seed                                           record every post now listed and not yet recorded (also this week's) as
//                                                                              already handled, so it is never emailed; sends nothing. Run seed, then
//                                                                              dry-run, right before setting NEWSLETTER_SEND to "true".
//   node scripts/newsletter.mjs announce solutions                             preview of the ONE email that says the past paper solutions are on the
//                                                                              site: what it would say and how many readers would get it; changes nothing
//   node scripts/newsletter.mjs announce solutions --yes                       queues that email. It can be queued once, ever; the next morning runs send it
//   node scripts/newsletter.mjs card                                           the holiday card of December 2026: who would still get it; changes nothing
//   node scripts/newsletter.mjs card --yes                                     sends that card NOW to every active reader who has not had it (the morning run does this by itself until 2 January 2027)
//
// Everything else is sent only by the Cron Trigger (six runs each morning). The admin token is read as in scripts/comments.mjs
// (ADMIN_TOKEN, or the git-ignored file ".admin-token").
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
const api = (process.env.MAYOBE_API || cfg.commentsApi || '').replace(/\/$/, '');
let token = process.env.ADMIN_TOKEN || '';
const tokenFile = process.env.ADMIN_TOKEN_FILE || path.join(ROOT, '.admin-token'); // (the override exists for the tests)
if (!token && fs.existsSync(tokenFile)) token = fs.readFileSync(tokenFile, 'utf8').trim();

const safe = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\p{Cf}]/gu, ' '); // addresses are typed by visitors: no terminal escape sequences reach the screen
const args = process.argv.slice(2);
const csv = args.includes('--csv');
const yes = args.includes('--yes');
const [cmd = 'list', ...rest] = args.filter((a) => a !== '--csv' && a !== '--yes');
if (api && !/^https:\/\//.test(api) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(api)) { console.error('The API address must start with https:// (the admin token would travel unprotected). http:// is allowed only for 127.0.0.1 or localhost.'); process.exit(1); }
if (!api) { console.error('No API address. Set "commentsApi" in site.config.json (or MAYOBE_API) after deploying the Worker.'); process.exit(1); }
if (!token) { console.error('No admin token. Set ADMIN_TOKEN, or save it in a file named .admin-token in the project root.'); process.exit(1); }

async function call(method, p, body) {
  const r = await fetch(`${api}/v1${p}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${r.status} ${safe(j.error || r.statusText)}`);
  return j;
}
const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
// what a batch email lists, from its key (results-digest-<time>, guides-digest-<time>)
const what = (slug) => (/^guides-digest-/.test(String(slug)) ? 'combination guides' : /^papers-digest-/.test(String(slug)) ? 'past papers pages' : 'results pages');
// the solutions announcement is one email too, but it lists no posts: its line is written out
const SOLUTIONS = 'solutions-digest-announcement';
const csvCell = (s) => { let v = safe(s); if (/^[=+\-@]/.test(v)) v = `'${v}`; return /[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v; }; // a spreadsheet must not run an address as a formula

function show(r) {
  console.log(`mode: ${safe(r.paused ? 'paused (NEWSLETTER_SEND is not "true")' : 'sending on')}`);
  console.log(`emails to send: ${(r.posts || []).map((p) => `${safe(p.slug)} (${safe(p.recipients)} recipients${p.slug === SOLUTIONS ? `, one email announcing ${safe(p.solutions)} past paper solutions, sent once` : p.posts ? (/^papers-digest-/.test(String(p.slug)) ? `, one email announcing past papers (${safe(p.posts)} year pages)` : `, one email listing ${safe(p.posts)} ${what(p.slug)}`) : ''})`).join(', ') || 'none'}`);
  console.log(`seeded: ${safe((r.seeded || []).length ? [].concat(r.seeded).join(', ') : 'none')}`);
  console.log(`too old, recorded and never emailed: ${safe((r.tooOld || []).join(', ') || 'none')}`);
  if (r.announcement?.waiting) console.log(`the solutions announcement is queued but waits: /data/solutions.json on the live site cannot be used (${safe(r.announcement.waiting)})`);
  if (r.stopped) console.log(`stopped: ${safe(r.stopped)}`);
}

const readersOf = (n) => `${safe(n)} ${Number(n) === 1 ? 'reader' : 'readers'}`;
function showAnnouncement(a) {
  console.log(`subject: ${safe(a.subject)}`);
  if (a.problem) console.log(`the email cannot be written now: /data/solutions.json on the live site cannot be used (${safe(a.problem)})`);
  else {
    const years = a.exams.flatMap((x) => Object.keys(x.years).map(Number));
    console.log(`it would say: ${safe(a.total)} solutions, ${Math.min(...years)} to ${Math.max(...years)} (live /data/solutions.json, dated ${safe(a.updated)})`);
    for (const x of a.exams) console.log(`  ${safe(x.exam).toUpperCase()} ${safe(x.solutions)}: ${Object.entries(x.years).sort((p, q) => q[0] - p[0]).map(([y, n]) => `${safe(y)} (${safe(n)})`).join(', ')}`);
  }
}

try {
  if (cmd === 'list') {
    const status = rest[0] || 'active';
    const subscribers = []; // pages of 500 until the end, so nothing is cut off
    for (;;) {
      const page = (await call('GET', `/admin/newsletter?status=${encodeURIComponent(status)}&limit=500&offset=${subscribers.length}`)).subscribers;
      subscribers.push(...page);
      if (page.length < 500) break;
    }
    if (csv) {
      console.log('id,email,status,created,confirmed,unsubscribed');
      for (const s of subscribers) console.log([s.id, s.email, s.status, day(s.created), day(s.confirmed), day(s.unsubscribed)].map(csvCell).join(','));
    } else {
      if (!subscribers.length) console.log(`No ${safe(status)} subscribers.`);
      for (const s of subscribers) console.log(`#${safe(s.id)}  [${safe(s.status)}]  ${safe(s.email)}  signed up ${day(s.created)}${s.confirmed ? `  confirmed ${day(s.confirmed)}` : ''}${s.unsubscribed ? `  left ${day(s.unsubscribed)}` : ''}`);
    }
  } else if (cmd === 'count') {
    const c = await call('GET', '/admin/newsletter/count');
    console.log(`active ${safe(c.active)}, waiting to confirm ${safe(c.pending)}, unsubscribed ${safe(c.unsubscribed)}`);
    console.log(`news mail units used today (UTC): ${safe(c.newsToday)} of ${safe(c.newsCap)} (article emails stop at ${safe(c.articleCap)}; the rest is kept for confirmations, welcomes and goodbyes)`);
    console.log(c.paused ? 'sending of new-article emails is paused (NEWSLETTER_SEND is not "true")' : 'sending of new-article emails is on');
    if (!c.queue.length) console.log('no article is being sent now');
    for (const q of c.queue) console.log(`being sent: ${safe(q.slug)}${q.slug === SOLUTIONS ? ' (one email announcing the past paper solutions, sent once)' : q.posts ? (/^papers-digest-/.test(String(q.slug)) ? ` (one email announcing past papers, ${safe(q.posts)} year pages)` : ` (one email listing ${safe(q.posts)} ${what(q.slug)})`) : ''}  sent ${safe(q.sent)}, still to send ${safe(q.left)}`);
  } else if (cmd === 'remove') {
    if (!rest[0]) throw new Error('Usage: remove <email> --yes');
    if (!yes) throw new Error(`Removing ${safe(rest[0])} cannot be undone. Run it again with --yes to confirm.`);
    const j = await call('POST', '/admin/newsletter/remove', { email: rest[0] });
    console.log(`removed ${safe(j.removed)}`);
  } else if (cmd === 'dry-run' || cmd === 'seed') {
    show(await call('POST', '/admin/newsletter/run', { mode: cmd === 'seed' ? 'seed' : 'dry' }));
  } else if (cmd === 'send-now') {
    show(await call('POST', '/admin/newsletter/run', yes ? { mode: 'send', confirm: 'send-now' } : { mode: 'dry' }));
    if (!yes) console.log('Nothing was sent. Add --yes to send this now.');
  } else if (cmd === 'announce') {
    if (rest[0] !== 'solutions') throw new Error('Usage: announce solutions [--yes]');
    if (yes) {
      const a = await call('POST', '/admin/newsletter/announce', { what: 'solutions' });
      showAnnouncement(a);
      console.log(`queued for ${readersOf(a.readers)}. The morning runs send it (07:00 to 07:50 in Tanzania, at most ${safe(a.articleCap)} article emails a day), one email to each reader, once.`);
      if (a.paused) console.log('sending is paused (NEWSLETTER_SEND is not "true"): nothing goes out until it is switched on');
    } else {
      const a = await call('GET', '/admin/newsletter/announce?what=solutions');
      console.log('Preview. Nothing was changed.');
      showAnnouncement(a);
      if (a.state === 'sent') console.log(`already finished on ${day(a.sentAt)}: it goes out only once`);
      else if (a.state === 'queued') console.log(`already queued on ${day(a.queuedAt)}: sent to ${readersOf(a.sent)}, still to send to ${readersOf(a.readers)}`);
      else console.log(`not queued yet. ${readersOf(a.readers)} would get it. To queue it (once, ever), run the same command with --yes.`);
      if (a.paused) console.log('sending is paused (NEWSLETTER_SEND is not "true")');
    }
  } else if (cmd === 'card') {
    const c = await call('GET', '/admin/newsletter/card');
    console.log(`subject: ${safe(c.subject)}\nfrom: ${safe(c.from)}`);
    console.log(`already sent to ${readersOf(c.sentTotal)}, still to send to ${readersOf(c.left)}`);
    if (c.problem) console.log(`it cannot be sent now: ${safe(c.problem)}`);
    if (!yes) console.log('Preview. Nothing was sent. To send it now, run the same command with --yes.');
    else {
      for (let left = c.left; left > 0;) { // a few readers per call
        const r = await call('POST', '/admin/newsletter/card', { what: 'holidays-2026' });
        console.log(`sent ${safe(r.sent)} now, ${safe(r.sentTotal)} in all, ${safe(r.left)} left${r.unsure ? `, ${safe(r.unsure)} without a clear answer (not repeated)` : ''}`);
        if (r.stopped) throw new Error(`stopped: ${safe(r.stopped)}`);
        if (r.left >= left) throw new Error('no progress; stopped');
        left = r.left;
      }
    }
  } else throw new Error(`Unknown command "${safe(cmd)}". Use: list, count, remove, dry-run, send-now, seed, announce, card.`);
} catch (err) {
  console.error(`✖ ${safe(err.message)}`);
  process.exit(1);
}
