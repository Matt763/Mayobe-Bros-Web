// CMS Worker (cms-worker/src/github.js, catalog.js): GitHub App sign-in, commits, runs and the site catalog,
// all against FakeGitHub (never the real API).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { appJwt, installationToken, gh, HeadMoved, setClock, resetTokenCache } from '../../cms-worker/src/github.js';
import { catalog, resetCatalogCache } from '../../cms-worker/src/catalog.js';

const enc = new TextEncoder();
const b64 = (s) => Buffer.from(s).toString('base64');
const unb64url = (s) => Buffer.from(s, 'base64url');

// One RSA key pair for the whole file (generation is slow-ish).
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const SEARCH = JSON.stringify([
  { s: 'first-post', t: 'First post', u: '/post/x/first-post/', e: 'An excerpt.', c: 'Education' },
  { s: 'second-post', t: 'Second post', u: '/post/x/second-post/', e: 'Another.', c: 'Education' },
]);

function files() {
  return new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', authors: [{ name: 'Mclean Mbaga', slug: 'mclean-mbaga' }] })],
    ['content/posts/first-post.md', '---\ntitle: First post\n---\nHello\n'],
    ['content/posts/second-post.md', '---\ntitle: Second post\n---\nWorld\n'],
    ['assets/posts/first-post.webp', new Uint8Array([82, 73, 70, 70, 0, 255, 1, 2])],
    ['data/search.json', SEARCH],
  ]);
}

let nowMs = Date.parse('2026-12-08T10:00:00Z');
function setup() {
  nowMs = Date.parse('2026-12-08T10:00:00Z');
  setClock(() => nowMs);
  resetTokenCache();
  resetCatalogCache();
  const fake = new FakeGitHub({ files: files(), now: () => nowMs });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  return { fake, env };
}

test('cms github: appJwt is RS256 over iat/exp/iss and verifies with the public key', async () => {
  const { env } = setup();
  const now = 1765188000;
  const jwt = await appJwt(env, now);
  const [h, p, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(unb64url(h)), { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(JSON.parse(unb64url(p)), { iat: now - 60, exp: now + 540, iss: '123456' });
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', pair.publicKey, unb64url(s), enc.encode(`${h}.${p}`));
  assert.equal(ok, true);
});

test('cms github: a PKCS#1 key is refused with the openssl hint; a missing key or app id throws', async () => {
  const { env } = setup();
  env.GH_APP_KEY = '-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----\n';
  await assert.rejects(appJwt(env, 1765188000), /openssl pkcs8 -topk8 -nocrypt/);
  env.GH_APP_KEY = undefined;
  await assert.rejects(appJwt(env, 1765188000), /GH_APP_KEY/);
  env.GH_APP_KEY = PEM;
  env.GH_APP_ID = undefined;
  await assert.rejects(appJwt(env, 1765188000), /GH_APP_ID/);
});

test('cms github: installation token is cached until 5 minutes before it expires', async () => {
  const { fake, env } = setup();
  const t1 = await installationToken(env);
  assert.match(t1, /^ghs_fake_/);
  const tokenCalls = () => fake.requests.filter((r) => r.url.includes('/access_tokens')).length;
  assert.equal(tokenCalls(), 1);
  const call = fake.requests[0];
  assert.equal(call.method, 'POST');
  assert.equal(call.url, 'https://api.github.com/app/installations/987/access_tokens');
  assert.equal(call.headers['user-agent'], 'mayobe-cms');
  assert.equal(call.headers['x-github-api-version'], '2022-11-28');
  assert.equal(call.headers.accept, 'application/vnd.github+json');
  assert.match(call.headers.authorization, /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);

  nowMs += 54 * 60 * 1000; // 54 minutes later: still more than 5 minutes left (the fake gives 60)
  assert.equal(await installationToken(env), t1);
  assert.equal(tokenCalls(), 1);
  nowMs += 2 * 60 * 1000; // 56 minutes: inside the last 5 minutes
  const t2 = await installationToken(env);
  assert.notEqual(t2, t1);
  assert.equal(tokenCalls(), 2);
});

test('cms github: headOid, tree and file read the branch; missing paths are null; binary text is null', async () => {
  const { fake, env } = setup();
  const g = gh(env);
  assert.equal(await g.headOid(), fake.head);
  const tree = await g.tree('content/posts');
  assert.deepEqual(tree.map((e) => [e.name, e.type]).sort(), [['first-post.md', 'blob'], ['second-post.md', 'blob']]);
  assert.match(tree[0].oid, /^[0-9a-f]{40}$/);
  assert.equal(await g.tree('nope/here'), null);
  const f = await g.file('content/posts/first-post.md');
  assert.equal(f.text, '---\ntitle: First post\n---\nHello\n');
  assert.match(f.oid, /^[0-9a-f]{40}$/);
  assert.equal(await g.file('content/posts/missing.md'), null);
  const bin = await g.file('assets/posts/first-post.webp');
  assert.equal(bin.text, null);
  const authed = fake.requests.filter((r) => r.url === 'https://api.github.com/graphql');
  assert.ok(authed.every((r) => r.headers.authorization === `Bearer ${fake.tokens.at(-1)}`));
});

test('cms github: commit sends ONE createCommitOnBranch with expectedHeadOid and base64 additions', async () => {
  const { fake, env } = setup();
  const g = gh(env);
  const head = await g.headOid();
  await installationToken(env);
  const before = fake.requests.length;
  const oid = await g.commit({
    headline: 'Publish: Third post',
    body: 'By the CMS.',
    additions: [{ path: 'content/posts/third-post.md', contents: b64('---\ntitle: Third\n---\nNew\n') }],
    deletions: ['content/posts/second-post.md'],
    expectedHeadOid: head,
  });
  assert.equal(fake.requests.length - before, 1);
  const sent = fake.requests.at(-1);
  assert.equal(sent.op, 'Commit');
  const input = sent.body.variables.input;
  assert.deepEqual(input.branch, { repositoryNameWithOwner: 'Matt763/Mayobe-Bros-Web', branchName: 'main' });
  assert.deepEqual(input.message, { headline: 'Publish: Third post', body: 'By the CMS.' });
  assert.equal(input.expectedHeadOid, head);
  assert.deepEqual(input.fileChanges.deletions, [{ path: 'content/posts/second-post.md' }]);
  assert.equal(input.fileChanges.additions[0].contents, b64('---\ntitle: Third\n---\nNew\n'));
  assert.equal(oid, fake.head);
  assert.notEqual(oid, head);
  assert.equal(fake.commits.length, 1);
  assert.equal((await g.file('content/posts/third-post.md')).text, '---\ntitle: Third\n---\nNew\n');
  assert.equal(await g.file('content/posts/second-post.md'), null);
  // The old head still reads the old tree.
  assert.equal((await g.file('content/posts/second-post.md', head)).text, '---\ntitle: Second post\n---\nWorld\n');
});

test('cms github: a stale head throws HeadMoved; other GraphQL errors carry no token', async () => {
  const { fake, env } = setup();
  const g = gh(env);
  const head = await g.headOid();
  fake.moveHead();
  await assert.rejects(
    g.commit({ headline: 'x', body: '', additions: [], deletions: ['site.config.json'], expectedHeadOid: head }),
    (e) => e instanceof HeadMoved,
  );
  assert.equal(fake.commits.length, 0);
  fake.failNext = 'Something broke';
  await assert.rejects(g.headOid(), (e) => {
    assert.ok(!(e instanceof HeadMoved));
    for (const t of fake.tokens) assert.ok(!e.message.includes(t));
    return true;
  });
});

test('cms github: runsFor, jobs and recentDurations use the Actions REST API', async () => {
  const { fake, env } = setup();
  const g = gh(env);
  const sha = fake.head;
  const id = fake.addRun(sha, { status: 'in_progress', jobs: [{ name: 'deploy', status: 'in_progress', conclusion: null, steps: [{ name: 'Build', status: 'completed', conclusion: 'success' }] }] });
  const r = await g.runsFor(sha);
  assert.equal(r.runs.length, 1);
  assert.deepEqual(Object.keys(r.runs[0]).sort(), ['conclusion', 'created_at', 'id', 'status', 'updated_at']);
  assert.equal(r.runs[0].id, id);
  assert.equal(r.runs[0].status, 'in_progress');
  assert.deepEqual((await g.runsFor('0'.repeat(40))).runs, []);
  const jobs = await g.jobs(id);
  assert.equal(jobs[0].name, 'deploy');
  assert.equal(jobs[0].steps[0].name, 'Build');
  assert.ok(fake.requests.some((q) => q.url === `https://api.github.com/repos/Matt763/Mayobe-Bros-Web/actions/workflows/deploy.yml/runs?head_sha=${sha}`));

  fake.addRun('a'.repeat(40), { status: 'completed', conclusion: 'success', created_at: '2026-12-08T09:00:00Z', run_started_at: '2026-12-08T09:00:10Z', updated_at: '2026-12-08T09:01:40Z' });
  fake.addRun('b'.repeat(40), { status: 'completed', conclusion: 'success', created_at: '2026-12-08T08:00:00Z', updated_at: '2026-12-08T08:02:00Z' });
  fake.addRun('c'.repeat(40), { status: 'completed', conclusion: 'failure', created_at: '2026-12-08T07:00:00Z', updated_at: '2026-12-08T07:09:00Z' });
  assert.deepEqual(await g.recentDurations(10), [90, 120]);
  assert.ok(fake.requests.some((q) => q.url === 'https://api.github.com/repos/Matt763/Mayobe-Bros-Web/actions/workflows/deploy.yml/runs?status=success&per_page=10'));
});

test('cms catalog: one query + search.json + token (<= 3 subrequests), then cached for the same head', async () => {
  const { fake, env } = setup();
  const c = await catalog(env);
  assert.ok(fake.requests.length <= 3, `subrequests: ${fake.requests.length}`);
  assert.equal(fake.requests.length, 3);
  assert.equal(c.headOid, fake.head);
  assert.deepEqual(c.categories, [{ slug: 'educational', name: 'Education' }]);
  assert.equal(c.config.name, 'Mayobe Bros');
  assert.deepEqual(c.authors, [{ name: 'Mclean Mbaga', slug: 'mclean-mbaga' }]);
  assert.deepEqual([...c.postFiles.keys()].sort(), ['first-post', 'second-post']);
  assert.match(c.postFiles.get('first-post'), /^[0-9a-f]{40}$/);
  assert.deepEqual([...c.assetNames], ['first-post.webp']);
  assert.deepEqual(c.titles.get('first-post'), { t: 'First post', u: '/post/x/first-post/', e: 'An excerpt.', c: 'Education' });

  const before = fake.requests.length;
  const again = await catalog(env);
  assert.equal(fake.requests.length - before, 1); // only the head check, token cached
  assert.deepEqual(again, c);
  // A hit hands out its own copy: changing it does not change the cache.
  assert.notEqual(again, c);
  again.postFiles.delete('first-post');
  again.assetNames.clear();
  again.titles.clear();
  again.config.name = 'Changed';
  again.authors.push({ name: 'X' });
  again.categories.push({ slug: 'y' });
  const third = await catalog(env);
  assert.deepEqual(third, c);

  fake.moveHead();
  const before2 = fake.requests.length;
  const moved = await catalog(env);
  assert.ok(fake.requests.length - before2 <= 3);
  assert.equal(moved.headOid, fake.head);
  assert.notEqual(moved, c);
});

test('cms catalog: missing search.json still gives a catalog with no titles', async () => {
  const { fake, env } = setup();
  fake.files.delete('data/search.json');
  const c = await catalog(env);
  assert.equal(c.titles.size, 0);
  assert.equal(c.postFiles.size, 2);
});

test('cms catalog: titles are cached 5 minutes on their own, so a deploy after a commit shows new titles', async () => {
  const { fake, env } = setup();
  const c1 = await catalog(env);
  assert.equal(c1.titles.has('third-post'), false);
  // A commit lands, but search.json is still the pre-deploy copy when the catalog is read.
  await gh(env).commit({
    headline: 'Publish: Third', body: '', expectedHeadOid: fake.head, deletions: [],
    additions: [{ path: 'content/posts/third-post.md', contents: b64('---\ntitle: Third\n---\n') }],
  });
  const c2 = await catalog(env);
  assert.ok(c2.postFiles.has('third-post'));
  assert.equal(c2.titles.has('third-post'), false);
  // The site deploys: search.json now lists the new post.
  const list = JSON.parse(fake.files.get('data/search.json'));
  list.push({ s: 'third-post', t: 'Third', u: '/post/x/third-post/', e: 'New.' });
  fake.files.set('data/search.json', JSON.stringify(list));
  nowMs += 4 * 60 * 1000;
  let before = fake.requests.length;
  assert.equal((await catalog(env)).titles.has('third-post'), false); // titles still fresh: not fetched again
  assert.equal(fake.requests.length - before, 1);
  nowMs += 2 * 60 * 1000; // past 5 minutes
  before = fake.requests.length;
  const c4 = await catalog(env);
  assert.deepEqual(c4.titles.get('third-post'), { t: 'Third', u: '/post/x/third-post/', e: 'New.' });
  assert.ok(fake.requests.length - before <= 3);
});

test('cms catalog: a failed search.json is not cached; the next call fetches it again', async () => {
  const { fake, env } = setup();
  const saved = fake.files.get('data/search.json');
  fake.files.delete('data/search.json');
  assert.equal((await catalog(env)).titles.size, 0);
  fake.files.set('data/search.json', saved);
  assert.equal((await catalog(env)).titles.size, 2);
});

test('cms catalog: two fakes with different files never share a cached catalog', async () => {
  const { env } = setup();
  const a = await catalog(env);
  // A second repository stand-in, no catalog cache reset in between.
  const other = files();
  other.set('content/posts/only-here.md', '---\ntitle: Only here\n---\n');
  other.delete('content/posts/first-post.md');
  const fake2 = new FakeGitHub({ files: other, now: () => nowMs });
  const env2 = makeEnv({ GITHUB: fake2, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  resetTokenCache(); // the cached token belongs to the first fake
  const b = await catalog(env2);
  assert.notEqual(a.headOid, b.headOid);
  assert.deepEqual([...b.postFiles.keys()].sort(), ['only-here', 'second-post']);
  assert.deepEqual([...a.postFiles.keys()].sort(), ['first-post', 'second-post']);
});

test('cms github: an error that echoes the token is scrubbed; a 401 drops the cached token', async () => {
  const { fake, env } = setup();
  const g = gh(env);
  await g.headOid();
  const token = fake.tokens.at(-1);
  fake.failNext = `Bad thing with ${token} inside`;
  await assert.rejects(g.headOid(), (e) => {
    assert.ok(!e.message.includes(token), e.message);
    return true;
  });
  fake.revokeTokens(); // GitHub no longer accepts the cached token
  await assert.rejects(g.headOid(), /401/);
  assert.equal(await g.headOid(), fake.head); // a fresh token is fetched
  assert.equal(fake.tokens.length, 2);
});
