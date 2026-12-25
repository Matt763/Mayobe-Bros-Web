// The private preview, offline: who gets it, what is taken out of the page, and that nothing of it can be kept or found by others.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, start } from '../../necta-worker/dev/world.mjs';
import { runnerApi } from '../../necta-worker/src/runner-api.js';
import { privatePage, newToken, PREVIEW_MS } from '../../necta-worker/src/preview.js';
import { pack } from '../lib/bundle.mjs';

const text = (s) => new TextEncoder().encode(s), JOB = '22222222-2222-4222-8222-222222222222';
const PIC = 'assets/posts/necta-csee-results-2031.webp', SHARE = 'assets/share/post-necta-csee-results-2031.jpg';
const PAGE = `<!doctype html><html><head><meta name="robots" content="index, follow"><meta name="referrer" content="origin">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'sha256-x=' https://www.googletagmanager.com https://static.cloudflareinsights.com; connect-src 'self' https://a.workers.dev https://*.google-analytics.com; frame-src https://challenges.cloudflare.com; img-src 'self' data: https://i.ytimg.com">
<meta property="og:image" content="https://mayobebros.com/${SHARE}?v=1"><script>/* theme */</script></head><body><img src="/${PIC}" srcset="/${PIC} 1400w">
<div data-rs data-exam="csee-2031" data-base="/results/data" data-pages="/results"></div><a href='/results/csee/s1001/2031/'>x</a><a href="/post/educational/results/necta-csee-results-2030/">2030</a>
<script src="/js/site.js?v=1" defer></script><script src="/js/stats.js?v=1" defer data-api="https://a.workers.dev"></script><script src="/js/reads.js"></script><script src="/js/subscribe.js?v=1" defer></script>
<script type="module" src="/js/results-app.js?v=2"></script><script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"x"}'></script></body></html>`;

async function ready() {
  const x = setup(), id = await start(x), token = newToken(), at = `runs/${id}/out/${JOB}`, asked = [];
  await x.env.WORK.put(`${at}/result.json`, JSON.stringify({ files: [PIC, SHARE, 'content/posts/a.md'] }));
  await x.env.WORK.put(`${at}/preview-0.bin`, pack([{ name: 'post.html', data: text(PAGE) }, { name: 'registry.json', data: text('{"v":1,"exams":["ours"]}') }]));
  await x.env.WORK.put(`${at}/files-0.bin`, pack([{ name: PIC, data: text('PIC') }, { name: 'content/posts/a.md', data: text('SECRET DRAFT') }]));
  await x.env.WORK.put(`${at}/packed-0.bin`, pack([{ name: 'csee-2031/s1001.txt', data: text('one') }]));
  await x.env.WORK.put(`${at}/packed-1.bin`, pack([{ name: 'csee-2031/meta.json', data: text('{"m":1}') }]));
  await x.env.DB.prepare("UPDATE necta_runs SET state = 'ready to preview', result = ?, preview = ?, preview_until = ?").bind(JOB, token, x.clock.t + PREVIEW_MS).run();
  x.deps.fetchImpl = async (u) => { asked.push(String(u)); return /csee-2030\/meta/.test(u) ? new Response('{"old":1}') : new Response('no', { status: 404 }); };
  const get = (rest, t = token, method = 'GET') => runnerApi(new Request(`https://mayobebros.com/necta-run/p/${t}/${rest}`, { method }), x.env, x.deps);
  return { x, id, token, get, asked };
}

test('the page is made private: no statistics, no sign-up, nothing from outside, data and links inside the preview', () => {
  const p = privatePage(PAGE, { base: '/B', files: [PIC, SHARE], until: Date.parse('2031-01-11T08:00:00Z') });
  assert.doesNotMatch(p, /stats\.js|reads\.js|subscribe\.js|beacon|googletagmanager|google-analytics|workers\.dev|challenges|index, follow|content="origin"/);
  assert.match(p, /<head>\s*<meta name="robots" content="noindex, nofollow, noarchive">\s*<meta name="referrer" content="no-referrer">/);
  assert.match(p, /script-src 'self' 'sha256-x=';/); assert.match(p, /frame-src 'none'/);
  for (const s of ['data-base="/B/results/data"', 'data-pages="/B/results"', "href='/B/results/csee/s1001/2031/'", `src="/B/site/${PIC}"`, `srcset="/B/site/${PIC} 1400w"`, `content="/B/site/${SHARE}?v=1"`, '/js/site.js?v=1', '/js/results-app.js?v=2', 'href="/post/educational/results/necta-csee-results-2030/"', '/* theme */']) assert.ok(p.includes(s), s);
  assert.match(p, /Preview, not published\. This private address works until Saturday.? (at )?11:00\./);
  assert.equal(p.match(/data-preview-bar/g).length, 1);
});
test('the address: 256 random bits; every answer is kept by nobody and found by nobody', async () => {
  assert.equal(new Set(Array.from({ length: 50 }, newToken)).size, 50);
  assert.match(newToken(), /^[A-Za-z0-9_-]{43}$/);
  const { get } = await ready();
  for (const [rest, type, body] of [['post/', /html/, /Preview, not published/], [`site/${PIC}`, /webp/, /^PIC$/], ['results/data/registry.json', /json/, /ours/], ['results/data/csee-2031/s1001.txt', /plain/, /^one$/], ['results/data/csee-2031/meta.json', /json/, /m/], ['results/data/csee-2030/meta.json', /json/, /old/]]) {
    const r = await get(rest);
    assert.equal(r.status, 200, rest);
    assert.match(r.headers.get('content-type'), type); assert.match(await r.text(), body);
    assert.equal(r.headers.get('cache-control'), 'no-store, private'); assert.match(r.headers.get('x-robots-tag'), /noindex/); assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  }
});
test('wrong, old, cancelled and replaced addresses all answer the same 404', async () => {
  const same = async (r) => { assert.equal(r.status, 404); assert.equal(await r.text(), 'Not found'); assert.match(r.headers.get('cache-control'), /no-store/); };
  const { x, get, token } = await ready();
  await same(await get('post/', newToken()));
  await same(await get('post/', token, 'POST'));
  x.clock.t += PREVIEW_MS; await same(await get('post/')); x.clock.t -= PREVIEW_MS;
  assert.equal((await get('post/')).status, 200);
  for (const s of ['cancelled', 'checking', 'live', 'paused']) { await x.env.DB.prepare('UPDATE necta_runs SET state = ?').bind(s).run(); await same(await get('post/')); }
});
test('only what belongs to the preview: no source files, no other folder, and this exam never from the live site', async () => {
  const { get, asked } = await ready();
  for (const rest of ['site/content/posts/a.md', 'site/assets/posts/other.webp', 'site/assets/../content/posts/a.md', 'result.json', 'site/.share-cards.json', 'results/data/../../result.json', 'results/data/csee-2031/s9999.txt', 'results/data/pages/x', 'out/result.json', 'post', 'results/']) assert.equal((await get(rest)).status, 404, rest);
  assert.ok(!asked.some((u) => /csee-2031|registry/.test(u)), asked.join());
});
test('a short failure of the live site is not remembered as "there is no such file"', async () => {
  const { x, get } = await ready(); x.deps.fetchImpl = async () => new Response('busy', { status: 503 });
  await assert.rejects(get('results/data/csee-2030/meta.json'));
});
test('the results server\'s own cache is never used', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../../necta-worker/src/preview.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /caches\b|\{[^}]*\bhandle\b[^}]*\} from/);
});
