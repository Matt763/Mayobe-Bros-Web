// CMS Worker: GET /v1/site/settings and PUT /v1/site/settings/:group change the allowed parts of site.config.json in ONE
// guarded commit, with the group's own rules, roles, revision check and (for the switches) a fresh authenticator OTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { GROUPS, checkGroup, SETTING_KEYS } from '../../cms-worker/src/settings-schema.js';
import { keySpan, setKeys } from '../../cms-worker/src/guards.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const CONFIG = `{
  "name": "Mayobe Bros",
  "slogan": "Clear, honest guides on education, jobs, money and technology for readers.",
  "title": "Mayobe Bros: Plain-English guides for readers in Tanzania",
  "description": "Plain-English guides on student loans, careers, small business, technology and daily life in Tanzania.",
  "keywords": "Tanzania, education, careers",
  "heroBadge": "Knowledge & Insights",
  "footerText": "Clear, honest guides on education, jobs, money and technology for readers in Tanzania.",
  "footerCopyright": "",
  "authors": [
    { "name": "Mclean Mbaga", "slug": "mclean-mbaga", "role": "Writer", "bio": "x" }
  ],
  "homeRecentCount": 6,
  "contact": {
    "general": "info@mayobebros.com",
    "support": "support@mayobebros.com",
    "executive": "mclean@mayobebros.com",
    "formAction": ""
  },
  "newsletterAction": "api",
  "social": {
    "facebook": "",
    "twitter": "",
    "instagram": "",
    "linkedin": "",
    "whatsapp": "https://whatsapp.com/channel/abc"
  },
  "commentsApi": "https://comments.example.com",
  "stats": { "enabled": false, "consent": "none", "budget": 50000 },
  "maintenance": { "enabled": false, "scope": "site", "pages": [], "title": "We are making the site better", "message": "Mayobe Bros is being updated. The articles will be back in a few minutes.", "eta": "" },
  "adsense": { "client": "ca-pub-1", "autoAds": false },
  "homePaths": [
    {
      "title": "For students",
      "kicker": "Start here",
      "sub": "From paying for university to studying well.",
      "category": "educational",
      "posts": ["one", "two", "three"]
    }
  ]
}
`;

function setup() {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', CONFIG],
    ['content/posts/one.md', '---\ntitle: One\n---\nx'],
    ['content/posts/two.md', '---\ntitle: Two\n---\nx'],
    ['content/posts/three.md', '---\ntitle: Three\n---\nx'],
    ['data/search.json', '[]'],
  ]);
  const fake = new FakeGitHub({ files });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  return { env, fake };
}
async function member(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY }, { ip: '203.0.113.7' });
  assert.equal(r.status, 200);
  const slug = name.toLowerCase().replace(/[^a-z]+/g, '-');
  const profile = JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'x'.repeat(160) });
  await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = 1, profile_json = ? WHERE id = ?').bind(await seal(newTotpSecret(), env.TOTP_KEY), profile, r.json.me.id).run();
  return { id: r.json.me.id, token: r.json.token };
}
async function stepUp(env, who) {
  const s = await env.DB.prepare('SELECT id FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1').bind(who.id).first();
  await env.DB.prepare('INSERT INTO step_up (session_id, at) VALUES (?1, ?2) ON CONFLICT(session_id) DO UPDATE SET at = excluded.at').bind(s.id, Date.now()).run();
}
const get = (env, who) => call(env, 'GET', '/v1/site/settings', { token: who.token });
const put = (env, who, group, values, rev) => call(env, 'PUT', `/v1/site/settings/${group}`, { token: who.token, body: { values, rev } });
const text = (fake) => fake.files.get('site.config.json');
const changedLines = (a, b) => {
  const x = a.split('\n');
  return b.split('\n').filter((l, i) => l !== x[i]);
};

test('settings: an admin sees three groups, the owner four and the ads manager, a publisher none', async () => {
  const { env } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  let r = await get(env, admin);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json.groups).sort(), ['categories', 'construction', 'contact', 'details', 'home']); // categories: scripts/tests/cms-categories.test.mjs
  assert.equal(r.json.groups.details.values.heroBadge, 'Knowledge & Insights');
  assert.equal(r.json.options.posts.length, 3);
  assert.deepEqual(r.json.options.categories, [{ slug: 'educational', name: 'Education' }]);
  r = await get(env, owner);
  assert.deepEqual(Object.keys(r.json.groups).sort(), ['ads', 'categories', 'construction', 'contact', 'details', 'home', 'switches']); // ads: scripts/tests/cms-ads.test.mjs
  r = await get(env, pub);
  assert.equal(r.status, 403);
  assert.equal((await call(env, 'GET', '/v1/site/settings', {})).status, 401);
});

test('settings: a details change is ONE commit that moves only that line; the same values again change nothing', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const g = (await get(env, admin)).json.groups.details;
  const before = fake.commits.length;
  let r = await put(env, admin, 'details', { ...g.values, slogan: 'Plain guides for readers in Tanzania, checked against official sources.' }, g.rev);
  assert.equal(r.status, 200);
  assert.equal(r.json.state, 'published');
  assert.match(r.json.commit, /^[0-9a-f]{40}$/);
  assert.equal(fake.commits.length, before + 1);
  assert.deepEqual(changedLines(CONFIG, text(fake)), ['  "slogan": "Plain guides for readers in Tanzania, checked against official sources.",']);
  const row = await env.DB.prepare("SELECT detail_json FROM audit WHERE action = 'site.settings'").first();
  assert.deepEqual(JSON.parse(row.detail_json).keys, ['slogan']);

  const g2 = (await get(env, admin)).json.groups.details;
  r = await put(env, admin, 'details', g2.values, g2.rev);
  assert.deepEqual(r.json, { state: 'unchanged', group: 'details' });
  assert.equal(fake.commits.length, before + 1);
});

test('settings: a stale revision is a conflict with the live values, and writes nothing', async () => {
  const { env, fake } = setup();
  const a = await member(env, 'a@example.com', 'Ada Admin', 'admin');
  const b = await member(env, 'b@example.com', 'Bo Admin', 'admin');
  const g = (await get(env, a)).json.groups.details;
  await put(env, b, 'details', { ...g.values, heroBadge: 'Knowledge and Insights' }, g.rev);
  const commits = fake.commits.length;
  const r = await put(env, a, 'details', { ...g.values, slogan: 'Another slogan that is long enough to pass the checks.' }, g.rev);
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'live_changed');
  assert.equal(r.json.live.heroBadge, 'Knowledge and Insights');
  assert.equal(fake.commits.length, commits);
});

test('settings: bad values answer 422 with field messages and write nothing', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const g = (await get(env, admin)).json.groups.details;
  const commits = fake.commits.length;
  let r = await put(env, admin, 'details', { ...g.values, slogan: 'short', title: '<b>Home</b> page of the site is here', description: 'x'.repeat(300) }, g.rev);
  assert.equal(r.status, 422);
  assert.ok(r.json.fields.slogan && r.json.fields.title && r.json.fields.description);
  const c = (await get(env, admin)).json.groups.contact;
  r = await put(env, admin, 'contact', { social: { ...c.values.social, facebook: 'https://evil.example.com/x', twitter: 'http://x.com/a' }, contact: { ...c.values.contact, general: 'not an email' } }, c.rev);
  assert.equal(r.status, 422);
  assert.ok(r.json.fields['social.facebook'] && r.json.fields['social.twitter'] && r.json.fields['contact.general']);
  assert.equal(fake.commits.length, commits);
  assert.equal(text(fake), CONFIG);
});

test('settings: social links and contact emails keep keys the form does not know (formAction, whatsapp)', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const c = (await get(env, admin)).json.groups.contact;
  const r = await put(env, admin, 'contact', {
    social: { facebook: 'https://www.facebook.com/mayobebros' },
    contact: { support: 'help@mayobebros.com' },
  }, c.rev);
  assert.equal(r.status, 200);
  const cfg = JSON.parse(text(fake));
  assert.equal(cfg.social.facebook, 'https://www.facebook.com/mayobebros');
  assert.equal(cfg.social.whatsapp, 'https://whatsapp.com/channel/abc');
  assert.equal(cfg.contact.support, 'help@mayobebros.com');
  assert.equal(cfg.contact.formAction, '');
  assert.equal(cfg.contact.general, 'info@mayobebros.com');
  assert.equal(changedLines(CONFIG, text(fake)).length, 2);
});

test('settings: home picks need real posts and categories; a valid change keeps the file layout', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const g = (await get(env, admin)).json.groups.home;
  const path = g.values.homePaths[0];
  let r = await put(env, admin, 'home', { homeRecentCount: 6, homePaths: [{ ...path, posts: ['one', 'two', 'missing'] }] }, g.rev);
  assert.equal(r.status, 422);
  assert.ok(r.json.fields['homePaths.0.posts']);
  r = await put(env, admin, 'home', { homeRecentCount: 20, homePaths: [path] }, g.rev);
  assert.equal(r.status, 422);
  assert.ok(r.json.fields.homeRecentCount);
  r = await put(env, admin, 'home', { homeRecentCount: 8, homePaths: [{ ...path, posts: ['three', 'one'] }] }, g.rev);
  assert.equal(r.status, 200);
  const cfg = JSON.parse(text(fake));
  assert.equal(cfg.homeRecentCount, 8);
  assert.deepEqual(cfg.homePaths[0].posts, ['three', 'one']);
  assert.ok(text(fake).startsWith(CONFIG.slice(0, CONFIG.indexOf('"homeRecentCount"'))));
});

test('settings: the switches are the owner\'s, and need a fresh authenticator OTP in the session', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const g = (await get(env, owner)).json.groups.switches;
  const next = { newsletterAction: '', stats: { enabled: true, consent: 'accept', budget: 40000 } };
  let r = await put(env, admin, 'switches', next, g.rev);
  assert.equal(r.status, 403);
  r = await put(env, owner, 'switches', next, g.rev);
  assert.equal(r.status, 403);
  assert.equal(r.json.error, 'step_up_required');
  assert.equal(text(fake), CONFIG);
  await stepUp(env, owner);
  r = await put(env, owner, 'switches', next, g.rev);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const cfg = JSON.parse(text(fake));
  assert.equal(cfg.newsletterAction, '');
  assert.deepEqual(cfg.stats, { enabled: true, consent: 'accept', budget: 40000 });
  assert.equal(cfg.adsense.autoAds, false); // never an app setting
  // the counter cannot be turned on without the comments server address
  fake.files.set('site.config.json', text(fake).replace('"commentsApi": "https://comments.example.com"', '"commentsApi": ""'));
  resetCatalogCache();
  const g2 = (await get(env, owner)).json.groups.switches;
  r = await put(env, owner, 'switches', { newsletterAction: '', stats: { enabled: true, consent: 'accept', budget: 40000 } }, g2.rev);
  assert.equal(r.status, 200); // unchanged values are fine
  assert.equal(r.json.state, 'unchanged');
});

test('settings: an unknown group is refused; the registry never lists a key outside the rule', async () => {
  const { env } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const g = (await get(env, admin)).json.groups.details;
  assert.equal((await put(env, admin, 'adsense', { x: 1 }, g.rev)).status, 400);
  assert.equal((await put(env, admin, 'secrets', { x: 1 }, g.rev)).status, 400);
  for (const k of ['adsense', 'analytics', 'turnstileSiteKey', 'commentsApi', 'indexNowKey', 'verification', 'siteUrl', 'name', 'language', 'resultsData', 'blockAiCrawlers']) {
    assert.ok(!SETTING_KEYS.includes(k), `${k} must never be an app setting`);
  }
  // pageHeroes (picture paths) moves only with the picture's own bytes, through PUT /v1/site/pictures: the generic route refuses it
  assert.deepEqual(GROUPS.pictures.keys, ['pageHeroes']);
  assert.equal(GROUPS.pictures.own, true);
  assert.equal((await put(env, admin, 'pictures', { pageHeroes: {} }, g.rev)).status, 400);
  assert.ok(!('pictures' in (await get(env, admin)).json.groups));
  assert.deepEqual(Object.keys(GROUPS).sort(), ['ads', 'construction', 'contact', 'details', 'home', 'pictures', 'switches']);
  assert.equal(checkGroup('details', 'nope', {}).fields.form, 'The form could not be read.');
});

test('guards helpers: keySpan finds top-level keys only; setKeys keeps every other byte and the key layout', () => {
  assert.equal(keySpan(CONFIG, 'stats') && CONFIG.slice(keySpan(CONFIG, 'stats').start, keySpan(CONFIG, 'stats').end), '{ "enabled": false, "consent": "none", "budget": 50000 }');
  assert.equal(keySpan(CONFIG, 'enabled'), null); // nested keys are not top-level
  assert.equal(keySpan(CONFIG, 'missing'), null);
  const out = setKeys(CONFIG, { stats: { enabled: false, consent: 'accept', budget: 50000 }, homeRecentCount: 7 });
  assert.deepEqual(changedLines(CONFIG, out), ['  "homeRecentCount": 7,', '  "stats": { "enabled": false, "consent": "accept", "budget": 50000 },']);
  assert.throws(() => setKeys(CONFIG, { nothere: 1 }), /no "nothere"/);
});

test('settings: under construction is ONE commit that moves only the maintenance line; bad pages are refused', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const g = (await get(env, admin)).json.groups.construction;
  assert.equal(g.values.maintenance.enabled, false);
  const before = fake.commits.length;
  const on = { ...g.values.maintenance, enabled: true, scope: 'pages', pages: ['/', '/category/educational/*', 'post:one'], title: 'The home page is getting a new look' };
  let r = await put(env, admin, 'construction', { maintenance: on }, g.rev);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(fake.commits.length, before + 1);
  assert.equal(JSON.parse(text(fake)).maintenance.enabled, true);
  const g2 = (await get(env, admin)).json.groups.construction;
  for (const pages of [['/nope/'], ['post:no-such-post'], ['/category/nope/*'], ['/', '/'], []]) {
    r = await put(env, admin, 'construction', { maintenance: { ...on, pages } }, g2.rev);
    assert.equal(r.status, 422, JSON.stringify(pages));
    assert.ok(r.json.fields['maintenance.pages']);
  }
  r = await put(env, admin, 'construction', { maintenance: { ...on, message: 'a <b> tag in a long message' } }, g2.rev);
  assert.equal(r.status, 422);
  assert.equal(fake.commits.length, before + 1);
});
