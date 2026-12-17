// The Stats documentation (Stats phase, Task D2) must stay TRUE to the code: CLAUDE.md names every setting the stats code reads,
// the owner checklist lists every stats migration and keeps the deploy order (migrations, then secrets, then deploys, then the
// site), the rollback sentence is there, and no real key, id or address is written in any of these files.
//   node --no-warnings --test scripts/tests/stats-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const exists = (f) => fs.existsSync(path.join(ROOT, f));

const CHECKLIST = 'docs/superpowers/plans/2026-12-14-stats-go-live-checklist.md';
const OLD_CHECKLIST = 'docs/superpowers/plans/2026-12-09-owner-go-live-checklist.md';
const SPEC = 'docs/superpowers/specs/2026-12-08-admin-cms-app-design.md';

// A section of a markdown file: from the heading that starts with `start` to the next heading of the same level (or the end).
function section(text, start, level = 2) {
  const mark = '#'.repeat(level) + ' ';
  const i = text.split('\n').findIndex((l) => l.startsWith(mark + start));
  if (i < 0) return '';
  const lines = text.split('\n').slice(i);
  const out = [lines[0]];
  for (const l of lines.slice(1)) {
    if (l.startsWith(mark)) break;
    out.push(l);
  }
  return out.join('\n');
}
const claude = () => section(read('CLAUDE.md'), "Stats: the visit counter and the app's Stats screens");
const cmsReadme = () => section(read('cms-worker/README.md'), 'Stats');
const workerReadme = () => section(read('worker/README.md'), 'Stats');
const checklist = () => (exists(CHECKLIST) ? read(CHECKLIST) : '');

// every `env.NAME` / `env?.NAME` the stats code reads
function envNames(files) {
  const names = new Set();
  for (const f of files) for (const m of read(f).matchAll(/\benv\??\.([A-Z][A-Z0-9_]+)\b/g)) names.add(m[1]);
  return [...names].sort();
}
const statsFiles = () => fs.readdirSync(path.join(ROOT, 'cms-worker/src/stats')).filter((f) => f.endsWith('.js')).map((f) => `cms-worker/src/stats/${f}`);
const SERVER_FILES = () => [...statsFiles(), 'cms-worker/src/index.js'];
const COUNTER_FILES = ['worker/src/hit.js', 'worker/src/stats.js'];
// names only tests and the dev server put on env (fakes), or bindings of the platform
const HOOKS = new Set(['CLOUDFLARE', 'GOOGLE', 'GITHUB', 'STATS_SUBREQ', 'CF_TIMEOUT_MS', 'DB', 'MEDIA']);

const stripTicks = (s) => s.replace(/`/g, '');
const hasTicked = (text, name) => text.includes('`' + name + '`');
const commas = (n) => Number(n).toLocaleString('en-US');

test('CLAUDE.md has the Stats section', () => {
  const s = claude();
  assert.ok(s.length > 4000, 'section "Stats: the visit counter and the app\'s Stats screens" is missing or too short');
});

test('CLAUDE.md names every env var, secret and binding the stats code reads', () => {
  const s = claude();
  const names = envNames([...SERVER_FILES(), ...COUNTER_FILES]);
  assert.ok(names.length >= 15, `only ${names.length} names found: the scan is broken`);
  const missing = names.filter((n) => !hasTicked(s, n));
  assert.deepEqual(missing, [], `not named in backticks in the CLAUDE.md Stats section: ${missing.join(', ')}`);
});

test('the cms-worker README Stats section lists every setting the stats code reads (tests-only fakes excepted)', () => {
  const s = cmsReadme();
  assert.ok(s.length > 2500, 'cms-worker/README.md has no "## Stats" section');
  const names = envNames(statsFiles()).filter((n) => !HOOKS.has(n));
  assert.ok(names.includes('CF_API_TOKEN') && names.includes('ENGAGE_ADMIN_TOKEN') && names.includes('GOOGLE_SA_KEY'));
  const missing = names.filter((n) => !hasTicked(s, n));
  assert.deepEqual(missing, [], `not in the README Stats section: ${missing.join(', ')}`);
});

test('the worker README Stats section names the binding, the route and its migration', () => {
  const s = workerReadme();
  assert.ok(s.length > 1500, 'worker/README.md has no "## Stats" section');
  for (const n of envNames(['worker/src/hit.js']).filter((x) => x !== 'DB')) assert.ok(hasTicked(s, n), `${n} missing`);
  assert.ok(s.includes('/v1/hit') && s.includes('/v1/admin/stats-day'));
  for (const m of fs.readdirSync(path.join(ROOT, 'worker/migrations')).filter((f) => /stats/.test(f))) assert.ok(s.includes(m), `${m} missing`);
});

test('every stats migration is named in the checklist, the README and CLAUDE.md', () => {
  const migs = fs.readdirSync(path.join(ROOT, 'cms-worker/migrations')).filter((f) => /^(001[4-7]|0022)_.*\.sql$/.test(f));
  assert.ok(migs.length >= 5, "expected 0014 to 0017 and 0022");
  for (const m of migs) {
    assert.ok(checklist().includes(m), `checklist misses ${m}`);
    assert.ok(cmsReadme().includes(m), `cms-worker README Stats section misses ${m}`);
    assert.ok(claude().includes(m.slice(0, 4)), `CLAUDE.md misses migration ${m.slice(0, 4)}`);
  }
  const eng = fs.readdirSync(path.join(ROOT, 'worker/migrations')).filter((f) => /stats/.test(f));
  assert.ok(eng.length >= 1);
  for (const m of eng) assert.ok(checklist().includes(m), `checklist misses ${m}`);
});

test('CLAUDE.md names every stats table and every cron job', () => {
  const s = claude();
  const tables = new Set();
  for (const f of fs.readdirSync(path.join(ROOT, 'cms-worker/migrations')).filter((x) => /^(001[4-7]|0022)_/.test(x))) {
    for (const m of read(`cms-worker/migrations/${f}`).matchAll(/CREATE TABLE IF NOT EXISTS (st_[a-z_]+)/g)) tables.add(m[1]);
  }
  assert.ok(tables.size >= 15, `only ${tables.size} tables found`);
  for (const t of tables) assert.ok(hasTicked(s, t), `table ${t} not named`);
  const jobs = new Set([...read('cms-worker/src/stats/cron.js').matchAll(/\bname: '([a-z_]+)'/g)].map((m) => m[1]));
  for (const m of read('cms-worker/src/stats/rollup.js').matchAll(/\bname: '([a-z_]+)'/g)) jobs.add(m[1]);
  assert.ok(jobs.size >= 6, `only ${jobs.size} jobs found`);
  for (const j of jobs) assert.ok(hasTicked(s, j), `cron job ${j} not named`);
});

test('the numbers written in CLAUDE.md are the numbers in the code', () => {
  const s = stripTicks(claude());
  const num = (file, name) => {
    const m = read(file).match(new RegExp(`export const ${name} = ([0-9_]+)`));
    assert.ok(m, `${name} not found in ${file}`);
    return Number(m[1].replace(/_/g, ''));
  };
  const pairs = [
    ['cms-worker/src/stats/routes.js', 'MAX_ROWS_READ'],
    ['cms-worker/src/stats/cf.js', 'SUBREQUEST_MAX'],
    ['cms-worker/src/stats/rollup.js', 'CAP_PER_GROUP'],
    ['cms-worker/src/stats/rollup.js', 'PATH_KEEP'],
    ['cms-worker/src/stats/rollup.js', 'MAX_DAYS_PER_RUN'],
    ['cms-worker/src/stats/guard.js', 'MAX_COMMITS_PER_DAY'],
    ['cms-worker/src/stats/guard.js', 'DEFAULT_SHARE'],
    ['cms-worker/src/stats/guard.js', 'ACCOUNT_OFF'],
    ['cms-worker/src/stats/gsc.js', 'INSPECT_MAX'],
    ['cms-worker/src/stats/gsc.js', 'KEEP_MONTHS'],
    ['worker/src/hit.js', 'BODY_MAX'],
    ['worker/src/hit.js', 'FLOOD_MAX'],
  ];
  for (const [f, n] of pairs) {
    const v = num(f, n);
    assert.ok(s.includes(commas(v)) || new RegExp(`\\b${v}\\b`).test(s), `${n} = ${v} (${f}) is not written in CLAUDE.md`);
  }
  // the size limits of js/stats.js that stats-client.test.mjs pins
  const t = read('scripts/tests/stats-client.test.mjs');
  assert.ok(/gz < 3072/.test(t) && /byteLength\(SRC\) < 7168/.test(t), 'the limits changed in stats-client.test.mjs: update the docs');
  assert.ok(s.includes('7,168') && s.includes('3,072'));
});

test('the rollback and the never-edit rule are written down', () => {
  const c = claude();
  assert.match(c, /never edit `content\/stats-rate\.json` by hand except to roll back/i);
  const k = checklist();
  assert.ok(k.includes('content/stats-rate.json') && k.includes('"rate": 0'), 'rollback with rate 0 missing from the checklist');
  assert.ok(/stats\.enabled/.test(k) && /false/.test(section(k, 'Rollback')), 'the full rollback (stats.enabled false) is missing');
  assert.ok(/00:00 UTC/.test(section(k, 'Rollback')), 'the checklist must say the guard undoes a hand-set rate at the next 00:00 UTC');
});

test('the checklist keeps the deploy order: migrations, secrets, deploys, then the site', () => {
  const k = checklist();
  assert.ok(k.length > 6000, `checklist missing or too short (${CHECKLIST})`);
  const at = (needle) => {
    const i = k.indexOf(needle);
    assert.ok(i >= 0, `checklist lacks: ${needle}`);
    return i;
  };
  const engMig = at('cd worker && npx wrangler d1 migrations apply mayobe-engage --remote');
  const engDeploy = at('cd worker && npx wrangler deploy');
  const cmsMig = at('cd cms-worker && npx wrangler d1 migrations apply mayobe-cms --remote');
  const cmsDeploy = at('cd cms-worker && npx wrangler deploy');
  const site = at('"enabled": true');
  assert.ok(engMig < engDeploy, 'engage migration must come before the engage deploy');
  assert.ok(engDeploy < cmsMig, 'the engage Worker is deployed before the CMS migrations');
  const secrets = [...k.matchAll(/wrangler secret put ([A-Z_]+)/g)];
  const names = new Set(secrets.map((m) => m[1]));
  for (const n of ['CF_API_TOKEN', 'ENGAGE_ADMIN_TOKEN', 'GOOGLE_SA_KEY', 'GOOGLE_GSC_CLIENT', 'GOOGLE_GSC_SECRET', 'GOOGLE_GSC_REFRESH']) assert.ok(names.has(n), `no "wrangler secret put ${n}"`);
  for (const m of secrets) assert.ok(m.index > cmsMig, `secret ${m[1]} is set before the CMS migrations`);
  // the two secrets the counter itself needs come before the first CMS deploy (the Search Console ones may follow it)
  for (const n of ['CF_API_TOKEN', 'ENGAGE_ADMIN_TOKEN']) {
    const first = secrets.find((m) => m[1] === n);
    assert.ok(first && first.index < cmsDeploy, `${n} must be set before the CMS deploy`);
  }
  assert.ok(k.indexOf('CF_ACCOUNT_ID') < cmsMig, 'the account id is put into wrangler.jsonc before the CMS steps');
  assert.ok(cmsMig < cmsDeploy && cmsDeploy < site, 'the CMS deploy comes before the site step');
  // the migrations are named in number order
  const order = ['0014_stats.sql', '0015_published_author.sql', '0016_stats_external.sql', '0017_stats_cwa.sql'].map((m) => k.indexOf(m, cmsMig));
  assert.ok(order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1])), 'migrations 0014 to 0017 must be listed in order after the CMS migration command');
  assert.ok(k.indexOf('git status', site) > site, 'after the site build the checklist must say to read git status');
  assert.ok(/Mayobe AI/.test(k), 'the stray css/Mayobe AI file must be mentioned');
  assert.ok(/NODE_OPTIONS=--dns-result-order=ipv4first/.test(k));
});

test('the checklist covers the owner-only steps, each with a check', () => {
  const k = checklist();
  const must = [
    'Personal Data Protection Act', 'consent', 'Account Analytics', 'Web Analytics', 'rate limiting', 'git status', 'git add',
    'google-gsc-auth.mjs', 'In production', 'EXPLAIN', 'rows_budget', 'AdSense', 'Data quality', 'Visits seen by Cloudflare',
    'LCP', 'FILL-IN', '#stats-off', 'wrangler d1 execute',
  ];
  for (const m of must) assert.ok(k.includes(m), `checklist lacks "${m}"`);
  assert.ok((k.match(/You should see:/g) || []).length >= 15, 'every step needs a "You should see:" line');
  assert.match(k, /nobody has run these steps/i, 'the checklist must say the steps have not been run');
  for (const line of k.split('\n').filter((l) => /git add -A/.test(l))) assert.ok(/\b(not|never)\b/i.test(line), 'the checklist must not tell the owner to git add -A');
});

test('the older owner checklist links to the Stats checklist', () => {
  assert.ok(read(OLD_CHECKLIST).includes('2026-12-14-stats-go-live-checklist.md'));
});

test('the spec records the Stats rulings under section 9', () => {
  const spec = read(SPEC);
  const i = spec.indexOf('## 9. Stats');
  const j = spec.indexOf('## 10. Security checklist');
  assert.ok(i >= 0 && j > i);
  const s9 = spec.slice(i, j);
  assert.ok(s9.includes('2026-12-14'), 'dated note missing');
  for (const w of ['00:00 UTC', 'published_author_id', 'network', 'service account', 'URL Inspection', 'UTC', 'Pacific']) assert.ok(s9.includes(w), `spec note lacks "${w}"`);
});

test('no real key, token, account id or address is written in these docs', () => {
  const spec = read(SPEC);
  const s9 = spec.slice(spec.indexOf('## 9. Stats'), spec.indexOf('## 10. Security checklist'));
  const texts = [[CHECKLIST, checklist()], ['cms-worker/README.md (Stats)', cmsReadme()], ['worker/README.md (Stats)', workerReadme()], ['spec section 9', s9], ['CLAUDE.md (Stats section)', claude()]];
  for (const [f, t] of texts) {
    assert.ok(!/\b[0-9a-f]{32}\b/.test(t), `${f}: a 32-character hex value (an account id or site tag)`);
    assert.ok(!/-----BEGIN [A-Z ]*PRIVATE KEY/.test(t), `${f}: a private key`);
    assert.ok(!/\b(whsec_|ya29\.|re_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{16,})/.test(t), `${f}: a token`);
    assert.ok(!/\b1\/\/0[A-Za-z0-9_-]{20,}/.test(t), `${f}: a Google refresh token`);
    assert.ok(!/(?<![\w/.-])[A-Za-z0-9_]{40,}(?![\w/.-])/.test(t), `${f}: a long key-like string`);
    for (const m of t.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[a-z]{2,})/g)) {
      assert.ok(/^(example\.com|dev\.local|your-project\.iam\.gserviceaccount\.com)$/.test(m[1]) || /mayobebros\.com$/.test(m[1]) && /^(admin|info|support)@/.test(m[0]), `${f}: an address: ${m[0]}`);
    }
  }
});

// ---------------- fix round 1: commands, numbers and promises are checked against the code ----------------

const DOCS_WITH_COMMANDS = () => [[CHECKLIST, checklist()], ['cms-worker/README.md', cmsReadme()], ['CLAUDE.md', claude()]];

test('every "cd X && npx wrangler" command uses the directory of its own database or Worker', () => {
  let seen = 0;
  for (const [f, t] of DOCS_WITH_COMMANDS()) {
    for (const m of t.matchAll(/cd (worker|cms-worker) && npx wrangler ([^\n`]*)/g)) {
      seen += 1;
      const [, dir, rest] = m;
      if (/mayobe-engage/.test(rest)) assert.equal(dir, 'worker', `${f}: engage database run from ${dir}: ${m[0]}`);
      if (/mayobe-cms/.test(rest)) assert.equal(dir, 'cms-worker', `${f}: cms database run from ${dir}: ${m[0]}`);
      if (/secret put (CF_API_TOKEN|ENGAGE_ADMIN_TOKEN|GOOGLE_[A-Z_]+)/.test(rest)) assert.equal(dir, 'cms-worker', `${f}: CMS secret set from ${dir}: ${m[0]}`);
      if (/secret put ADMIN_TOKEN/.test(rest)) assert.equal(dir, 'worker', `${f}: engage secret set from ${dir}`);
    }
  }
  assert.ok(seen >= 6, `only ${seen} commands found`);
});

test('every secret put in the checklist sits in a step that works in cms-worker, never in worker', () => {
  const blocks = checklist().split(/\n(?=\d+\. )/);
  let n = 0;
  for (const b of blocks) {
    if (!/wrangler secret put/.test(b)) continue;
    n += 1;
    assert.ok(/cms-worker/.test(b), `a secret is set in a step that never names cms-worker: ${b.slice(0, 60)}`);
    assert.ok(!/cd worker\b(?!-)/.test(b), 'a CMS secret is set from the worker folder');
  }
  assert.ok(n >= 2);
});

test('the cron written in the docs is the cron in wrangler.jsonc', () => {
  const m = read('cms-worker/wrangler.jsonc').match(/"crons":\s*\["([^"]+)"\]/);
  assert.ok(m, 'no cron in cms-worker/wrangler.jsonc');
  for (const [f, t] of DOCS_WITH_COMMANDS()) {
    assert.ok(t.includes(m[1]), `${f} does not name the cron ${m[1]}`);
    for (const x of t.matchAll(/`(\*\/\d+ \* \* \* \*)`/g)) assert.equal(x[1], m[1], `${f}: another cron string`);
  }
});

test('the rate-limit rule numbers are the same in the checklist, the extension prompt and the hit route comment', () => {
  const WAF = { requests: 40, seconds: 10 }; // the rule made on 2026-12-13; the one place the number is decided
  const m = read('worker/src/hit.js').match(/(\d+) requests per (\d+) seconds per IP/);
  assert.ok(m, 'hit.js comment lost the rule');
  assert.deepEqual([Number(m[1]), Number(m[2])], [WAF.requests, WAF.seconds]);
  const c = section(checklist(), 'B. Cloudflare');
  const n = c.match(/(\d+) requests per (\d+) seconds per IP/);
  assert.ok(n, 'checklist step 8 lost the rule');
  assert.deepEqual([Number(n[1]), Number(n[2])], [WAF.requests, WAF.seconds]);
  assert.ok(/Stats hit flood brake/.test(c) && /If it is there/.test(c), 'step 8 must say to check for the existing rule first');
  if (exists('docs/stats-connections-extension-prompt.md')) assert.ok(new RegExp(`Requests: ${WAF.requests}\\. Period: ${WAF.seconds} seconds`).test(read('docs/stats-connections-extension-prompt.md')));
});

test('the status codes the checklist expects from curl are the codes of the real routes', () => {
  const hitStatus = read('worker/src/hit.js').match(/new Response\(null, \{ status: (\d+)/)[1];
  const adminStatus = read('worker/src/index.js').match(/fail\('Unauthorized\.', (\d+)/)[1];
  let checked = 0;
  for (const m of checklist().matchAll(/curl [^\n]*?(\/v1\/hit|\/v1\/admin\/stats-day)[^\n]*\n\s*You should see: `(\d{3})`/g)) {
    checked += 1;
    assert.equal(m[2], m[1] === '/v1/hit' ? hitStatus : adminStatus, `curl of ${m[1]} expects ${m[2]}`);
  }
  assert.equal(checked, 2, 'both curl checks must be found');
});

test('retention and timing claims in CLAUDE.md follow the code constants', () => {
  const s = stripTicks(claude());
  const num = (file, name) => Number(read(file).match(new RegExp(`export const ${name} = ([0-9_]+)`))[1].replace(/_/g, ''));
  assert.ok(s.includes(`older than ${num('cms-worker/src/stats/rollup.js', 'LOST_AFTER_DAYS')} days`), 'LOST_AFTER_DAYS');
  assert.ok(s.includes(`${num('cms-worker/src/stats/rollup.js', 'GIVE_UP_TRIES')} failed attempts`), 'GIVE_UP_TRIES');
  assert.ok(s.includes(`${num('cms-worker/src/stats/rollup.js', 'MAX_DAYS_PER_RUN')} days a run`), 'MAX_DAYS_PER_RUN');
  assert.ok(s.includes(`from 0${num('cms-worker/src/stats/cron.js', 'ENGAGE_FROM_HOUR')}:00`), 'ENGAGE_FROM_HOUR');
  assert.ok(s.includes(`${num('cms-worker/src/stats/cwa.js', 'BACKFILL_DAYS')} days back`), 'BACKFILL_DAYS');
  assert.ok(s.includes(`${num('cms-worker/src/stats/gsc.js', 'KEEP_MONTHS')} months kept`), 'KEEP_MONTHS');
  assert.equal(Number(read('js/stats.js').match(/AGE = (\d+)/)[1]) / 60000, 10, 'js/stats.js re-reads the rate when 10 minutes old');
  assert.ok(/10 minutes old|cached 10 minutes/.test(s));
});

test('the rollback is safe to follow: UTC date, a build check, no force push, and the full stop is complete', () => {
  const r = section(checklist(), 'Rollback');
  assert.ok(/date -u \+%F/.test(r) && /UTC \(the date in London\)/.test(r), 'the set date must be the UTC date');
  assert.ok(/node scripts\/build\.mjs --check/.test(r), 'build --check before the push');
  assert.ok(/git pull --rebase/.test(r) && /never force-push/i.test(r));
  assert.ok(/analytics_engine_datasets/.test(r) && /cd worker && npx wrangler deploy/.test(r), 'stopping the Worker writing');
  assert.ok(/rate to 0 \(above\) AND/.test(r.replace(/\n\s*/g, ' ')), 'the full stop needs rate 0 AND enabled false');
  assert.ok(/date in UTC/.test(claude()) && /analytics_engine_datasets/.test(claude()));
  // the claims behind it
  assert.ok(!/stats-rate|stats\.json/.test(read('worker/src/hit.js').replace(/\/\/[^\n]*/g, '')), 'the route reads no rate file');
  assert.ok(read('scripts/build.mjs').includes("emit('data/stats.json', JSON.stringify({ rate: STATS.rate"), 'stats.json carries the rate file value');
  assert.ok(/analytics_engine_datasets/.test(read('worker/wrangler.jsonc')) && /!env\.STATS/.test(read('worker/src/hit.js')));
});

test('the checklist is consistent with itself and with the older checklist, and old promises are gone', () => {
  const k = checklist();
  assert.ok(/appears at the first write/.test(k) && !/appears only after the first counted visit/.test(k));
  assert.ok(k.indexOf('private window') > 0 && k.indexOf('private window') < k.indexOf('#stats-off'), 'the counted visit comes before the opt-out');
  assert.ok(!/twice without harm/.test(k), '0015 is not safe to run twice');
  assert.ok(!/No longer needed/.test(k), 'an internal note is left in the checklist');
  assert.ok(/Ctrl\+C/.test(k) && /never use `< \.admin-token`/.test(k) && /type `y`/.test(k));
  assert.ok(!/all safe to run twice/.test(cmsReadme()), 'README: 0015 cannot be repeated');
  assert.ok(/0015[^\n]*duplicate column/.test(cmsReadme()) && /duplicate column/.test(k));
  assert.ok(/worktree-admin-cms/.test(k) && /already applied/.test(k) && /recorded `failed`/.test(k));
  const old = read(OLD_CHECKLIST);
  assert.ok(/0014. to .0017/.test(old) && /recorded .failed./.test(old), 'the older checklist must tell about 0014 to 0017 and the failed jobs before the secrets');
  assert.ok(!/until the Stats phase/.test(read('CLAUDE.md')), 'CLAUDE.md still says the Search Console line is unknown until the Stats phase');
  assert.ok(/rows_read/.test(k) && /tested on made-up data only/.test(k) && !/the first reads almost nothing/.test(k));
  assert.ok(!/`data\/stats\.json`, the two policy pages/.test(k), 'data/stats.json is not a tracked file');
  assert.ok(/git pull --rebase/.test(k.split('## Rollback')[0]), 'step 19 needs the rejected-push advice');
});

test('the CMS Worker sends with Resend: no EMAIL binding anywhere, RESEND_API_KEY in the settings lists', () => {
  assert.doesNotMatch(read('cms-worker/wrangler.jsonc'), /send_email|"EMAIL"|env\.EMAIL/);
  assert.doesNotMatch(read('cms-worker/src/mail.js'), /env\.EMAIL/);
  assert.ok(hasTicked(claude(), 'RESEND_API_KEY'), 'CLAUDE.md Stats settings list misses RESEND_API_KEY');
  assert.ok(!hasTicked(claude(), 'EMAIL'), 'CLAUDE.md Stats settings list still names the EMAIL binding');
  assert.ok(hasTicked(cmsReadme(), 'RESEND_API_KEY') || read('cms-worker/README.md').includes('RESEND_API_KEY'));
  assert.match(read(OLD_CHECKLIST), /RESEND_API_KEY/);
});
