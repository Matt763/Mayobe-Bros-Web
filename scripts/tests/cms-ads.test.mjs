// CMS Worker: the ads manager's setting (the key "ads" of site.config.json and of a "wildlife" website's content/site.json) as the
// settings group "ads" of BOTH kinds of website: the owner's alone, a write needs a fresh authenticator OTP, and the value is
// checked with the websites' own module (scripts/lib/ads-config.mjs checkAds), so the server, the build and the app agree.
// Also: the one video block a "wildlife" article may hold (cms-worker/src/wildlife-html.js), tried with hostile input.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { resetWildlifeCache } from '../../cms-worker/src/wildlife.js';
import { GROUPS, SETTING_KEYS, checkGroup, settingShapeOk, adsFields, ADS_MAX } from '../../cms-worker/src/settings-schema.js';
import { WILDLIFE_GROUPS, checkWildlifeGroup, readWildlifeGroup } from '../../cms-worker/src/wildlife-site.js';
import { featureOfPath } from '../../cms-worker/src/sites.js';
import { checkHtml } from '../../cms-worker/src/wildlife-html.js';
import { adsDefaults, checkAds, parseTag } from '../lib/ads-config.mjs';
import { REAL, fullSetting, AB, OTHER, KEY as UNIT_KEY } from './fixtures/ads-setting.mjs';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const ORIGIN = 'https://www.wildlifeuniverse.org';
const WILDLIFE = { id: 'wildlife', name: 'Wildlife Universe', origin: ORIGIN, kind: 'wildlife', ghOwner: 'Matt763', ghRepo: 'Wildlife-Universe-Static', ghBranch: 'main' };
const W = '/v1/sites/wildlife';

// the first website's file: "ads" written as the real file writes it (several lines), "adsense" beside it
const ADS_BLOCK = JSON.stringify(adsDefaults(), null, 2).split('\n').map((l, i) => (i ? `  ${l}` : l)).join('\n');
const CONFIG = `{
  "name": "Mayobe Bros",
  "slogan": "Clear, honest guides on education, jobs, money and technology for readers.",
  "authors": [
    { "name": "Mclean Mbaga", "slug": "mclean-mbaga", "role": "Writer", "bio": "x" }
  ],
  "newsletterAction": "api",
  "commentsApi": "https://comments.example.com",
  "stats": { "enabled": false, "consent": "none", "budget": 50000 },
  "adsense": { "client": "ca-pub-1", "autoAds": false },
  "ads": ${ADS_BLOCK},
  "language": "en"
}
`;
const SITE = {
  name: 'Wildlife Universe', url: ORIGIN, tagline: 'Animals, plants, birds and insects, written up properly',
  description: 'Species profiles, conservation stories and travel guides covering animals, plants, birds and insects.',
  email: 'info@wildlifeuniverse.org', byline: 'Wildlife Universe Editorial Team', spotlightSpecies: ['lion'], popularPosts: ['lion'],
  social: [{ name: 'Facebook', href: 'https://www.facebook.com/wildlifeuniverse', icon: 'facebook' }], slides: [],
  ads: adsDefaults(),
  readerGlass: true,
};
const SITE_TEXT = `${JSON.stringify(SITE, null, 2)}\n`;

function twoRepos(mayobe, wildlife) {
  wildlife.tokens = mayobe.tokens;
  wildlife.tokenExpiry = mayobe.tokenExpiry;
  return {
    fetch(url, init = {}) {
      const u = new URL(url);
      if (u.origin === ORIGIN) return Promise.resolve(u.pathname === '/search-index.json' ? new Response('[]', { headers: { 'content-type': 'application/json' } }) : new Response('Not found', { status: 404 }));
      if (u.hostname !== 'api.github.com') return mayobe.fetch(url, init);
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
      const v = body?.variables ?? {};
      const named = v.input?.branch?.repositoryNameWithOwner ?? (v.owner && v.name ? `${v.owner}/${v.name}` : /^\/repos\/([^/]+\/[^/]+)\//.exec(u.pathname)?.[1]);
      return (named === 'Matt763/Wildlife-Universe-Static' ? wildlife : mayobe).fetch(url, init);
    },
  };
}

function setup({ config = CONFIG, site = SITE_TEXT } = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  resetWildlifeCache();
  const mayobe = new FakeGitHub({ files: new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', config],
    ['content/posts/one.md', '---\ntitle: One\ndate: 2026-01-01\ncategory: educational\n---\nx'],
    ['data/search.json', '[]'],
  ]) });
  const wildlife = new FakeGitHub({ files: new Map([
    ['content/site.json', site],
    ['content/categories.json', '[]\n'],
    ['content/videos.json', '[]\n'],
    ['content/posts.json', '[]'],
    ['content/posts/lion.html', '<p>The lion lives in prides.</p>\n'],
  ]) });
  const env = makeEnv({ GITHUB: twoRepos(mayobe, wildlife), GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM, SITES: JSON.stringify([WILDLIFE]) });
  return { env, mayobe, wildlife };
}
async function member(env, email, name, role, { sites = null, totp = true } = {}) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY }, { ip: '203.0.113.7' });
  assert.equal(r.status, 200);
  const profile = JSON.stringify({ name, slug: name.toLowerCase().replace(/[^a-z]+/g, '-'), roleLine: 'Writer', bio: 'x'.repeat(160) });
  await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = ?, profile_json = ?, sites = ? WHERE id = ?')
    .bind(await seal(newTotpSecret(), env.TOTP_KEY), totp ? 1 : 0, profile, sites ? JSON.stringify(sites) : null, r.json.me.id).run();
  return { id: r.json.me.id, token: r.json.token };
}
async function stepUp(env, who, at = Date.now()) {
  const s = await env.DB.prepare('SELECT id FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1').bind(who.id).first();
  await env.DB.prepare('INSERT INTO step_up (session_id, at) VALUES (?1, ?2) ON CONFLICT(session_id) DO UPDATE SET at = excluded.at').bind(s.id, at).run();
}
const audits = async (env) => (await env.DB.prepare("SELECT action, target, detail_json FROM audit WHERE action = 'site.settings' ORDER BY id").all()).results;
const NO_WORDS = /\bcode\b|sorry|please|!/i;

// the two websites, asked the same way: `base` is '' for the first one's own addresses
const SITES = [
  { name: 'mayobe', base: '/v1', file: 'site.config.json', repo: (s) => s.mayobe },
  { name: 'mayobe (by its id)', base: '/v1/sites/mayobe', file: 'site.config.json', repo: (s) => s.mayobe },
  { name: 'wildlife', base: W, file: 'content/site.json', repo: (s) => s.wildlife },
];
const get = (env, base, who) => call(env, 'GET', `${base}/site/settings`, { token: who?.token });
const put = (env, base, who, ads, rev) => call(env, 'PUT', `${base}/site/settings/ads`, { token: who?.token, body: { rev, values: { ads } } });
const stored = (s, site) => JSON.parse(site.repo(s).files.get(site.file)).ads;

// a setting made from the owner's real tags, as the app would send it
function realSetting(kind) {
  const tag = (text, as) => { const r = parseTag(text, as); assert.ok(r.ok, r.error); return r.tag; };
  const d = adsDefaults();
  d.on = true;
  d.layout = 'manual';
  d.pages.post = true;
  d.pages.home = true;
  if (kind !== 'wildlife') d.pages.papers = true;
  d.pool = [tag(REAL.banner), OTHER(320, 50)];
  d.units.postTop = { phone: tag(REAL.banner), desktop: tag(REAL.bannerOf(...REAL.others[0])) };
  d.units.postText = { phone: tag(REAL.bannerOf(...REAL.others[1])), desktop: { ...tag(REAL.adcashBanner), width: 300, height: 250 } };
  d.units.postEnd = { phone: tag(REAL.native), desktop: tag(REAL.native) };
  d.units.sideTop.desktop = tag(REAL.bannerOf(...REAL.others[2]));
  d.side = { phone: ['middle'], desktop: ['top', 'end'] };
  d.verify = [{ name: 'monetag', content: 'a1b2c3d4e5' }];
  d.auto.socialBar = { on: true, tag: tag(REAL.socialBar, 'socialbar') };
  d.auto.popunder = { on: false, tag: tag(REAL.popunder, 'popunder') };
  d.auto.autotag = { on: true, tag: tag(REAL.adcashAutoTag) };
  d.video = { on: true, tag: tag('https://youradexchange.com/video/select.php?r=12594038'), skipAfter: 5, everyMinutes: 10, perVisit: 3, minSeconds: 60 };
  return d;
}

test('ads: one module checks the setting everywhere; the Worker imports it and holds no copy', () => {
  const src = fs.readFileSync(new URL('../../cms-worker/src/settings-schema.js', import.meta.url), 'utf8');
  assert.match(src, /from '\.\.\/\.\.\/scripts\/lib\/ads-config\.mjs'/);
  assert.ok(!fs.existsSync(new URL('../../cms-worker/src/ads-config.mjs', import.meta.url)), 'no second copy inside the Worker');
  assert.deepEqual(GROUPS.ads, { label: 'Advertisements', keys: ['ads'], roles: ['owner'], stepUp: true });
  assert.deepEqual({ label: WILDLIFE_GROUPS.ads.label, file: WILDLIFE_GROUPS.ads.file, keys: WILDLIFE_GROUPS.ads.keys, roles: WILDLIFE_GROUPS.ads.roles, stepUp: WILDLIFE_GROUPS.ads.stepUp },
    { label: 'Advertisements', file: 'content/site.json', keys: ['ads'], roles: ['owner'], stepUp: true });
  assert.ok(SETTING_KEYS.includes('ads'));
  assert.ok(!SETTING_KEYS.includes('adsense'), 'AdSense stays a setting the app never writes');
  assert.equal(featureOfPath('site/settings/ads'), 'ads');
  assert.equal(featureOfPath('site/settings/details'), 'settings');
  assert.equal(featureOfPath('site/settings'), 'settings');
  // what the server answers is what checkAds says, under "ads."
  const bad = fullSetting();
  bad.units.postTop.phone = AB(728, 90);
  bad.extra = 1;
  const want = Object.fromEntries(Object.entries(checkAds(bad).errors).map(([k, v]) => [k === 'ads' ? 'ads' : `ads.${k}`, v]));
  assert.deepEqual(adsFields(bad, 'mayobe'), want);
  assert.deepEqual(Object.keys(want).sort(), ['ads', 'ads.units.postTop.phone']);
  assert.deepEqual(adsFields(fullSetting(), 'mayobe'), {});
  assert.deepEqual(adsFields(undefined, 'mayobe'), { ads: 'the ads setting must be an object' });
  assert.equal(ADS_MAX, 20000);
});

test('ads: the guard before a commit checks the value again (shape, length, no angle brackets)', () => {
  assert.equal(settingShapeOk('ads', adsDefaults()), true);
  assert.equal(settingShapeOk('ads', fullSetting()), true);
  assert.equal(settingShapeOk('ads', { ...adsDefaults(), html: '<script src="https://evil.example/x.js"></script>' }), false);
  assert.equal(settingShapeOk('ads', { ...adsDefaults(), on: 'yes' }), false);
  assert.equal(settingShapeOk('ads', null), false);
  assert.equal(settingShapeOk('ads', 'text'), false);
  const evil = fullSetting();
  evil.units.postTop.phone.host = 'evil.example/x"><script>';
  assert.equal(settingShapeOk('ads', evil), false);
  assert.equal(settingShapeOk('adsense', { client: 'ca-pub-1', autoAds: true }), false, 'AdSense is not a key a commit of the app may change');
});

test('ads: who is offered the screen, and what each role reads', async () => {
  const s = setup();
  const { env } = s;
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  const feats = async (who) => Object.fromEntries((await call(env, 'GET', '/v1/sites', { token: who.token })).json.sites.map((x) => [x.id, x.features.includes('ads')]));
  assert.deepEqual(await feats(owner), { mayobe: true, wildlife: true });
  assert.deepEqual(await feats(admin), { mayobe: false, wildlife: false });
  assert.deepEqual(await feats(pub), { mayobe: false, wildlife: false });
  for (const site of SITES) {
    const r = await get(env, site.base, owner);
    assert.equal(r.status, 200, `${site.name} ${JSON.stringify(r.json)}`);
    const g = r.json.groups.ads;
    assert.deepEqual(Object.keys(g), ['label', 'values', 'rev', 'stepUp'], site.name);
    assert.equal(g.label, 'Advertisements');
    assert.equal(g.stepUp, true, site.name);
    assert.deepEqual(g.values, { ads: adsDefaults() }, `${site.name}: the stored value, as it is`);
    const a = await get(env, site.base, admin);
    assert.equal(a.status, 200);
    assert.ok(!('ads' in a.json.groups), `${site.name}: an admin is not shown the ads`);
    assert.ok(!JSON.stringify(a.json).includes('"postTop"'), site.name);
    assert.equal((await get(env, site.base, pub)).status, 403, site.name);
  }
});

test('ads: every wrong role is refused by the server, on both websites, and nothing is written', async () => {
  const s = setup();
  const { env } = s;
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  const firstOnly = await member(env, 'first@example.com', 'Femi First', 'admin', { sites: ['mayobe'] });
  const secondOnly = await member(env, 'second@example.com', 'Sade Second', 'admin', { sites: ['wildlife'] });
  for (const site of SITES) {
    const rev = (await get(env, site.base, owner)).json.groups.ads.rev;
    const next = realSetting(site.name);
    for (const who of [admin, pub]) {
      await stepUp(env, who); // a fresh authenticator OTP does not make an admin the owner
      const r = await put(env, site.base, who, next, rev);
      assert.equal(r.status, 403, site.name);
      assert.equal(r.json.error, 'forbidden', site.name);
    }
    assert.equal((await put(env, site.base, null, next, rev)).status, 401, site.name);
    assert.deepEqual(stored(s, site), adsDefaults(), site.name);
  }
  // a website a person does not work on answers as one that does not exist
  let r = await put(env, W, firstOnly, adsDefaults(), 'x');
  assert.deepEqual([r.status, r.json.error], [404, 'site_not_found']);
  r = await put(env, '/v1/sites/mayobe', secondOnly, adsDefaults(), 'x');
  assert.deepEqual([r.status, r.json.error], [404, 'site_not_found']);
  r = await put(env, '/v1', secondOnly, adsDefaults(), 'x');
  assert.equal(r.status, 404);
  assert.equal(s.mayobe.commits.length + s.wildlife.commits.length, 0);
  assert.deepEqual(await audits(env), []);
});

test('ads: a save needs a fresh authenticator OTP, then is ONE commit that holds exactly the value; the audit names keys only', async () => {
  for (const site of SITES.filter((x) => x.name !== 'mayobe (by its id)')) {
    const s = setup();
    const { env } = s;
    const repo = site.repo(s);
    const before = repo.files.get(site.file);
    const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
    const g = (await get(env, site.base, owner)).json.groups.ads;
    const next = realSetting(site.name);

    let r = await put(env, site.base, owner, next, g.rev);
    assert.deepEqual([r.status, r.json.error], [403, 'step_up_required'], site.name);
    // an owner whose authenticator is off cannot save at all (the session itself is held back until it is set up)
    await env.DB.prepare('UPDATE users SET totp_on = 0 WHERE id = ?').bind(owner.id).run();
    await stepUp(env, owner);
    r = await put(env, site.base, owner, next, g.rev);
    assert.deepEqual([r.status, r.json.error], [403, 'setup_required'], site.name);
    await env.DB.prepare('UPDATE users SET totp_on = 1 WHERE id = ?').bind(owner.id).run();
    await stepUp(env, owner, Date.now() - 6 * 60 * 1000); // an OTP given six minutes ago is not fresh
    r = await put(env, site.base, owner, next, g.rev);
    assert.deepEqual([r.status, r.json.error], [403, 'step_up_required'], site.name);
    assert.equal(repo.files.get(site.file), before, site.name);

    await stepUp(env, owner);
    r = await put(env, site.base, owner, next, g.rev);
    assert.equal(r.status, 200, `${site.name} ${JSON.stringify(r.json)}`);
    assert.deepEqual(Object.keys(r.json).sort(), ['commit', 'group', 'state']);
    assert.deepEqual([r.json.state, r.json.group], ['published', 'ads']);
    assert.equal(repo.commits.length, 1, site.name);
    const after = JSON.parse(repo.files.get(site.file));
    assert.deepEqual(after.ads, next, `${site.name}: exactly the value, nothing added`);
    assert.deepEqual({ ...after, ads: null }, { ...JSON.parse(before), ads: null }, `${site.name}: no other key moved`);
    if (site.file === 'site.config.json') assert.deepEqual(after.adsense, { client: 'ca-pub-1', autoAds: false });
    assert.ok(!/[<>]/.test(JSON.stringify(after.ads)));
    // every line outside the value is as it was
    const head = before.slice(0, before.indexOf('"ads"'));
    assert.ok(repo.files.get(site.file).startsWith(head), site.name);
    assert.ok(repo.files.get(site.file).endsWith(before.slice(before.indexOf(site.file === 'site.config.json' ? '  "language"' : '  "readerGlass"'))), site.name);

    // the answer of the form shows the stored value again; the same value again changes nothing
    const g2 = (await get(env, site.base, owner)).json.groups.ads;
    assert.deepEqual(g2.values, { ads: next });
    r = await put(env, site.base, owner, next, g2.rev);
    assert.deepEqual(r.json, { state: 'unchanged', group: 'ads' });
    assert.equal(repo.commits.length, 1);
    // a form opened before the change: 409 with the live value
    r = await put(env, site.base, owner, adsDefaults(), g.rev);
    assert.equal(r.status, 409);
    assert.deepEqual([r.json.error, r.json.live, r.json.rev], ['live_changed', { ads: next }, g2.rev]);

    const log = await audits(env);
    assert.equal(log.length, 1, site.name);
    const detail = JSON.parse(log[0].detail_json);
    assert.deepEqual(detail.keys, ['ads']);
    assert.equal(detail.group, 'ads');
    assert.ok(!/47d45d18|bauval|12594038|a0wqptuneg/.test(JSON.stringify(log)), `${site.name}: no tag, key, host or zone in the audit`);
    assert.ok(!JSON.stringify(log).includes(UNIT_KEY));
  }
});

test('ads: a value that is not exactly the fields is refused with the reason of each field; nothing is written', async () => {
  const hostile = {
    'an unknown field': [(d) => { d.html = 'x'; }, 'ads', /unknown field "html"/],
    'markup in a field': [(d) => { d.units.postTop.phone = { ...AB(320, 50), host: 'a.example"><script>alert(1)</script>' }; }, 'ads', /must not contain < or >/],
    'a host with a path': [(d) => { d.units.postTop.phone = { ...AB(320, 50), host: 'evil.example/x' }; }, 'ads.units.postTop.phone', /plain lower-case domain name/],
    'an IP address': [(d) => { d.units.postTop.phone = { ...AB(320, 50), host: '203.0.113.9' }; }, 'ads.units.postTop.phone', /domain name/],
    'a path that climbs': [(d) => { d.units.postTop.phone = { ...AB(320, 50), path: `../${UNIT_KEY}` }; }, 'ads.units.postTop.phone', /"\.\."/],
    'a size that does not fit the place': [(d) => { d.units.postTop.phone = AB(728, 90); }, 'ads.units.postTop.phone', /does not fit here/],
    'pasted text kept beside the fields': [(d) => { d.units.postTop.phone = { ...AB(320, 50), raw: REAL.banner.replace(/[<>]/g, '') }; }, 'ads.units.postTop.phone', /unknown field "raw"/],
    'a placement that does not exist': [(d) => { d.units.footer = { phone: null, desktop: null }; }, 'ads.units.footer', /unknown placement/],
    'switched on without a tag': [(d) => { d.auto.popunder = { on: true, tag: null }; }, 'ads.auto.popunder.tag', /switched on but has no tag/],
    'a video tag on another scheme': [(d) => { d.video.tag = { network: 'adcash', format: 'vast', zone: 'javascript:alert(1)' }; }, 'ads.video.tag', /zone id/],
    'a number outside its limits': [(d) => { d.video.perVisit = 500; }, 'ads.video.perVisit', /whole number from 1 to 20/],
    'a switch that is not a switch': [(d) => { d.pages.post = 'true'; }, 'ads.pages.post', /true or false/],
    'a program inside another platform\'s tag': [(d) => { d.pool = [{ ...OTHER(), parts: [{ el: 'script', text: 'alert(1)' }] }]; }, 'ads.pool.0', /./],
    'an event attribute in another platform\'s tag': [(d) => { d.pool = [{ ...OTHER(), parts: [{ el: 'div', attrs: { onclick: 'x()' } }] }]; }, 'ads.pool.0', /./],
    'another platform\'s script on plain http': [(d) => { d.pool = [{ ...OTHER(), parts: [{ el: 'script', src: 'http://a.example.net/x.js', attrs: {} }] }]; }, 'ads.pool.0', /./],
    'a sidebar spot that does not exist': [(d) => { d.side.phone = ['bottom']; }, 'ads.side.phone', /./],
    'an amount that does not exist': [(d) => { d.amount = 'everything'; }, 'ads.amount', /./],
    'a site check line with markup': [(d) => { d.verify = [{ name: 'x', content: '"><script>' }]; }, 'ads', /must not contain < or >/],
    'AdSense fields': [(d) => { d.adsense = { client: 'ca-pub-1', autoAds: true }; }, 'ads', /unknown field "adsense"/],
  };
  for (const site of SITES.filter((x) => x.name !== 'mayobe (by its id)')) {
    const s = setup();
    const { env } = s;
    const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
    await stepUp(env, owner);
    const rev = (await get(env, site.base, owner)).json.groups.ads.rev;
    for (const [name, [change, field, reason]] of Object.entries(hostile)) {
      await env.DB.prepare("DELETE FROM login_fails WHERE key LIKE 'rl:%'").run();
      const d = adsDefaults();
      change(d);
      const r = await put(env, site.base, owner, d, rev);
      assert.equal(r.status, 422, `${site.name}: ${name} ${JSON.stringify(r.json)}`);
      assert.equal(r.json.error, 'invalid');
      assert.match(r.json.fields[field] ?? '', reason, `${site.name}: ${name} ${JSON.stringify(r.json.fields)}`);
      for (const [k, v] of Object.entries(r.json.fields)) {
        assert.ok(k === 'ads' || k.startsWith('ads.'), k);
        assert.ok(!NO_WORDS.test(v), `${k}: ${v}`);
        assert.ok(!/<[a-z/]/i.test(v), `${k} repeats markup`);
      }
    }
    // not an object at all, and a value that is far too long
    let r = await put(env, site.base, owner, 'on', rev);
    assert.equal(r.status, 422);
    assert.equal(r.json.fields.ads, 'the ads setting must be an object');
    const long = adsDefaults();
    long.pad = 'x'.repeat(ADS_MAX);
    r = await put(env, site.base, owner, long, rev);
    assert.equal(r.status, 422);
    assert.match(r.json.fields.ads, /at most 20,000 characters/);
    r = await call(env, 'PUT', `${site.base}/site/settings/ads`, { token: owner.token, body: { rev, values: 'ads' } });
    assert.equal(r.status, 400);
    assert.deepEqual(stored(s, site), adsDefaults(), site.name);
    assert.equal(site.repo(s).commits.length, 0, site.name);
  }
});

test('ads: the two websites never share a value, and the other groups of the second website ask for no OTP', async () => {
  const s = setup();
  const { env } = s;
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  await stepUp(env, owner);
  const first = realSetting('mayobe');
  let g = (await get(env, '/v1', owner)).json.groups.ads;
  assert.equal((await put(env, '/v1', owner, first, g.rev)).status, 200);
  assert.deepEqual(stored(s, SITES[2]), adsDefaults(), 'a save for the first website leaves the second as it was');
  assert.equal(s.wildlife.commits.length, 0);
  const second = adsDefaults();
  second.pages.legal = true;
  g = (await get(env, W, owner)).json.groups.ads;
  assert.deepEqual(g.values, { ads: adsDefaults() });
  assert.equal((await put(env, W, owner, second, g.rev)).status, 200);
  assert.deepEqual(stored(s, SITES[0]), first);
  assert.deepEqual(stored(s, SITES[2]), second);

  // the second website has no past papers: that switch and those places are refused there (and taken on the first)
  const papers = structuredClone(second);
  papers.pages.papers = true;
  papers.units.papersEnd.desktop = AB(300, 250);
  const why = { 'ads.pages.papers': 'this website has no such pages', 'ads.units.papersEnd.desktop': 'this website has no such place' };
  g = (await get(env, W, owner)).json.groups.ads;
  const r = await put(env, W, owner, papers, g.rev);
  assert.equal(r.status, 422);
  assert.deepEqual(r.json.fields, why);
  assert.deepEqual(checkWildlifeGroup('ads', { ads: papers }, { site: { ads: second } }).fields, why);
  assert.deepEqual(checkGroup('ads', { ads: papers }, { ads: second }).fields, {});
  // a value sent back as the file has it is kept, and a file without the key shows null
  assert.deepEqual(checkWildlifeGroup('ads', { ads: second }, { site: { ads: second } }), { values: { ads: second }, fields: {} });
  assert.deepEqual(readWildlifeGroup('ads', { site: {} }), { ads: null });

  // an admin still saves the details of the second website without any OTP
  const d = (await get(env, W, admin)).json.groups.details;
  assert.equal(d.stepUp, false);
  const saved = await call(env, 'PUT', `${W}/site/settings/details`, { token: admin.token, body: { rev: d.rev, values: { ...d.values, byline: 'The Wildlife Universe desk' } } });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.state, 'published');
});

// ---------- a video of the website's own inside a "wildlife" article ----------

const VIDEO = '<figure class="wu-video"><video src="/media/video/lion-hunt.mp4" poster="/media/video/lion-hunt.webp" controls playsinline preload="none">'
  + '<track kind="captions" src="/media/video/lion-hunt-en.vtt" srclang="en" label="English" default>'
  + '</video><figcaption>A lioness stalks at dusk.</figcaption></figure>';
const fig = (video, inner = '', caption = '<figcaption>Plain text.</figcaption>') => `<figure class="wu-video"><video${video}>${inner}</video>${caption}</figure>`;
const SRC = ' src="/media/video/a.mp4"';

test('wildlife body: the one video block is accepted, in each of its allowed forms', () => {
  const track = (lang, label, more = '') => `<track kind="subtitles" src="/media/video/a-${lang.toLowerCase()}.vtt" srclang="${lang}" label="${label}"${more}>`;
  const ok = [
    VIDEO,
    `<h2>Watch</h2>\n<p>Before.</p>\n${VIDEO}\n<p>After.</p>`,
    fig(SRC, '', ''),
    fig(' src="/media/a.webm"'),
    fig(`${SRC} poster="/media/posters/2026/a_1.jpg"`),
    fig(`${SRC} poster="/media/a.avif" preload="metadata"`),
    fig(`${SRC} controls="" playsinline=""`),
    fig(SRC, `\n  ${track('en', 'English', ' default')}\n  ${track('sw', 'Kiswahili')}\n  ${track('fr', 'Français')}\n  ${track('pt-BR', 'Português (Brasil)')}\n`),
    `<figure class="wu-video">\n<video${SRC}>\n</video>\n<figcaption>${'c'.repeat(300)}</figcaption>\n</figure>`,
    fig(SRC, '', '<figcaption>Lions &amp; hyenas, 2 &lt; 3.</figcaption>'),
    `${VIDEO}${fig(' src="/media/video/b.mp4"')}`,
  ];
  for (const html of ok) assert.deepEqual(checkHtml(html), [], html.slice(0, 120));
});

test('wildlife body: anything wider than that block is refused', () => {
  const t = '<track kind="captions" src="/media/a.vtt" srclang="en" label="English">';
  const bad = {
    'a video outside the figure': `<video${SRC} controls></video>`,
    'a video in another figure': `<figure class="inline-figure"><video${SRC}></video></figure>`,
    'a figure with a second class': `<figure class="wu-video x"><video${SRC}></video></figure>`,
    'an attribute on the figure': `<figure class="wu-video" onclick="x()"><video${SRC}></video></figure>`,
    'no address': fig(' controls'),
    'an address on another website': fig(' src="https://evil.example/a.mp4"'),
    'an address without a scheme': fig(' src="//evil.example/media/a.mp4"'),
    'an address outside /media/': fig(' src="/assets/a.mp4"'),
    'an address that climbs': fig(' src="/media/../admin/a.mp4"'),
    'an address with a query': fig(' src="/media/a.mp4?x=1"'),
    'an upper-case address': fig(' src="/media/Video/A.mp4"'),
    'an address with a space': fig(' src="/media/my video.mp4"'),
    'another kind of file': fig(' src="/media/a.mov"'),
    'a script as the address': fig(' src="javascript:alert(1)"'),
    'a data address': fig(' src="data:video/mp4;base64,AAAA"'),
    'a poster on another website': fig(`${SRC} poster="https://evil.example/p.webp"`),
    'a poster that is not a picture': fig(`${SRC} poster="/media/a.svg"`),
    'autoplay': fig(`${SRC} autoplay`),
    'muted autoplay loop': fig(`${SRC} autoplay muted loop`),
    'an event handler': fig(`${SRC} onerror="alert(1)"`),
    'onloadstart': fig(`${SRC} onloadstart="fetch('https://evil.example')"`),
    'a style': fig(`${SRC} style="position:fixed;inset:0"`),
    'a class on the video': fig(`${SRC} class="x"`),
    'the address twice': fig(`${SRC} src="/media/b.mp4"`),
    'preload auto': fig(`${SRC} preload="auto"`),
    'controls with a value': fig(`${SRC} controls="no"`),
    'single quotes': fig(" src='/media/a.mp4'"),
    'no quotes': fig(' src=/media/a.mp4'),
    'upper-case attribute': fig(' SRC="/media/a.mp4"'),
    'a no-break space before an attribute': fig('\u00a0src="/media/a.mp4"'),
    'a source element': fig('', '<source src="/media/a.mp4" type="video/mp4">'),
    'a source beside the address': fig(SRC, '<source src="https://evil.example/a.mp4" type="video/mp4">'),
    'text inside the video': fig(SRC, 'Your browser cannot play this.'),
    'a link inside the video': fig(SRC, '<a href="https://evil.example/">Download</a>'),
    'a script inside the video': fig(SRC, '<script>alert(1)</script>'),
    'five tracks': fig(SRC, t.repeat(5)),
    'two default tracks': fig(SRC, t.replace('>', ' default>').repeat(2)),
    'a track of another kind': fig(SRC, t.replace('captions', 'metadata')),
    'a track without a kind': fig(SRC, '<track src="/media/a.vtt" srclang="en" label="English">'),
    'a track on another website': fig(SRC, t.replace('/media/a.vtt', 'https://evil.example/a.vtt')),
    'a track that is not .vtt': fig(SRC, t.replace('a.vtt', 'a.js')),
    'a track without a language': fig(SRC, '<track kind="captions" src="/media/a.vtt" label="English">'),
    'a track with a bad language': fig(SRC, t.replace('"en"', '"english language"')),
    'a track without a label': fig(SRC, '<track kind="captions" src="/media/a.vtt" srclang="en">'),
    'a track with an empty label': fig(SRC, t.replace('"English"', '""')),
    'a track with a long label': fig(SRC, t.replace('English', 'e'.repeat(41))),
    'a track label with an entity': fig(SRC, t.replace('English', 'A &quot; onload=x')),
    'a track with a handler': fig(SRC, t.replace('>', ' onload="x()">')),
    'a track outside a video': `<p>x</p>${t}`,
    'a caption with a tag': fig(SRC, '', '<figcaption>A <strong>bold</strong> claim.</figcaption>'),
    'a caption with a link': fig(SRC, '', '<figcaption><a href="https://example.org/">x</a></figcaption>'),
    'a caption with a quotation mark': fig(SRC, '', '<figcaption>The "king" of beasts.</figcaption>'),
    'a caption of 301 characters': fig(SRC, '', `<figcaption>${'c'.repeat(301)}</figcaption>`),
    'two captions': fig(SRC, '', '<figcaption>One.</figcaption><figcaption>Two.</figcaption>'),
    'a caption before the video': `<figure class="wu-video"><figcaption>One.</figcaption><video${SRC}></video></figure>`,
    'two videos in one figure': `<figure class="wu-video"><video${SRC}></video><video${SRC}></video></figure>`,
    'a picture beside the video': `<figure class="wu-video"><video${SRC}></video><img src="/media/inline/toad-1.webp" alt="x"></figure>`,
    'text beside the video': `<figure class="wu-video">Watch: <video${SRC}></video></figure>`,
    'an empty figure': '<figure class="wu-video"></figure>',
    'a video that is never closed': `<figure class="wu-video"><video${SRC}></figure>`,
    'a self-closed video': `<figure class="wu-video"><video${SRC} /></figure>`,
    'an audio': '<figure class="wu-video"><audio src="/media/a.mp3" controls></audio></figure>',
    'an audio alone': '<audio src="/media/a.mp3" controls></audio>',
    'a frame': '<figure class="wu-video"><iframe src="https://www.youtube.com/embed/x"></iframe></figure>',
    'an embed': '<embed src="/media/a.mp4">',
    'an object': '<object data="/media/a.mp4"></object>',
    'upper-case tags': `<FIGURE class="wu-video"><VIDEO${SRC}></VIDEO></FIGURE>`,
    'the class on another tag': `<div class="wu-video"><video${SRC}></video></div>`,
    'a comment inside': fig(SRC, '<!-- x -->'),
    'a hidden character in the address': fig(' src="/media/a\u200b.mp4"'),
  };
  for (const [name, html] of Object.entries(bad)) {
    const reasons = checkHtml(html);
    assert.ok(reasons.length > 0, `${name} must be refused`);
    for (const r of reasons) {
      assert.ok(!/<[a-z/]/i.test(r), `${name}: a reason repeats markup: ${r}`);
      assert.ok(!NO_WORDS.test(r), `${name}: ${r}`);
      assert.ok(!/evil\.example|alert\(/.test(r), `${name}: a reason repeats the input`);
    }
  }
  // a refused video says what a video is; a good one beside a bad one does not hide the bad one
  assert.ok(checkHtml(fig(`${SRC} autoplay`)).includes('A video is written as the editor writes it: one figure with a video file of this website from /media/ and, if wanted, caption files and a line of plain text under it.'));
  assert.notDeepEqual(checkHtml(`${VIDEO}<video${SRC} autoplay></video>`), []);
  assert.notDeepEqual(checkHtml(`${VIDEO}${fig(`${SRC} onerror="x"`)}`), []);
  // the block stands where any figure may stand, and the article around it is checked as before
  assert.match(checkHtml(`<ul>${VIDEO}<li>x</li></ul><li>y</li>`).join(' '), /"li" must be directly inside its list/);
  assert.match(checkHtml(`${VIDEO}<p>open`).join(' '), /"p" is not closed/);
  assert.match(checkHtml(`${VIDEO}<script>x</script>`).join(' '), /"script" is not used/);
});
