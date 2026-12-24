// CMS Worker: the "categories" settings group. GET /v1/site/settings shows the categories, labels and sections of
// content/categories.json; PUT /v1/site/settings/categories changes their descriptions and short names and adds a label to a
// category, in ONE guarded commit that keeps every other byte of the file. Names, slugs, pictures and the order never change here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { guardChange, applyCategoryEdits } from '../../cms-worker/src/guards.js';
import { CATEGORY_LIMITS, readCategories, checkCategories, labelSlug } from '../../cms-worker/src/categories-schema.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

// The shape of the real file: two spaces, the same keys in the same order, a label with "short" and "sections", a category
// with no label, no newline at the end.
const LIST = [
  {
    name: 'Education',
    slug: 'educational',
    description: 'Study guides, school and university information and career advice for students.',
    image: 'assets/img/topics/educational-2560.webp',
    labels: [
      { name: 'Study Tips', slug: 'study-tips', description: 'Study methods, exam preparation and school and university guidance.', image: 'assets/img/topics/study-tips-2560.webp' },
      {
        name: 'Results',
        slug: 'results',
        description: 'Exam results: what they mean and how to check them.',
        image: 'assets/img/topics/results-2560.webp',
        sections: [
          { name: 'NECTA CSEE Results', short: 'CSEE', slug: 'csee', description: 'Form Four (CSEE) results from the National Examinations Council of Tanzania.', image: 'assets/img/heroes/results-csee.webp' },
          { name: 'Results Guides', short: 'Guides', slug: 'guides', description: 'Guides that explain results, grades and divisions in plain words.', image: 'assets/img/heroes/results-guides.webp' },
        ],
      },
      { name: 'Examination Past Papers', short: 'Past Papers', slug: 'examination-past-papers', description: 'Past examination papers from NECTA, sorted by exam and year.', image: 'assets/img/topics/past-papers-2560.webp', search: 'papers', sections: [] },
    ],
  },
  { name: 'Tanzania News', slug: 'tanzania-news', description: 'Plain-language news explainers about life, money and services in Tanzania.', image: 'assets/img/topics/tanzania-news-2560.webp', labels: [] },
];
const FILE = JSON.stringify(LIST, null, 2);
const CONFIG = '{\n  "name": "Mayobe Bros",\n  "authors": []\n}\n';
const PATH = 'content/categories.json';

function setup(extra = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    [PATH, FILE],
    ['site.config.json', CONFIG],
    ['content/posts/one.md', '---\ntitle: One\n---\nx'],
    ['data/search.json', JSON.stringify([{ s: 'one', t: 'One', u: '/post/educational/study-tips/one/', e: 'x', c: 'Education', l: 'Study Tips' }])],
    ...Object.entries(extra),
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
const get = async (env, who) => (await call(env, 'GET', '/v1/site/settings', { token: who.token })).json.groups.categories;
const put = (env, who, values, rev) => call(env, 'PUT', '/v1/site/settings/categories', { token: who.token, body: { values, rev } });
const text = (fake) => fake.files.get(PATH);
const changedLines = (a, b) => {
  const x = a.split('\n');
  return b.split('\n').filter((l, i) => l !== x[i]);
};
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const file = (s) => ({ path: PATH, contents: b64(s) });
const edit = (fn) => {
  const next = structuredClone(LIST);
  fn(next);
  return JSON.stringify(next, null, 2);
};

test('categories: owner and admin see the group with its texts, limits and article counts; a publisher sees no settings', async () => {
  const { env } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  for (const who of [admin, owner]) {
    const g = await get(env, who);
    assert.equal(g.label, 'Categories and labels');
    assert.equal(g.stepUp, false);
    assert.match(g.rev, /^[0-9a-f]{32}$/);
    assert.deepEqual(g.limits, CATEGORY_LIMITS);
    assert.deepEqual(g.values.categories.map((c) => c.slug), ['educational', 'tanzania-news']);
    const edu = g.values.categories[0];
    assert.deepEqual(Object.keys(edu), ['slug', 'name', 'description', 'labels']);
    assert.deepEqual(edu.labels[0], { slug: 'study-tips', name: 'Study Tips', description: LIST[0].labels[0].description, sections: [] });
    assert.equal(edu.labels[1].short, undefined, 'a label without a short name shows none');
    assert.deepEqual(edu.labels[1].sections[0], { slug: 'csee', name: 'NECTA CSEE Results', description: LIST[0].labels[1].sections[0].description, short: 'CSEE' });
    assert.equal(edu.labels[2].short, 'Past Papers');
    assert.deepEqual(g.counts, { educational: 1, 'educational/study-tips': 1 });
  }
  assert.equal((await call(env, 'GET', '/v1/site/settings', { token: pub.token })).status, 403);
  const g = await get(env, admin);
  assert.equal((await put(env, pub, g.values, g.rev)).status, 403);
  assert.equal((await call(env, 'PUT', '/v1/site/settings/categories', { body: { values: g.values, rev: g.rev } })).status, 401);
});

test('categories: a description and a short name change in ONE commit that moves only those lines; the same again changes nothing', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const g = await get(env, admin);
  const v = structuredClone(g.values);
  v.categories[1].description = '  Plain-language   news about money, services and daily life in Tanzania. ';
  v.categories[0].labels[1].sections[0].short = 'Form 4';
  v.categories[0].labels[0].description = 'Study methods and exam preparation, step by step, for every level.';
  const before = fake.commits.length;
  let r = await put(env, admin, v, g.rev);
  assert.equal(r.status, 200);
  assert.equal(r.json.state, 'published');
  assert.equal(r.json.group, 'categories');
  assert.deepEqual(r.json.added, []);
  assert.match(r.json.commit, /^[0-9a-f]{40}$/);
  assert.equal(fake.commits.length, before + 1);
  const c = fake.commits.at(-1);
  assert.deepEqual(c.fileChanges.additions.map((a) => a.path), [PATH]);
  assert.deepEqual(c.fileChanges.deletions, []);
  assert.deepEqual(changedLines(FILE, text(fake)), [
    '        "description": "Study methods and exam preparation, step by step, for every level.",',
    '            "short": "Form 4",',
    '    "description": "Plain-language news about money, services and daily life in Tanzania.",',
  ]);
  assert.equal(text(fake), JSON.stringify(JSON.parse(text(fake)), null, 2), 'the file keeps its own formatting');
  const row = await env.DB.prepare("SELECT target, detail_json FROM audit WHERE action = 'site.settings' ORDER BY id DESC").first();
  assert.equal(row.target, 'settings:categories');
  const detail = JSON.parse(row.detail_json);
  assert.deepEqual({ group: detail.group, texts: detail.texts, labels: detail.labels }, { group: 'categories', texts: 3, labels: [] });
  assert.doesNotMatch(row.detail_json, /Plain-language|Form 4/, 'the audit row carries no text');

  const g2 = await get(env, admin);
  assert.notEqual(g2.rev, g.rev);
  r = await put(env, admin, g2.values, g2.rev);
  assert.deepEqual(r.json, { state: 'unchanged', group: 'categories' });
  assert.equal(fake.commits.length, before + 1);
});

test('categories: a new label is added at the end of its category with the slug made from its name; names and slugs sent back never change', async () => {
  const { env, fake } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const g = await get(env, owner);
  const v = structuredClone(g.values);
  v.categories[0].name = 'Schooling'; // ignored
  v.categories[0].labels[0].slug = 'study-tips'; // an existing label is found by its slug
  v.categories[0].labels[0].name = 'Tips'; // ignored
  v.categories[0].labels.push({ name: 'Scholarships & Loans', description: 'Scholarships, student loans and how to apply for them in Tanzania.' });
  v.categories[1].labels.push({ name: 'Mikopo  ya Serikali', description: 'Government loans and services explained in plain language.' });
  const r = await put(env, owner, v, g.rev);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.added, [
    { category: 'educational', slug: 'scholarships-and-loans', name: 'Scholarships & Loans' },
    { category: 'tanzania-news', slug: 'mikopo-ya-serikali', name: 'Mikopo ya Serikali' },
  ]);
  const want = edit((l) => {
    l[0].labels.push({ name: 'Scholarships & Loans', slug: 'scholarships-and-loans', description: 'Scholarships, student loans and how to apply for them in Tanzania.' });
    l[1].labels.push({ name: 'Mikopo ya Serikali', slug: 'mikopo-ya-serikali', description: 'Government loans and services explained in plain language.' });
  });
  assert.equal(text(fake), want, 'exactly the file a careful hand edit would give');
  const detail = JSON.parse((await env.DB.prepare("SELECT detail_json FROM audit WHERE action = 'site.settings' ORDER BY id DESC").first()).detail_json);
  assert.deepEqual(detail.labels, ['educational/scholarships-and-loans', 'tanzania-news/mikopo-ya-serikali']);
  // the new label is there at the next read, and the editor's site answer has it too
  const g2 = await get(env, owner);
  assert.deepEqual(g2.values.categories[1].labels, [{ slug: 'mikopo-ya-serikali', name: 'Mikopo ya Serikali', description: 'Government loans and services explained in plain language.', sections: [] }]);
});

test('categories: what cannot be saved is named by field and nothing is written', async () => {
  const { env, fake } = setup({ 'content/posts/taken-name.md': '---\ntitle: T\n---\nx' });
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const g = await get(env, admin);
  const before = fake.commits.length;
  const D = 'A description that is long enough to be saved here.';
  const cases = [
    [(v) => { v.categories[0].description = 'Too short'; }, 'categories.0.description', /at least 20/],
    [(v) => { v.categories[0].description = `${'x'.repeat(201)}`; }, 'categories.0.description', /at most 200/],
    [(v) => { v.categories[0].description = 'A <b>bold</b> description of this category.'; }, 'categories.0.description', /< or >/],
    [(v) => { v.categories[0].labels[1].sections[0].short = 'X'; }, 'categories.0.labels.1.sections.0.short', /at least 2/],
    [(v) => { v.categories[0].labels[0].short = 'Tips'; }, 'categories.0.labels.0.short', /no short name/],
    [(v) => { v.categories[0].slug = 'education'; }, 'categories.0', /not on the site/],
    [(v) => { v.categories.push(structuredClone(v.categories[0])); }, 'categories.2', /twice/],
    [(v) => { v.categories[0].labels[0].slug = 'nope'; }, 'categories.0.labels.0', /not on the site/],
    [(v) => { v.categories[0].labels[1].sections.push({ name: 'New section', description: D }); }, 'categories.0.labels.1.sections.2', /not on the site/],
    [(v) => { v.categories[1].labels.push({ name: 'A', description: D }); }, 'categories.1.labels.0.name', /at least 2/],
    [(v) => { v.categories[1].labels.push({ name: '???', description: D }); }, 'categories.1.labels.0.name', /letters or numbers/],
    [(v) => { v.categories[1].labels.push({ name: 'Results', description: D }); }, 'categories.1.labels.0.name', /already used/],
    [(v) => { v.categories[1].labels.push({ name: 'Page', description: D }); }, 'categories.1.labels.0.name', /cannot be used/],
    [(v) => { v.categories[1].labels.push({ name: 'Search', description: D }); }, 'categories.1.labels.0.name', /cannot be used/],
    [(v) => { v.categories[1].labels.push({ name: 'Taken name', description: D }); }, 'categories.1.labels.0.name', /already used/],
    [(v) => { v.categories[0].labels.push({ name: 'study tips', description: D }); }, 'categories.0.labels.3.name', /already/],
    [(v) => { v.categories[1].labels.push({ name: 'Fresh label', description: 'short' }); }, 'categories.1.labels.0.description', /at least 20/],
    [(v) => { v.categories[1].labels.push({ name: 'One new', description: D }, { name: 'One New', description: D }); }, 'categories.1.labels.1.name', /already/],
    [(v) => { for (let i = 0; i < CATEGORY_LIMITS.addPerSave + 1; i++) v.categories[1].labels.push({ name: `Label number ${i}`, description: D }); }, 'categories', /at most/],
    [(v) => { v.categories = 'x'; }, 'categories', /could not be read/],
  ];
  for (const [change, field, re] of cases) {
    const v = structuredClone(g.values);
    change(v);
    const r = await put(env, admin, v, g.rev);
    assert.equal(r.status, 422, `${field}: ${JSON.stringify(r.json)}`);
    assert.equal(r.json.error, 'invalid');
    assert.match(String(r.json.fields[field]), re, `${field}: ${JSON.stringify(r.json.fields)}`);
    for (const m of Object.values(r.json.fields)) assert.doesNotMatch(m, /\bcode\b|Sorry|Please|!/i);
  }
  assert.equal(fake.commits.length, before);
  assert.equal(text(fake), FILE);
  // a category can hold only so many labels
  const full = edit((l) => { for (let i = l[1].labels.length; i < CATEGORY_LIMITS.labelsPerCategory; i++) l[1].labels.push({ name: `Label ${i}`, slug: `label-${i}`, description: D }); });
  fake.moveHead({ [PATH]: full });
  const g2 = await get(env, admin);
  const v = structuredClone(g2.values);
  v.categories[1].labels.push({ name: 'One too many', description: D });
  const r = await put(env, admin, v, g2.rev);
  assert.equal(r.status, 422);
  assert.match(r.json.fields['categories.1.labels'], /at most 12/);
  // the request itself
  assert.equal((await call(env, 'PUT', '/v1/site/settings/categories', { token: admin.token, body: { values: [], rev: g.rev } })).status, 400);
  assert.equal((await call(env, 'PUT', '/v1/site/settings/categories', { token: admin.token, body: { values: g.values } })).status, 400);
});

test('categories: a stale revision is a conflict with the live values and writes nothing; a moved head is tried once more', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const g = await get(env, admin);
  fake.moveHead({ [PATH]: edit((l) => { l[1].description = 'Another description that somebody wrote on GitHub.'; }) });
  const v = structuredClone(g.values);
  v.categories[0].description = 'Study guides and career advice for students in Tanzania.';
  const before = fake.commits.length;
  let r = await put(env, admin, v, g.rev);
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'live_changed');
  assert.equal(r.json.live.categories[1].description, 'Another description that somebody wrote on GitHub.');
  assert.equal(fake.commits.length, before);
  // with the live revision it goes through, also when another push lands just before the commit
  fake.moveHeadOnCommit = 1;
  r = await put(env, admin, v, r.json.rev);
  assert.equal(r.status, 200);
  assert.equal(r.json.state, 'published');
  assert.equal(JSON.parse(text(fake))[0].description, 'Study guides and career advice for students in Tanzania.');
});

test('categories: the pure check and the slug rule', () => {
  assert.equal(labelSlug('Scholarships & Loans'), 'scholarships-and-loans');
  assert.equal(labelSlug('  Elimu ya Juu!  '), 'elimu-ya-juu');
  assert.equal(labelSlug('???'), '');
  const values = readCategories(LIST);
  const none = checkCategories(values, LIST, {});
  assert.deepEqual(none, { texts: [], labels: [], fields: {} });
  // a text that was not changed is never judged (an old description may be shorter than today's rule)
  const old = structuredClone(LIST);
  old[1].description = 'Short one.';
  assert.deepEqual(checkCategories(readCategories(old), old, {}).fields, {});
  // entries that are not sent stay as they are
  const part = checkCategories({ categories: [{ slug: 'tanzania-news', description: 'News explainers about life and money in Tanzania.' }] }, LIST, {});
  assert.deepEqual(part.texts, [{ addr: 'tanzania-news', key: 'description', value: 'News explainers about life and money in Tanzania.' }]);
});

// ---------- the guard: the last line of defence ----------

test('guard: categories.json takes text changes and new labels only from the categories route, alone in its commit', () => {
  const before = { siteConfig: CONFIG, categoriesText: FILE };
  const allowed = { ...before, categoriesEdit: true };
  const D = 'A description that is long enough to be saved here.';
  const good = [
    edit((l) => { l[0].description = D; }),
    edit((l) => { l[0].labels[1].sections[1].short = 'Help'; l[0].labels[2].short = 'Papers'; }),
    edit((l) => { l[1].labels.push({ name: 'New Label', slug: 'new-label', description: D }); }),
    edit((l) => { l[0].labels.push({ name: 'New Label', slug: 'new-label', description: D }); l[0].labels[0].description = D; }),
  ];
  for (const after of good) {
    assert.doesNotThrow(() => guardChange([file(after)], [], allowed));
    // the same change from any other route (a publish, a picture, a page) is refused
    assert.throws(() => guardChange([file(after)], [], before), { message: `blocked: ${PATH}` });
    // and it never travels with another file or a deletion
    assert.throws(() => guardChange([file(after), { path: 'content/posts/x.md', contents: b64('---\ntitle: X\n---\nx') }], [], allowed), { message: `blocked: ${PATH}` });
    assert.throws(() => guardChange([file(after)], ['content/posts/one.md'], { ...allowed, files: { 'content/posts/one.md': '---\ntitle: One\n---\nx' } }), { message: `blocked: ${PATH}` });
  }
  const bad = {
    'a slug': edit((l) => { l[0].labels[0].slug = 'study'; }),
    'a category slug': edit((l) => { l[1].slug = 'news'; }),
    'a name': edit((l) => { l[0].name = 'Schooling'; }),
    'a picture': edit((l) => { l[0].image = 'assets/img/heroes/other.webp'; }),
    'the search switch': edit((l) => { l[0].labels[2].search = 'x'; }),
    'a removed label': edit((l) => { l[0].labels.pop(); }),
    'a removed category': edit((l) => { l.pop(); }),
    'another order': edit((l) => { l.reverse(); }),
    'labels in another order': edit((l) => { l[0].labels.reverse(); }),
    'a new category': edit((l) => { l.push({ name: 'New', slug: 'new', description: D, image: 'assets/img/topics/x.webp', labels: [] }); }),
    'a new section': edit((l) => { l[0].labels[1].sections.push({ name: 'New', short: 'New', slug: 'new', description: D, image: 'assets/img/heroes/x.webp' }); }),
    'a label put first': edit((l) => { l[0].labels.unshift({ name: 'New Label', slug: 'new-label', description: D }); }),
    'a label with a picture': edit((l) => { l[1].labels.push({ name: 'New Label', slug: 'new-label', description: D, image: 'assets/img/topics/educational-2560.webp' }); }),
    'a label with sections': edit((l) => { l[1].labels.push({ name: 'New Label', slug: 'new-label', description: D, sections: [] }); }),
    'a label without a description': edit((l) => { l[1].labels.push({ name: 'New Label', slug: 'new-label' }); }),
    'a slug that is taken': edit((l) => { l[1].labels.push({ name: 'Results', slug: 'results', description: D }); }),
    'a slug of a section': edit((l) => { l[1].labels.push({ name: 'Csee', slug: 'csee', description: D }); }),
    'the reserved slug': edit((l) => { l[1].labels.push({ name: 'Page', slug: 'page', description: D }); }),
    'a slug that is not one': edit((l) => { l[1].labels.push({ name: 'New Label', slug: 'New Label', description: D }); }),
    'a slug that is not the name\'s': edit((l) => { l[1].labels.push({ name: 'New Label', slug: 'other', description: D }); }),
    'the same new label twice': edit((l) => { l[1].labels.push({ name: 'New Label', slug: 'new-label', description: D }, { name: 'New Label', slug: 'new-label', description: D }); }),
    'markup in a text': edit((l) => { l[0].description = 'A <script>alert(1)</script> description of this category.'; }),
    'a text that is too long': edit((l) => { l[0].description = 'x'.repeat(601); }),
    'a text that is not text': edit((l) => { l[0].description = 5; }),
    'a new key': edit((l) => { l[0].short = 'Edu'; }),
    'a dropped key': edit((l) => { delete l[0].labels[2].short; }),
    'too many labels': edit((l) => { for (let i = 0; i < CATEGORY_LIMITS.labelsPerCategory + 1; i++) l[1].labels.push({ name: `Label ${i}`, slug: `label-${i}`, description: D }); }),
    'another layout': JSON.stringify(JSON.parse(edit((l) => { l[0].description = D; })), null, 4),
    'a newline at the end': `${edit((l) => { l[0].description = D; })}\n`,
    'not JSON': `${FILE.slice(0, -1)}`,
    'no change at all, another layout': JSON.stringify(LIST),
  };
  for (const [what, after] of Object.entries(bad)) {
    assert.throws(() => guardChange([file(after)], [], allowed), { message: `blocked: ${PATH}` }, what);
  }
  // the flag opens nothing else: every other path keeps its own rule
  assert.throws(() => guardChange([{ path: 'content/portals.json', contents: b64('{}') }], [], allowed), { message: 'blocked: content/portals.json' });
  assert.throws(() => guardChange([{ path: 'site.config.json', contents: b64(CONFIG.replace('Mayobe Bros', 'Other')) }], [], allowed), { message: 'blocked: site.config.json' });
  assert.throws(() => guardChange([], [PATH], allowed), { message: `blocked: ${PATH}` });
});

test('categories: the real content/categories.json keeps every byte through the editor', () => {
  const real = fs.readFileSync(new URL('../../content/categories.json', import.meta.url), 'utf8');
  const list = JSON.parse(real);
  assert.equal(applyCategoryEdits(real, { texts: [], labels: [] }), real, 'no change, no byte moved');
  // what GET shows, sent straight back, asks for no change
  assert.deepEqual(checkCategories(readCategories(list), list, {}), { texts: [], labels: [], fields: {} });
  // one description: one line
  const cat = list[0];
  const one = applyCategoryEdits(real, { texts: [{ addr: cat.slug, key: 'description', value: 'Another description for the first category of the site.' }], labels: [] });
  assert.equal(changedLines(real, one).length, 1);
  assert.equal(one.length - real.length, JSON.stringify('Another description for the first category of the site.').length - JSON.stringify(cat.description).length);
  // a label added to every category (with and without labels): exactly the bytes of the file written again in its own layout
  const entry = (i) => ({ name: `Test Label ${i}`, slug: `test-label-${i}`, description: 'A label that only this test adds to the file.' });
  const added = applyCategoryEdits(real, { texts: [], labels: list.map((c, i) => ({ category: c.slug, entry: entry(i) })) });
  const want = structuredClone(list);
  want.forEach((c, i) => c.labels.push(entry(i)));
  const tail = real.slice(real.trimEnd().length);
  assert.equal(added, JSON.stringify(want, null, 2) + tail);
  // and the guard takes exactly that from the route
  assert.doesNotThrow(() => guardChange([file(applyCategoryEdits(real, { texts: [], labels: [{ category: cat.slug, entry: entry(0) }] }))], [], { siteConfig: CONFIG, categoriesText: real, categoriesEdit: true }));
});
