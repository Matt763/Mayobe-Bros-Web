import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ADS_VALUE, AD_PAGES, AD_PLACEMENTS, AD_POOL_MAX, AD_SPOTS, AD_VERIFY_MAX, AD_VIDEO_LIMITS } from '../src/main/adsValue';
import { ROUTES, SITE_GROUPS, STATS_RANGES, STATS_SORTS, STATS_DIMS, STATS_SEARCH_BY, type RouteName } from '../src/main/routes';
import { createApi, cmsBaseUrl, MAX_RESPONSE } from '../src/main/api';

const TOKEN = 'T'.repeat(42) + 'A';
const KEY = 'K'.repeat(42) + 'A';
const BASE = 'http://127.0.0.1:8790';
const DEVICE_ID = 'D'.repeat(42) + 'A';
const CHALLENGE = 'C'.repeat(21) + 'A';

type Call = { url: string; init: RequestInit };

function jsonRes(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

function setup(answer: (c: Call) => Response | Promise<Response> = () => jsonRes({ ok: 1 }), clock = { t: 1_000_000 }) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer({ url, init });
  });
  const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => TOKEN as string | null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
  const emit = vi.fn();
  const derive = vi.fn(async () => KEY);
  const deviceId = vi.fn(async () => DEVICE_ID);
  const api = createApi({ baseUrl: BASE, fetch, vault, emit, device: 'test', deviceId, derive, now: () => clock.t });
  return { api, calls, fetch, vault, emit, derive, deviceId, clock };
}

async function signedIn(answer?: (c: Call) => Response | Promise<Response>) {
  const s = setup(answer);
  await s.api.restore({ lock: false }); // loads TOKEN from the vault
  // As the app does after every sign-in: which websites are there? Nothing goes to a website's own address before that has an
  // answer (test/siteTurn.test.ts). Here an older server answers "no list": one website, the addresses as they always were.
  s.fetch.mockImplementationOnce(async () => jsonRes({ error: 'not_found' }, 404));
  await s.api.site.load();
  s.fetch.mockClear();
  s.calls.length = 0;
  return s;
}

describe('ROUTES matches the server route table', () => {
  const src = readFileSync(fileURLToPath(new URL('../site/cms-worker/src/index.js', import.meta.url)), 'utf8');
  const server = [...src.matchAll(/\['(GET|POST|PUT|PATCH|DELETE)',\s*\/(.+?)\/,\s*\w+\]/g)].filter(([, , re]) => re.startsWith('^\\/v1\\/')).map(([, method, re]) => ({ method, re: new RegExp(re) })); // /passkey/ page routes are for browsers, not the app
  // NECTA Results' routes are in a file of their own, most of them written as one('<what comes after the run's number>')
  const nectaSrc = readFileSync(fileURLToPath(new URL('../site/cms-worker/src/necta.js', import.meta.url)), 'utf8');
  const nectaList = nectaSrc.slice(nectaSrc.indexOf('export const NECTA_ROUTES = ['));
  const necta = [...nectaList.matchAll(/\['(GET|POST)',\s*(?:\/(.+?)\/|one\('([^']+)'\)),\s*\w+\]/g)].map(([, method, re, rest]) => ({ method, re: new RegExp(re ?? `^/v1/necta/runs/([1-9][0-9]{0,8})/${rest}$`) }));
  const SAMPLE: Record<string, string> = {
    userId: '12', deviceId: '7', draftId: 'abcDEF_-12', sessionId: 'sess_ID-1', slug: 'my-post', name: 'cover.webp', n: '3', oid: 'a'.repeat(40), dim: 'country', secret: 'RESEND_API_KEY', plain: 'MAIL_FROM', passkeyId: '5', group: 'details', id: '12', which: 'cover', kind: 'comments',
  };
  // routes only a website of another kind has (its own table: site/cms-worker/src/wildlife.js), reached as /v1/sites/<site>/...
  const ONLY_OTHER_KIND = new Set(['audience', 'library.list', 'library.put', 'library.delete']);
  const wild = readFileSync(fileURLToPath(new URL('../site/cms-worker/src/wildlife.js', import.meta.url)), 'utf8');
  // ...and its pictures library, whose routes are in a file of their own (site/cms-worker/src/wildlife-media.js)
  const wildMedia = readFileSync(fileURLToPath(new URL('../site/cms-worker/src/wildlife-media.js', import.meta.url)), 'utf8');
  const otherKind = [...`${wild}\n${wildMedia}`.matchAll(/\['(GET|POST|PUT|PATCH|DELETE)',\s*\/(.+?)\/,\s*[\w()]+\]/g)].map(([, method, re]) => ({ method, re: new RegExp(re) }));
  const fill = (path: string) => path.replace(/:(\w+)/g, (_m, k: string) => SAMPLE[k] ?? `MISSING_${k}`);

  it('parses the server list', () => {
    expect(server.length).toBeGreaterThan(30);
    // every route regex literal in the file was understood (a route written in another form fails here)
    expect(server.length).toBe(src.match(/\/\^\\\/v1\\\//g)?.length);
  });
  it('the pictures library of the other kind of website has an entry for each of its three routes', () => {
    const media = [...wildMedia.matchAll(/\['(GET|PUT|DELETE)',\s*\/(.+?)\/,\s*\w+\]/g)].map(([, method, re]) => ({ method, re: new RegExp(re) }));
    expect(media).toHaveLength(3);
    for (const s of media) {
      const hits = Object.entries(ROUTES).filter(([, r]) => r.method === s.method && s.re.test(fill(r.path)));
      expect(hits.map(([n]) => n), `${s.method} ${s.re}`).toHaveLength(1);
    }
  });
  it('NECTA Results: the server list is used, and every line of it was understood', () => {
    expect(src).toContain('...NECTA_ROUTES,');
    expect(nectaSrc).toContain('const one = (rest) => new RegExp(`^/v1/necta/runs/([1-9][0-9]{0,8})/${rest}$`);');
    expect(necta).toHaveLength(nectaList.match(/^  \['/gm)?.length ?? 0);
    expect(necta).toHaveLength(Object.keys(ROUTES).filter((n) => n.startsWith('necta.')).length);
  });
  it('every server route has exactly one entry', () => {
    for (const s of [...server, ...necta]) {
      const hits = Object.entries(ROUTES).filter(([, r]) => r.method === s.method && s.re.test(fill(r.path)));
      expect(hits.map(([n]) => n), `${s.method} ${s.re}`).toHaveLength(1);
    }
  });
  it('every entry is a server route', () => {
    for (const [name, r] of Object.entries(ROUTES)) {
      expect(fill(r.path), name).not.toMatch(/MISSING_/);
      const hits = (ONLY_OTHER_KIND.has(name) ? otherKind : [...server, ...necta]).filter((s) => s.method === r.method && s.re.test(fill(r.path)));
      expect(hits, name).toHaveLength(1);
    }
  });
});

describe('call', () => {
  it('rejects an unknown route name', async () => {
    const { api, fetch } = await signedIn();
    await expect(api.call('nope' as RouteName)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('validates the body before any request', async () => {
    const { api, fetch } = await signedIn();
    await expect(api.call('team.invite', {}, { role: 'owner' })).rejects.toThrow();
    await expect(api.call('team.invite', {}, { email: 'a@b.co', name: 'Ann', role: 'owner' })).rejects.toThrow();
    await expect(api.call('team.patch', { userId: '../x' }, { active: true })).rejects.toThrow();
    await expect(api.call('drafts.create', {}, { slug: '', data: {}, body: '', clientKey: 'short' })).rejects.toThrow();
    await expect(api.call('drafts.create', {}, { fromLive: 'a', clientKey: 'k'.repeat(20) })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('publish carries the reason and, after a conflict, the live blob id it publishes over', async () => {
    const { api, fetch } = await signedIn();
    await expect(api.call('drafts.publish', { draftId: 'd1' }, { rev: 1, reason: 'x', baseBlob: 'nope' })).rejects.toThrow();
    await expect(api.call('drafts.publish', { draftId: 'd1' }, { rev: 1, baseBlob: 'A'.repeat(40) })).rejects.toThrow();
    await expect(api.call('drafts.publish', { draftId: 'd1' }, { rev: 1, other: 1 })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(jsonRes({ commit: 'c'.repeat(40), url: 'https://mayobebros.com/post/a/b/' }));
    await api.call('drafts.publish', { draftId: 'd1' }, { rev: 3, reason: 'A reason of some length.', baseBlob: 'a'.repeat(40) });
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ rev: 3, reason: 'A reason of some length.', baseBlob: 'a'.repeat(40) });
  });

  it('publish as a new post (the post it came from is gone) sends asNew: true and nothing else for it', async () => {
    const { api, fetch } = await signedIn();
    await expect(api.call('drafts.publish', { draftId: 'd1' }, { rev: 1, asNew: 'yes' })).rejects.toThrow();
    await expect(api.call('drafts.publish', { draftId: 'd1' }, { rev: 1, asNew: false })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(jsonRes({ commit: 'c'.repeat(40), url: 'https://mayobebros.com/post/a/b/' }));
    await api.call('drafts.publish', { draftId: 'd1' }, { rev: 2, reason: 'A reason of some length.', asNew: true });
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ rev: 2, reason: 'A reason of some length.', asNew: true });
  });

  it('publish needs the draft revision: a positive whole number, in every call (hardening 2026-12-14)', async () => {
    const { api, fetch } = await signedIn();
    for (const bad of [undefined, {}, { rev: 0 }, { rev: -1 }, { rev: 1.5 }, { rev: '3' }, { rev: null }, { rev: 3_000_000_000 }]) {
      await expect(api.call('drafts.publish', { draftId: 'd1' }, bad as never)).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(jsonRes({ commit: 'c'.repeat(40) }));
    await api.call('drafts.publish', { draftId: 'd1' }, { rev: 7 });
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ rev: 7 });
  });

  it('every JSON body is sent as application/json; a 429 with Retry-After says how long to wait', async () => {
    const { api, fetch } = await signedIn();
    fetch.mockResolvedValueOnce(jsonRes({ commit: 'c'.repeat(40) }));
    await api.call('drafts.publish', { draftId: 'd1' }, { rev: 1 });
    expect(new Headers(fetch.mock.calls[0][1].headers).get('content-type')).toBe('application/json');
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '37' } }));
    const r = await api.call('drafts.publish', { draftId: 'd1' }, { rev: 1 });
    expect(r).toMatchObject({ ok: false, status: 429, error: 'rate_limited', retryAfter: 37 });
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429, headers: { 'retry-after': '99999999' } }));
    expect(await api.call('drafts.publish', { draftId: 'd1' }, { rev: 1 })).not.toHaveProperty('retryAfter');
  });

  it('the two versions in a 409 live_changed answer keep their line breaks; other refusal text is flattened', async () => {
    const { api, fetch } = await signedIn();
    const draft = { data: { title: 'T' }, body: 'line one\n\n## Heading\nline three' };
    fetch.mockResolvedValueOnce(jsonRes({ error: 'live_changed', draft, live: { oid: 'a'.repeat(40), data: {}, body: 'live one\nlive two' }, message: 'a\nb' }, 409));
    const r = await api.call('drafts.publish', { draftId: 'd1' }, { rev: 1 });
    expect(r).toMatchObject({ ok: false, status: 409, error: 'live_changed', draft, live: { body: 'live one\nlive two' } });
    expect((r as { message?: string }).message).toBe('a b');
  });

  it('a new post carries its request key to the server', async () => {
    const { api, fetch } = await signedIn();
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'd1' }), { status: 201, headers: { 'content-type': 'application/json' } }));
    await api.call('drafts.create', {}, { slug: '', data: {}, body: '', clientKey: 'k'.repeat(20) + '_-AZ09' });
    expect(JSON.parse(String(fetch.mock.calls[0][1].body)).clientKey).toBe('k'.repeat(20) + '_-AZ09');
  });

  it('an unpublish carries a mode and a short note to the server, and refuses anything else before a request', async () => {
    const { api, fetch } = await signedIn();
    fetch.mockResolvedValueOnce(jsonRes({ commit: 'a'.repeat(40) }));
    await api.call('posts.unpublish', { slug: 'first-post' }, { mode: 'review', note: 'We are checking one figure.' });
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ mode: 'review', note: 'We are checking one figure.' });
    fetch.mockClear();
    for (const body of [{ mode: 'gone' }, { mode: 'review', note: 'x'.repeat(141) }, { mode: 'review', extra: 1 }, { note: 5 }]) {
      await expect(api.call('posts.unpublish', { slug: 'first-post' }, body)).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('the first website\'s pictures: the list (one folder or all) and the removal of one article picture by its file name', async () => {
    const { api, calls, fetch } = await signedIn();
    await api.call('assets.list', {});
    await api.call('assets.list', { folder: 'heroes' });
    await api.call('assets.delete', { name: 'old-cover-2.webp' });
    expect(calls.map((c) => `${c.init.method} ${c.url.slice(BASE.length)}`)).toEqual(['GET /v1/library', 'GET /v1/library?folder=heroes', 'DELETE /v1/library/assets/posts/old-cover-2.webp']);
    fetch.mockClear();
    await expect(api.call('assets.list', { folder: 'logos' })).rejects.toThrow();
    await expect(api.call('assets.list', { site: 'wildlife' })).rejects.toThrow();
    for (const name of ['', '..', 'a/b.webp', '../x.webp', 'a.png', 'A.webp', 'a--b.webp', 'a.b.webp', 'con.webp', `${'x'.repeat(121)}.webp`]) await expect(api.call('assets.delete', { name }), name).rejects.toThrow();
    await expect(api.call('assets.delete', { name: 'a.webp' }, {})).rejects.toThrow(); // no body is expected
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a save of the first website\'s categories carries the whole list (longer than one field), up to the server\'s limit', async () => {
    const { api, fetch } = await signedIn();
    const d = 'A description of about sixty characters, like the real ones are. ';
    const list = Array.from({ length: 7 }, (_c, i) => ({ slug: `cat-${i}`, description: d.repeat(3), labels: Array.from({ length: 6 }, (_l, j) => ({ slug: `l-${i}-${j}`, description: d.repeat(3), sections: Array.from({ length: 6 }, (_s, k) => ({ slug: `s-${i}-${j}-${k}`, description: d })) })) }));
    expect(JSON.stringify(list).length).toBeGreaterThan(20_000); // more than one field may hold
    expect(JSON.stringify(list).length).toBeLessThan(64 * 1024); // what the server reads of a settings save (site-settings.js BODY_MAX)
    fetch.mockResolvedValueOnce(jsonRes({ state: 'unchanged', group: 'categories' }));
    expect((await api.call('site.put', { group: 'categories' }, { rev: 'a'.repeat(32), values: { categories: list } })).ok).toBe(true);
    expect(JSON.parse(String(fetch.mock.calls[0][1].body)).values.categories).toHaveLength(7);
    await expect(api.call('site.put', { group: 'categories' }, { rev: 'a'.repeat(32), values: { categories: 'x'.repeat(120_001) } })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('a website settings save accepts every group the server knows, and no other', async () => {
    const { api, fetch } = await signedIn();
    // the first website's groups (settings-schema.js) and the "wildlife" kind's (wildlife-site.js WILDLIFE_GROUPS)
    const wildGroups = Object.keys((await import(fileURLToPath(new URL('../site/cms-worker/src/wildlife-site.js', import.meta.url))) as { WILDLIFE_GROUPS: Record<string, unknown> }).WILDLIFE_GROUPS);
    expect(wildGroups).toEqual(['details', 'social', 'home', 'slides', 'videos', 'categories', 'ads']);
    const mayobeGroups = Object.entries((await import(fileURLToPath(new URL('../site/cms-worker/src/settings-schema.js', import.meta.url))) as { GROUPS: Record<string, { own?: boolean }> }).GROUPS).filter(([, g]) => !g.own).map(([k]) => k);
    expect(mayobeGroups).toEqual(['details', 'contact', 'home', 'construction', 'switches', 'ads']);
    const groups = [...new Set([...mayobeGroups, ...wildGroups])];
    expect([...SITE_GROUPS].sort()).toEqual([...groups].sort());
    for (const group of groups) {
      fetch.mockResolvedValueOnce(jsonRes({ state: 'unchanged', group }));
      await api.call('site.put', { group }, { rev: 'a'.repeat(16), values: {} });
    }
    expect(fetch).toHaveBeenCalledTimes(groups.length);
    for (const group of ['adsense', 'media', '', '../details', 'Details']) await expect(api.call('site.put', { group }, { rev: 'a'.repeat(16), values: {} })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(groups.length);
  });

  it("the ads setting: what the websites' own rules accept passes, a pasted tag or an unknown field never does", async () => {
    const at = (p: string) => import(fileURLToPath(new URL(`../site/scripts/${p}`, import.meta.url)));
    const rules = await at('lib/ads-config.mjs');
    const fx = await at('tests/fixtures/ads-setting.mjs');
    // the copied lists are the websites' own
    expect([...AD_PLACEMENTS]).toEqual(Object.keys(rules.PLACEMENTS));
    expect([...AD_PAGES]).toEqual(rules.PAGE_KINDS);
    expect([...AD_SPOTS]).toEqual(rules.SIDE_SPOTS);
    expect(Object.fromEntries(Object.entries(AD_VIDEO_LIMITS).map(([k, [least, most]]) => [k, { least, most }]))).toEqual(Object.fromEntries(Object.entries(rules.VIDEO_LIMITS as Record<string, { least: number; most: number }>).map(([k, l]) => [k, { least: l.least, most: l.most }])));
    expect([AD_POOL_MAX, AD_VERIFY_MAX]).toEqual([rules.POOL_MAX, rules.VERIFY_MAX]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const make = (change: (d: any) => void = () => {}) => { const d = structuredClone(fx.fullSetting()); change(d); return d; };
    const good = {
      nothing: rules.adsDefaults(),
      everything: make(),
      pool: make((d) => { d.layout = 'auto'; d.pool = [fx.AB(728, 90), fx.AN, fx.CB(300, 250), fx.OTHER(), { network: 'other', format: 'native', name: 'ExoClick', parts: fx.OTHER().parts }]; d.side = { phone: ['middle', 'end'], desktop: ['top', 'end', 'middle', 'low'] }; }),
      page: make((d) => { d.auto.other = { on: true, tag: fx.OTHER_PAGE }; d.verify = [{ name: 'monetag', content: 'abc123def456' }]; }),
      frame: make((d) => { d.pool = [{ network: 'other', format: 'banner', name: 'A-ADS', width: 300, height: 250, parts: [{ el: 'iframe', src: 'https://ad.example.net/2222222/?size=300x250', attrs: { width: '300', height: '250', scrolling: 'no' } }] }]; }),
      short: make((d) => { delete d.units.legalEnd; }),
      push: make((d) => { d.auto.socialBar.tag = { network: 'adcash', format: 'inpagepush', zone: '1234567', maxAds: 2 }; }),
    };
    for (const [name, v] of Object.entries(good)) {
      expect(rules.checkAds(v), name).toEqual({ ok: true, errors: {} });
      expect(ADS_VALUE.safeParse(v).success, name).toBe(true);
    }
    const other = (part: unknown) => make((d) => { d.pool = [{ ...fx.OTHER(), parts: [part] }]; });
    const bad: Record<string, unknown> = {
      text: '<script src="https://x.example.net/a.js"></script>', list: [], none: null,
      extra: { ...make(), html: '<b>' },
      missing: make((d) => { delete d.pool; }),
      layout: make((d) => { d.layout = 'clever'; }),
      amount: make((d) => { d.amount = 'max'; }),
      page: make((d) => { d.pages.results = true; }),
      place: make((d) => { d.units.header = { phone: null, desktop: null }; }),
      spot: make((d) => { d.side.phone = ['middle', 'middle']; }),
      many: make((d) => { d.pool = Array.from({ length: 31 }, (_, i) => ({ ...fx.CB(), zone: String(1000000 + i) })); }),
      markup: make((d) => { d.pool = [{ ...fx.AB(), html: '<b>' }]; }),
      host: make((d) => { d.pool = [{ ...fx.AB(), host: 'evil.example.com/x' }]; }),
      http: other({ el: 'script', src: 'http://a.example.net/x.js', attrs: {} }),
      user: other({ el: 'script', src: 'https://me@a.example.net/x.js', attrs: {} }),
      handler: other({ el: 'script', src: 'https://a.example.net/x.js', attrs: { onload: 'run' } }),
      style: other({ el: 'div', attrs: { style: 'position:fixed' } }),
      own: other({ el: 'ins', attrs: { 'data-ads-slot': 'x' } }),
      program: other({ el: 'script', text: 'alert(1)', attrs: {} }),
      google: other({ el: 'push', list: 'adsbygoogle', value: {} }),
      deep: other({ el: 'push', list: 'AdProvider', value: { a: { b: { c: { d: 1 } } } } }),
      adsense: make((d) => { d.pool = [{ ...fx.OTHER(), name: 'AdSense' }]; }),
      video: make((d) => { d.video.perVisit = 500; }),
    };
    for (const [name, v] of Object.entries(bad)) {
      expect(rules.checkAds(v).ok, name).toBe(false);
      expect(ADS_VALUE.safeParse(v).success, name).toBe(false);
    }
    // and on the way out: refused before any request, whatever the group named beside it
    const { api, fetch } = await signedIn();
    for (const group of ['ads', 'details'] as const) await expect(api.call('site.put', { group }, { rev: 'a'.repeat(16), values: { ads: bad.markup } })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(jsonRes({ state: 'unchanged', group: 'ads' }));
    expect((await api.call('site.put', { group: 'ads' }, { rev: 'a'.repeat(16), values: { ads: good.pool } })).ok).toBe(true);
    expect(JSON.parse(String(fetch.mock.calls[0][1].body)).values.ads).toEqual(good.pool);
  });

  it('refuses slugs that are not the site slug shape, before any request', async () => {
    const { api, fetch } = await signedIn();
    for (const slug of ['.', '..', 'a/b', 'A', 'a b', '-a', 'a--b', 'a'.repeat(201), '']) {
      await expect(api.call('posts.get', { slug })).rejects.toThrow();
      await expect(api.call('posts.unpublish', { slug })).rejects.toThrow();
      await expect(api.call('posts.delete', { slug })).rejects.toThrow();
      if (slug !== '') await expect(api.call('status', { oid: 'a'.repeat(40), slug })).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stats routes: only the server's whitelisted values, checked before any request", async () => {
    const { api, fetch } = await signedIn();
    const bad: [RouteName, Record<string, unknown>][] = [
      ['stats.dim', { dim: 'ip' }],
      ['stats.dim', { dim: 'country', range: 'x' }],
      ['stats.dim', { dim: '../quality' }],
      ['stats.dim', { dim: 'COUNTRY' }],
      ['stats.dim', {}],
      ['stats.post', { slug: '../x' }],
      ['stats.post', { slug: 'a/b' }],
      ['stats.post', { slug: 'my-post', range: 'forever' }],
      ['stats.overview', { range: 'x' }],
      ['stats.overview', { range: 'week', extra: '1' }],
      ['stats.overview', { range: 'week&sort=best' }],
      ['stats.overview', { range: 'since-publish' }],
      ['stats.realtime', { range: 'today' }],
      ['stats.posts', { sort: 'views' }],
      ['stats.posts', { range: 'week', sort: 'best', slug: 'my-post' }],
      ['stats.events', { range: 'since-publish' }],
      ['stats.searchTerms', { q: 'x' }],
      ['stats.notfound', { range: ['week'] }],
      ['stats.quality', { range: 'month', path: '/v1/team' }],
      ['stats.search', { range: 'week', by: 'ip' }],
      ['stats.search', { range: 'week', by: 'page&x=1' }],
      ['stats.search', { range: 'since-publish' }],
      ['stats.search', { range: 'week', by: 'page', extra: '1' }],
      ['stats.indexing', { range: 'week' }],
      ['stats.speed', { range: 'forever' }],
      ['stats.speed', { range: 'week', by: 'page' }],
      ['stats.speed', { range: 'week&x=1' }],
      ['stats.cloudflareDims', {}],
      ['stats.cloudflareDims', { dim: 'ip' }],
      ['stats.cloudflareDims', { dim: 'page', range: 'forever' }],
      ['stats.cloudflareDims', { dim: 'page&x=1' }],
      ['stats.cloudflareDims', { dim: 'country', range: 'week', from: '2026-12-01' }],
      ['stats.speed', { range: 'week', extra: '1' }],
    ];
    for (const [n, p] of bad) {
      expect(ROUTES[n], n).toBeTruthy(); // refused for its value, not as an unknown route
      await expect(api.call(n, p), `${n} ${JSON.stringify(p)}`).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('stats routes: good values go out as the server expects them', async () => {
    const { api, calls } = await signedIn(() => jsonRes({}));
    await api.call('stats.overview', { range: 'today' });
    await api.call('stats.overview', {});
    await api.call('stats.realtime');
    await api.call('stats.posts', { range: 'month', sort: 'rising' });
    await api.call('stats.post', { slug: 'my-post', range: 'since-publish' });
    await api.call('stats.dim', { dim: 'utm_campaign', range: 'year' });
    await api.call('stats.dim', { dim: 'section', range: 'all' });
    await api.call('stats.events', { range: 'week' });
    await api.call('stats.searchTerms', { range: 'week' });
    await api.call('stats.notfound', { range: 'week' });
    await api.call('stats.quality', { range: 'month' });
    await api.call('stats.search', { range: 'month', by: 'query' });
    await api.call('stats.search', { by: 'page' });
    await api.call('stats.indexing');
    await api.call('stats.speed', { range: 'year' });
    await api.call('stats.speed');
    await api.call('stats.cloudflareDims', { dim: 'page', range: 'month' });
    await api.call('stats.cloudflareDims', { dim: 'country' });
    expect(calls.map((c) => c.url.slice(BASE.length))).toEqual([
      '/v1/stats/overview?range=today',
      '/v1/stats/overview',
      '/v1/stats/realtime',
      '/v1/stats/posts?range=month&sort=rising',
      '/v1/stats/post/my-post?range=since-publish',
      '/v1/stats/dim/utm_campaign?range=year',
      '/v1/stats/dim/section?range=all',
      '/v1/stats/events?range=week',
      '/v1/stats/search-terms?range=week',
      '/v1/stats/notfound?range=week',
      '/v1/stats/quality?range=month',
      '/v1/stats/search?range=month&by=query',
      '/v1/stats/search?by=page',
      '/v1/stats/indexing',
      '/v1/stats/speed?range=year',
      '/v1/stats/speed',
      '/v1/stats/cloudflare/dims?dim=page&range=month',
      '/v1/stats/cloudflare/dims?dim=country',
    ]);
    for (const c of calls) expect(c.init.method).toBe('GET');
  });

  it("stats whitelists equal the server's (stats/routes.js and stats/rollup.js)", () => {
    const routesSrc = readFileSync(fileURLToPath(new URL('../site/cms-worker/src/stats/routes.js', import.meta.url)), 'utf8');
    const rollupSrc = readFileSync(fileURLToPath(new URL('../site/cms-worker/src/stats/rollup.js', import.meta.url)), 'utf8');
    const list = (text: string, name: string) => {
      const start = text.indexOf(`export const ${name} = Object.freeze([`);
      expect(start, name).toBeGreaterThanOrEqual(0);
      const body = text.slice(start, text.indexOf(']', start));
      return [...body.matchAll(/'([^']+)'/g)].map((x) => x[1]);
    };
    expect([...STATS_RANGES]).toEqual(list(routesSrc, 'RANGES'));
    expect([...STATS_SORTS]).toEqual(list(routesSrc, 'SORTS'));
    expect([...STATS_SEARCH_BY]).toEqual([...routesSrc.match(/const SEARCH_BY = Object\.freeze\(\[([^\]]*)\]/)![1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
    expect(routesSrc).toContain("export const STAT_DIMS = Object.freeze([...DIMS, 'landing', 'section']);");
    expect([...STATS_DIMS]).toEqual([...list(rollupSrc, 'DIMS'), 'landing', 'section']);
  });

  it('refuses routes that carry password keys (only main uses those)', async () => {
    const { api, fetch } = await signedIn();
    for (const n of ['auth.salt', 'auth.login', 'auth.unlock', 'setup.accept', 'me.password'] as RouteName[]) {
      await expect(api.call(n, {}, {})).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('adds the token, encodes params, sends JSON, no redirects, with a timeout', async () => {
    const { api, calls } = await signedIn(() => jsonRes({ id: 3, role: 'admin' }));
    const r = await api.call('team.patch', { userId: '3' }, { role: 'admin' });
    expect(r).toEqual({ ok: true, data: { id: 3, role: 'admin' } });
    const [c] = calls;
    expect(c.url).toBe(`${BASE}/v1/team/3`);
    expect(c.init.method).toBe('PATCH');
    expect(c.init.redirect).toBe('error');
    expect(c.init.signal).toBeInstanceOf(AbortSignal);
    const h = new Headers(c.init.headers);
    expect(h.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(h.get('content-type')).toBe('application/json');
    expect(JSON.parse(String(c.init.body))).toEqual({ role: 'admin' });
  });

  it('puts params that are not in the path into the query string, encoded', async () => {
    const { api, calls } = await signedIn(() => jsonRes({}));
    await api.call('posts.get', { slug: 'my-post' });
    await api.call('audit', { before: '12', limit: '50' });
    await api.call('status', { oid: 'a'.repeat(40), slug: 'my-post' });
    expect(calls.map((c) => c.url)).toEqual([
      `${BASE}/v1/posts/my-post`,
      `${BASE}/v1/audit?before=12&limit=50`,
      `${BASE}/v1/status/${'a'.repeat(40)}?slug=my-post`,
    ]);
  });

  it('a 401 on a signed-in route clears the token and the vault and tells every window', async () => {
    let n = 0;
    const { api, vault, emit, calls } = await signedIn(() => (n++ === 0 ? jsonRes({ error: 'session_expired' }, 401) : jsonRes({})));
    const r = await api.call('me.get');
    expect(r).toMatchObject({ ok: false, status: 401, error: 'session_expired' });
    expect(vault.clear).toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith('app:signed-out');
    expect(api.signedIn()).toBe(false);
    const again = await api.call('me.get');
    expect(again).toMatchObject({ ok: false, error: 'signed_out' });
    expect(calls).toHaveLength(1); // no request without a token
  });

  it('a session ended by deactivation or a removed device signs out with its own event', async () => {
    for (const [error, event] of [['account_off', 'app:account-off'], ['device_removed', 'app:device-removed']] as const) {
      const { api, vault, emit } = await signedIn(() => jsonRes({ error }, 401));
      const r = await api.call('me.sessions');
      expect(r).toMatchObject({ ok: false, status: 401, error });
      expect(vault.clear).toHaveBeenCalled();
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith(event);
      expect(api.signedIn()).toBe(false);
    }
  });

  it('new backup OTPs: the password becomes a key in main, sent with the authenticator OTP only', async () => {
    const { api, calls, derive } = await signedIn(({ url }) => {
      if (url.endsWith('/v1/me')) return jsonRes({ email: 'a@b.co' });
      if (url.endsWith('/v1/auth/salt')) return jsonRes({ salt: 'S'.repeat(21) + 'A', kdf: { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 } });
      return jsonRes({ recoveryCodes: ['AAAA-BBBB'] });
    });
    const r = await api.call('me.recovery', {}, { password: 'my secret password', totp: '123456' });
    expect(r).toEqual({ ok: true, data: { recoveryCodes: ['AAAA-BBBB'] } });
    expect(derive).toHaveBeenCalledTimes(1);
    const last = calls.at(-1)!;
    expect(last.url).toBe(`${BASE}/v1/me/recovery`);
    expect(JSON.parse(String(last.init.body))).toEqual({ key: KEY, totp: '123456' });
    expect(JSON.stringify(calls)).not.toContain('my secret password');
    // a backup OTP is no proof here, and both fields are needed
    await expect(api.call('me.recovery', {}, { password: 'x', backup: 'AAAA-BBBB' })).rejects.toThrow();
    await expect(api.call('me.recovery', {}, { password: 'x' })).rejects.toThrow();
  });

  it('returns 403/404/409/422 answers with their fields', async () => {
    const { api } = await signedIn(() => jsonRes({ error: 'invalid', fields: { name: 'Name is required.' }, ok: true, status: 1 }, 422));
    const r = await api.call('me.profile', {}, { name: '', slug: 'x', roleLine: 'x', bio: 'x' });
    expect(r).toEqual({ ok: false, status: 422, error: 'invalid', fields: { name: 'Name is required.' } });
  });

  it('turns a network failure into an answer', async () => {
    const { api } = await signedIn(() => { throw new TypeError('fetch failed'); });
    expect(await api.call('me.get')).toEqual({ ok: false, status: 0, error: 'network' });
  });

  it('refuses answers over 2 MB', async () => {
    const big = 'x'.repeat(MAX_RESPONSE + 10);
    const { api } = await signedIn(() => new Response(JSON.stringify({ big }), { headers: { 'content-type': 'application/json' } }));
    expect(await api.call('site')).toMatchObject({ ok: false, error: 'too_large' });
  });

  it('sends WebP bytes for picture uploads and gets bytes back', async () => {
    const webp = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80]);
    const { api, calls } = await signedIn((c) => (c.init.method === 'GET' ? new Response(webp, { headers: { 'content-type': 'image/webp' } }) : jsonRes({ path: 'assets/posts/a.webp' })));
    expect(await api.call('media.put', { draftId: 'abc', name: 'a.webp' }, webp)).toEqual({ ok: true, data: { path: 'assets/posts/a.webp' } });
    expect(new Headers(calls[0].init.headers).get('content-type')).toBe('image/webp');
    const got = await api.call('media.get', { draftId: 'abc', name: 'a.webp' });
    expect(got.ok && got.data).toEqual(webp);
    await expect(api.call('media.put', { draftId: 'abc', name: 'a.webp' }, { not: 'bytes' })).rejects.toThrow();
  });

  it('while locked, nothing is sent until unlock', async () => {
    const { api, fetch } = await signedIn();
    api.lock();
    expect(await api.call('me.get')).toMatchObject({ ok: false, error: 'locked' });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('server-side limits', () => {
  const answering = (rest: (c: Call) => Response) => (c: Call) => {
    const p = new URL(c.url).pathname;
    if (p === '/v1/me') return jsonRes({ email: 'a@b.co' });
    if (p === '/v1/auth/salt') return jsonRes({ salt: 'S'.repeat(21) + 'A', kdf: { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 } });
    return rest(c);
  };

  it('a session locked by the server (idle over 1 hour) locks the app instead of signing out', async () => {
    const { api, emit, vault } = await signedIn(() => jsonRes({ error: 'locked' }, 401));
    expect(await api.call('me.get')).toMatchObject({ ok: false, status: 401, error: 'locked' });
    expect(api.signedIn()).toBe(true);
    expect(api.isLocked()).toBe(true);
    expect(vault.clear).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('app:locked');
  });

  it('24 hours after the full sign-in the session ends with its own event', async () => {
    const { api, emit } = await signedIn(() => jsonRes({ error: 'session_ended', reason: 'daily' }, 401));
    expect(await api.call('me.get')).toMatchObject({ ok: false, error: 'session_ended', reason: 'daily' });
    expect(api.signedIn()).toBe(false);
    expect(emit).toHaveBeenCalledWith('app:session-daily');
  });

  it('a wrong OTP on a signed-in check (password change) does not sign out', async () => {
    for (const error of ['totp_wrong', 'totp_used', 'backup_wrong', 'otp_needed']) {
      const { api, emit } = await signedIn(answering(() => jsonRes({ error }, 401)));
      expect(await api.changePassword('TesT.Pass123', 'TesT.Pass456', '123456')).toMatchObject({ ok: false, error });
      expect(api.signedIn(), error).toBe(true);
      expect(emit).not.toHaveBeenCalled();
    }
  });

  it('the owner unlocks a member; a new authenticator starts with the password and a backup OTP', async () => {
    const { api, calls } = await signedIn(answering(() => jsonRes({ ok: true })));
    expect(await api.call('team.unlock', { userId: '7' })).toMatchObject({ ok: true });
    expect(calls.at(-1)!.url).toBe(`${BASE}/v1/team/7/unlock`);
    expect(calls.at(-1)!.init.method).toBe('POST');
    await api.call('me.totpStart', {}, { password: 'my secret password', backup: 'ABCDEFGHJKMNP' });
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ key: KEY, backup: 'ABCDEFGHJKMNP' });
    await expect(api.call('me.totpStart', {}, { password: 'x', recovery: 'ABCD' })).rejects.toThrow();
  });
});

describe('password flows', () => {
  const ME = { id: 1, email: 'ann@example.com' };
  const MASKED = 'a•••@e•••.com';
  const EMAIL_STEP = { error: 'otp_needed', challenge: CHALLENGE, stage: 'email', maskedEmail: MASKED, expiresIn: 600, resendIn: 60 };
  // a known server: password, then the authenticator OTP (or a backup OTP), then the email OTP on a new device
  const server = (c: Call, { newDevice = true } = {}) => {
    const path = new URL(c.url).pathname;
    if (path === '/v1/auth/salt') return jsonRes({ salt: 'c2FsdHNhbHRzYWx0c2FsdA', kdf: { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 } });
    if (path === '/v1/auth/login') {
      const b = JSON.parse(String(c.init.body));
      if (!b.challenge) return jsonRes({ error: 'otp_needed', challenge: CHALLENGE, stage: 'totp', need: { totp: true, email: newDevice } }, 401);
      if (b.totp !== undefined || b.backup !== undefined) return newDevice ? jsonRes(EMAIL_STEP, 401) : jsonRes({ token: TOKEN, me: ME, fullUntil: 1 });
      if (b.emailOtp !== undefined) return jsonRes({ token: TOKEN, me: ME, fullUntil: 1 });
      return jsonRes(EMAIL_STEP, 401); // the resend
    }
    if (path === '/v1/setup/accept') {
      const b = JSON.parse(String(c.init.body));
      if (b.emailOtp !== undefined) return jsonRes({ token: TOKEN, me: ME, fullUntil: 1 });
      return jsonRes(EMAIL_STEP, 401);
    }
    if (path === '/v1/me') return jsonRes(ME);
    if (path === '/v1/auth/unlock') return jsonRes({ ok: true, fullUntil: 1 });
    return new Response(null, { status: 204 });
  };

  const body = (c: Call) => JSON.parse(String(c.init.body));
  const path = (c: Call) => new URL(c.url).pathname;
  const BASE_BODY = { identifier: 'ann@example.com', key: KEY, deviceId: DEVICE_ID, deviceName: 'test' };

  it('login: password, then the authenticator OTP, then the email OTP; never the password or token back', async () => {
    const { api, calls, vault, derive } = setup(server);
    const r = await api.login('ann@example.com', 'correct horse battery');
    expect(r).toEqual({ ok: true, data: { step: 'totp', email: 'ann@example.com', emailNext: true } });
    expect(derive).toHaveBeenCalledWith('correct horse battery', 'c2FsdHNhbHRzYWx0c2FsdA', expect.objectContaining({ m: 65536 }));
    expect(body(calls[1])).toEqual(BASE_BODY);
    expect(api.signedIn()).toBe(false);

    const second = await api.submitCodes({ totp: '123 456' });
    expect(second).toEqual({ ok: true, data: { step: 'email', email: 'ann@example.com', masked: MASKED, expiresIn: 600, resendIn: 60, sent: true } });
    expect(body(calls[2])).toEqual({ ...BASE_BODY, challenge: CHALLENGE, totp: '123456' });

    const done = await api.submitCodes({ emailOtp: 'k7p 3m' });
    expect(done).toEqual({ ok: true, data: { me: ME, usedBackup: false } });
    expect(body(calls[3])).toEqual({ ...BASE_BODY, challenge: CHALLENGE, emailOtp: 'K7P3M' });
    expect(derive).toHaveBeenCalledTimes(1);
    for (const c of calls) expect(String(c.init.body ?? '')).not.toContain('correct horse battery');
    expect(JSON.stringify([r, second, done])).not.toContain(TOKEN);
    expect(JSON.stringify([r, second, done])).not.toContain(KEY);
    expect(JSON.stringify([r, second, done])).not.toContain(CHALLENGE);
    expect(vault.save).toHaveBeenCalledWith(TOKEN);
    expect(await api.submitCodes({ emailOtp: 'K7P3M' })).toMatchObject({ ok: false, error: 'flow_gone' });
    expect(calls).toHaveLength(4);
  });

  it('a known device signs in after the authenticator OTP, with no email step', async () => {
    const { api, calls } = setup((c) => server(c, { newDevice: false }));
    expect(await api.login('ann@example.com', 'correct horse battery')).toMatchObject({ ok: true, data: { step: 'totp', emailNext: false } });
    expect(await api.submitCodes({ totp: '123456' })).toEqual({ ok: true, data: { me: ME, usedBackup: false } });
    expect(calls.filter((c) => path(c) === '/v1/auth/login')).toHaveLength(2);
  });

  it('a backup OTP may stand in for the authenticator OTP; the sign-in says so', async () => {
    const { api, calls } = setup(server);
    await api.login('ann@example.com', 'correct horse battery');
    await api.submitCodes({ backup: 'abcd-efgh-jkmnp' });
    expect(body(calls.at(-1)!)).toEqual({ ...BASE_BODY, challenge: CHALLENGE, backup: 'ABCDEFGHJKMNP' });
    expect(await api.submitCodes({ emailOtp: 'K7P3M' })).toEqual({ ok: true, data: { me: ME, usedBackup: true } });
  });

  it('each step takes only its own OTP, one at a time, checked before anything is sent', async () => {
    const { api, calls } = setup(server);
    await api.login('ann@example.com', 'correct horse battery');
    const n = calls.length;
    expect(await api.submitCodes({ emailOtp: 'K7P3M' })).toMatchObject({ ok: false, error: 'wrong_step' });
    await expect(api.submitCodes({ totp: '123456', backup: 'ABCDEFGHJKMNP' })).rejects.toThrow();
    await expect(api.submitCodes({})).rejects.toThrow();
    await expect(api.submitCodes({ emailOtp: 'x'.repeat(40) })).rejects.toThrow();
    await expect(api.submitCodes({ totp: 123456 } as never)).rejects.toThrow();
    await expect(api.submitCodes({ emailCode: 'K7P3M' } as never)).rejects.toThrow();
    expect(calls).toHaveLength(n);
    await api.submitCodes({ totp: '123456' });
    expect(await api.submitCodes({ totp: '123456' })).toMatchObject({ ok: false, error: 'wrong_step' });
  });

  it('a wrong or reused OTP keeps the step for another try; an expired email OTP keeps it for a resend; a lock ends the sign-in', async () => {
    let answer: Response | null = null;
    const { api } = setup((c) => (path(c) === '/v1/auth/login' && body(c).challenge && answer ? answer : server(c)));
    await api.login('ann@example.com', 'correct horse battery');
    for (const error of ['totp_wrong', 'totp_used', 'backup_wrong']) {
      answer = jsonRes({ error }, 401);
      expect(await api.submitCodes({ totp: '123456' })).toMatchObject({ ok: false, status: 401, error });
    }
    answer = null;
    expect(await api.submitCodes({ totp: '123456' })).toMatchObject({ ok: true, data: { step: 'email' } });
    answer = jsonRes({ error: 'email_otp_wrong' }, 401);
    expect(await api.submitCodes({ emailOtp: 'AAAAA' })).toMatchObject({ error: 'email_otp_wrong' });
    answer = jsonRes({ error: 'email_otp_expired' }, 401);
    expect(await api.submitCodes({ emailOtp: 'AAAAA' })).toMatchObject({ error: 'email_otp_expired' });
    // the challenge lives 20 minutes: a new email OTP can be asked for (M-3)
    expect(api.hasFlow()).toBe(true);
    answer = null;
    expect(await api.resendCode()).toMatchObject({ ok: true, data: { step: 'email', sent: true } });
    answer = jsonRes({ error: 'challenge_expired' }, 401);
    expect(await api.submitCodes({ emailOtp: 'AAAAA' })).toMatchObject({ error: 'challenge_expired' });
    expect(api.hasFlow()).toBe(false);

    for (const end of [jsonRes({ error: 'locked', retryAfter: 900 }, 429), jsonRes({ error: 'account_locked' }, 403)]) {
      answer = null;
      await api.login('ann@example.com', 'correct horse battery');
      answer = end;
      expect((await api.submitCodes({ totp: '123456' })).ok).toBe(false);
      expect(api.hasFlow()).toBe(false);
    }
  });

  it('resend asks for a new email OTP on the same challenge; otp_wait keeps the step', async () => {
    let wait: Response | null = null;
    const { api, calls, derive } = setup((c) => (path(c) === '/v1/auth/login' && body(c).challenge && !body(c).totp && !body(c).emailOtp && wait ? wait : server(c)));
    await api.login('ann@example.com', 'correct horse battery');
    expect(await api.resendCode()).toMatchObject({ ok: false, error: 'wrong_step' });
    await api.submitCodes({ totp: '123456' });
    expect(await api.resendCode()).toMatchObject({ ok: true, data: { step: 'email', sent: true, resendIn: 60 } });
    expect(body(calls.at(-1)!)).toEqual({ ...BASE_BODY, challenge: CHALLENGE });
    wait = jsonRes({ error: 'otp_wait', retryAfter: 42, hourly: false }, 429);
    expect(await api.resendCode()).toMatchObject({ ok: false, status: 429, error: 'otp_wait', retryAfter: 42, hourly: false });
    expect(api.hasFlow()).toBe(true);
    expect(derive).toHaveBeenCalledTimes(1);
    expect(await api.submitCodes({ emailOtp: 'K7P3M' })).toMatchObject({ ok: true });
  });

  it('a wait longer than the sign-in can last ends it at once (L-9)', async () => {
    const { api } = setup((c) => (path(c) === '/v1/auth/login' && body(c).totp ? jsonRes({ error: 'otp_wait', retryAfter: 2220, hourly: true }, 429) : server(c)));
    await api.login('ann@example.com', 'correct horse battery');
    expect(await api.submitCodes({ totp: '123456' })).toMatchObject({ ok: false, error: 'otp_wait', hourly: true, flowEnded: true });
    expect(api.hasFlow()).toBe(false);
  });

  it('after a passing mail failure the other OTP stands in for the email OTP', async () => {
    let mail = false;
    const { api, calls } = setup((c) => {
      const b = path(c) === '/v1/auth/login' ? body(c) : {};
      if (b.totp && !mail) {
        mail = true;
        return jsonRes({ error: 'mail_unavailable', backupAllowed: true }, 503);
      }
      if (b.backup) return jsonRes({ token: TOKEN, me: ME, fullUntil: 1 });
      return server(c);
    });
    await api.login('ann@example.com', 'correct horse battery');
    expect(await api.submitCodes({ totp: '123456' })).toMatchObject({ ok: false, status: 503, error: 'mail_unavailable', backupAllowed: true, hatch: 'backup' });
    // only the stand-in is taken now
    expect(await api.submitCodes({ totp: '123456' })).toMatchObject({ ok: false, error: 'wrong_step' });
    expect(await api.submitCodes({ backup: 'ABCDEFGHJKMNP' })).toEqual({ ok: true, data: { me: ME, usedBackup: true } });
    expect(body(calls.at(-1)!)).toEqual({ ...BASE_BODY, challenge: CHALLENGE, backup: 'ABCDEFGHJKMNP' });
  });

  it('a stand-in refused after the mail window says so and sends nothing by itself (M-6)', async () => {
    let mail = false;
    const { api, calls } = setup((c) => {
      const b = path(c) === '/v1/auth/login' ? body(c) : {};
      if (b.totp && !mail) {
        mail = true;
        return jsonRes({ error: 'mail_unavailable', backupAllowed: true }, 503);
      }
      if (b.backup) return jsonRes({ error: 'otp_needed', challenge: CHALLENGE, stage: 'email' }, 401);
      return server(c);
    });
    await api.login('ann@example.com', 'correct horse battery');
    await api.submitCodes({ totp: '123456' });
    const n = calls.length;
    expect(await api.submitCodes({ backup: 'ABCDEFGHJKMNP' })).toMatchObject({ ok: false, error: 'hatch_closed' });
    expect(calls).toHaveLength(n + 1); // no resend behind the person's back
    expect(api.hasFlow()).toBe(true);
    expect(await api.submitCodes({ backup: 'ABCDEFGHJKMNP' })).toMatchObject({ error: 'wrong_step' });
    expect(await api.resendCode()).toMatchObject({ ok: true, data: { step: 'email', sent: true } });
    expect(await api.submitCodes({ emailOtp: 'K7P3M' })).toMatchObject({ ok: true });
  });

  it('a mail failure without the stand-in keeps only the resend', async () => {
    const { api } = setup((c) => (path(c) === '/v1/auth/login' && body(c).totp ? jsonRes({ error: 'mail_unavailable', backupAllowed: false }, 503) : server(c)));
    await api.login('ann@example.com', 'correct horse battery');
    const r = await api.submitCodes({ totp: '123456' });
    expect(r).toMatchObject({ error: 'mail_unavailable', backupAllowed: false });
    expect(r).not.toHaveProperty('hatch');
    expect(await api.submitCodes({ backup: 'ABCDEFGHJKMNP' })).toMatchObject({ error: 'wrong_step' });
    expect(await api.resendCode()).toMatchObject({ ok: true, data: { step: 'email' } });
  });

  it('before the authenticator is set up, a new device goes straight to the email OTP (sent by the second call)', async () => {
    let n = 0;
    const { api, calls } = setup((c) => {
      if (path(c) !== '/v1/auth/login') return server(c);
      n++;
      if (n === 1) return jsonRes({ error: 'otp_needed', challenge: CHALLENGE, stage: 'email', need: { totp: false, email: true } }, 401);
      return server(c);
    });
    expect(await api.login('ann@example.com', 'correct horse battery')).toMatchObject({ ok: true, data: { step: 'email', sent: true, masked: MASKED } });
    expect(body(calls.at(-1)!)).toEqual({ ...BASE_BODY, challenge: CHALLENGE });
  });

  it('the flow ends after 20 minutes, on cancel, on lock and on sign-out', async () => {
    const s = setup(server);
    await s.api.login('ann@example.com', 'correct horse battery');
    s.clock.t += 20 * 60 * 1000 + 1;
    expect(await s.api.submitCodes({ totp: '123456' })).toMatchObject({ error: 'flow_gone' });

    await s.api.login('ann@example.com', 'correct horse battery');
    s.api.cancelSignIn();
    expect(await s.api.submitCodes({ totp: '123456' })).toMatchObject({ error: 'flow_gone' });

    await s.api.login('ann@example.com', 'correct horse battery');
    await s.api.call('auth.logout');
    expect(await s.api.resendCode()).toMatchObject({ error: 'flow_gone' });

    await s.api.login('ann@example.com', 'correct horse battery');
    s.api.lock();
    expect(await s.api.resendCode()).toMatchObject({ error: 'flow_gone' });
    expect(s.calls.filter((c) => path(c) === '/v1/auth/login')).toHaveLength(4);
  });

  it('a sign-in cancelled while its OTP was on the way ends the session the server started', async () => {
    let release!: () => void;
    const s = setup(async (c) => {
      if (path(c) === '/v1/auth/login' && body(c).challenge) await new Promise<void>((r) => { release = r; });
      return server(c, { newDevice: false });
    });
    await s.api.login('ann@example.com', 'correct horse battery');
    const pending = s.api.submitCodes({ totp: '123456' });
    await new Promise((r) => setTimeout(r, 5));
    s.api.cancelSignIn();
    release();
    expect(await pending).toMatchObject({ ok: false, error: 'flow_gone' });
    expect(s.api.signedIn()).toBe(false);
    const out = s.calls.at(-1)!;
    expect(path(out)).toBe('/v1/auth/logout');
    expect(new Headers(out.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(s.vault.save).not.toHaveBeenCalled();
  });

  it('a lock, cancel or sign-out during the key derivation drops the key: no flow, no sign-in request', async () => {
    for (const stop of ['lock', 'cancel', 'logout'] as const) {
      const s = setup(server);
      let release!: () => void;
      s.derive.mockImplementationOnce(() => new Promise<string>((res) => { release = () => res(KEY); }));
      const pending = s.api.login('ann@example.com', 'correct horse battery');
      await new Promise((r) => setTimeout(r, 5));
      if (stop === 'lock') s.api.lock();
      else if (stop === 'cancel') s.api.cancelSignIn();
      else await s.api.call('auth.logout');
      release();
      expect(await pending, stop).toMatchObject({ ok: false, error: 'flow_gone' });
      expect(s.calls.filter((c) => path(c) === '/v1/auth/login'), stop).toHaveLength(0);
      expect(await s.api.resendCode(), stop).toMatchObject({ error: 'flow_gone' });
    }
  });

  it('the flow is dropped by a timer after 20 minutes, even when nothing asks for it', async () => {
    vi.useFakeTimers();
    try {
      const s = setup(server, { t: 0 });
      await s.api.login('ann@example.com', 'correct horse battery');
      expect(s.api.hasFlow()).toBe(true);
      vi.advanceTimersByTime(20 * 60 * 1000 - 1000);
      expect(s.api.hasFlow()).toBe(true);
      vi.advanceTimersByTime(1001);
      expect(s.api.hasFlow()).toBe(false);
      await s.api.login('ann@example.com', 'correct horse battery');
      vi.advanceTimersByTime(5 * 60 * 1000);
      s.api.cancelSignIn();
      await s.api.login('ann@example.com', 'correct horse battery');
      vi.advanceTimersByTime(16 * 60 * 1000);
      expect(s.api.hasFlow()).toBe(true);
      expect(vi.getTimerCount()).toBe(1);
      s.api.cancelSignIn();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a wrong password at login does not sign anybody out and keeps no flow', async () => {
    const { api, emit } = setup((c) => (path(c) === '/v1/auth/salt' ? server(c) : jsonRes({ error: 'sign_in_failed' }, 401)));
    expect(await api.login('ann@example.com', 'wrong password!!')).toMatchObject({ ok: false, status: 401, error: 'sign_in_failed' });
    expect(emit).not.toHaveBeenCalled();
    expect(await api.resendCode()).toMatchObject({ error: 'flow_gone' });
  });

  it('accept refuses a weak password before any key is derived, sends the name, invitation key, invitation key, key and device, then the email OTP', async () => {
    const { api, calls, derive } = setup(server);
    expect(await api.acceptInvite('ann@example.com', 'ABCDEFGHJKMNPQRS', 'short')).toEqual({ ok: false, status: 400, error: 'password_weak' });
    expect(calls).toHaveLength(0);
    expect(await api.acceptInvite('ann@example.com', 'abcd-efgh-jkmn-pqrs', 'TesT.Pass123')).toEqual({
      ok: true, data: { step: 'email', email: 'ann@example.com', masked: MASKED, expiresIn: 600, resendIn: 60, sent: true },
    });
    expect(body(calls[1])).toEqual({ ...BASE_BODY, code: 'ABCDEFGHJKMNPQRS' });
    // accept takes only the email OTP
    expect(await api.submitCodes({ totp: '123456' })).toMatchObject({ ok: false, error: 'wrong_step' });
    expect(await api.submitCodes({ emailOtp: 'K7P3M' })).toEqual({ ok: true, data: { me: ME, usedBackup: false } });
    expect(body(calls.at(-1)!)).toEqual({ ...BASE_BODY, code: 'ABCDEFGHJKMNPQRS', challenge: CHALLENGE, emailOtp: 'K7P3M' });
    expect(derive).toHaveBeenCalledTimes(1);
    expect(api.signedIn()).toBe(true);
  });

  it('accept with the email failing keeps no flow (there is no other way in); a first-step wait keeps it', async () => {
    const a = setup((c) => (path(c) === '/v1/setup/accept' ? jsonRes({ error: 'mail_unavailable', backupAllowed: false }, 503) : server(c)));
    expect(await a.api.acceptInvite('ann@example.com', 'ABCDEFGHJKMNPQRS', 'TesT.Pass123')).toMatchObject({ status: 503, error: 'mail_unavailable' });
    expect(a.api.hasFlow()).toBe(false);
    let wait = true;
    const b = setup((c) => (path(c) === '/v1/setup/accept' && wait ? jsonRes({ error: 'otp_wait', retryAfter: 30, hourly: false }, 429) : server(c)));
    expect(await b.api.acceptInvite('ann@example.com', 'ABCDEFGHJKMNPQRS', 'TesT.Pass123')).toMatchObject({ error: 'otp_wait', retryAfter: 30 });
    wait = false;
    // no challenge came back: the resend starts the email step again
    expect(await b.api.resendCode()).toMatchObject({ ok: true, data: { step: 'email', sent: true } });
    expect(body(b.calls.at(-1)!)).toEqual({ ...BASE_BODY, code: 'ABCDEFGHJKMNPQRS' });
  });

  it('unlock reads the email from the server, derives and unlocks', async () => {
    const { api, calls } = await signedIn(server);
    api.lock();
    expect(await api.unlock('correct horse battery')).toEqual({ ok: true, data: null });
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/v1/me', '/v1/auth/salt', '/v1/auth/unlock']);
    expect(JSON.parse(String(calls[2].init.body))).toEqual({ key: KEY });
    expect(await api.call('me.get')).toMatchObject({ ok: true });
  });

  it('unlock works while the server holds the session locked: the typed email is used', async () => {
    const { api, calls } = await signedIn((c) => (path(c) === '/v1/me' ? jsonRes({ error: 'locked' }, 401) : server(c)));
    await api.call('me.get');
    expect(api.isLocked()).toBe(true);
    expect(await api.unlock('correct horse battery')).toMatchObject({ ok: false, error: 'need_email' });
    expect(await api.unlock('correct horse battery', 'ann@example.com')).toEqual({ ok: true, data: null });
    expect(calls.map((c) => path(c)).slice(-2)).toEqual(['/v1/auth/salt', '/v1/auth/unlock']);
    expect(api.isLocked()).toBe(false);
  });

  it('password change sends key, newKey and the backup OTP', async () => {
    const { api, calls, derive } = await signedIn(server);
    expect(await api.changePassword('correct horse battery', 'NewT.Pass789', undefined, 'abcd-efgh-jkmnp')).toEqual({ ok: true, data: null });
    expect(derive).toHaveBeenCalledTimes(2);
    const last = calls[calls.length - 1];
    expect(new URL(last.url).pathname).toBe('/v1/me/password');
    expect(JSON.parse(String(last.init.body))).toEqual({ key: KEY, newKey: KEY, backup: 'ABCDEFGHJKMNP' });
    expect(await api.changePassword('correct horse battery', 'too short')).toEqual({ ok: false, status: 400, error: 'password_weak' });
    expect(derive).toHaveBeenCalledTimes(2);
  });

  it('logout forgets locally even when the server fails or times out', async () => {
    for (const answer of [() => { throw new TypeError('fetch failed'); }, () => jsonRes({ error: 'server_error' }, 500)]) {
      const { api, vault } = await signedIn(answer as () => Response);
      const r = await api.call('auth.logout');
      expect(r.ok).toBe(false);
      expect(vault.clear).toHaveBeenCalled();
      expect(api.signedIn()).toBe(false);
    }
  });

  it('logout is the one call allowed while locked', async () => {
    const { api, calls, vault } = await signedIn(server);
    api.lock();
    expect(await api.call('me.get')).toMatchObject({ error: 'locked' });
    expect(await api.call('auth.logout')).toEqual({ ok: true, data: null });
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/v1/auth/logout']);
    expect(vault.clear).toHaveBeenCalled();
    expect(api.signedIn()).toBe(false);
    expect(api.isLocked()).toBe(false);
  });

  it('a wrong unlock password keeps the session and says how many tries are left', async () => {
    const { api, emit } = await signedIn((c) => (path(c) === '/v1/auth/unlock' ? jsonRes({ error: 'unlock_failed', left: 3 }, 401) : server(c)));
    api.lock();
    expect(await api.unlock('a wrong password')).toMatchObject({ ok: false, status: 401, error: 'unlock_failed', left: 3 });
    expect(api.signedIn()).toBe(true);
    expect(api.isLocked()).toBe(true);
    expect(emit).not.toHaveBeenCalled();
  });

  it('the 5th wrong unlock ends the session with its own event', async () => {
    const { api, emit } = await signedIn((c) => (path(c) === '/v1/auth/unlock' ? jsonRes({ error: 'session_ended', reason: 'unlock' }, 401) : server(c)));
    api.lock();
    expect(await api.unlock('a wrong password')).toMatchObject({ ok: false, error: 'session_ended' });
    expect(api.signedIn()).toBe(false);
    expect(emit).toHaveBeenCalledWith('app:session-unlock');
  });

  it('only one key derivation runs at a time', async () => {
    const s = setup(server);
    let release!: () => void;
    s.derive.mockImplementationOnce(() => new Promise<string>((res) => { release = () => res(KEY); }));
    const first = s.api.login('ann@example.com', 'correct horse battery');
    await new Promise((r) => setTimeout(r, 5));
    expect(await s.api.login('ann@example.com', 'correct horse battery')).toEqual({ ok: false, status: 0, error: 'busy' });
    expect(await s.api.acceptInvite('ann@example.com', 'ABCDEFGHJKMNPQRS', 'TesT.Pass123')).toMatchObject({ error: 'busy' });
    release();
    expect(await first).toMatchObject({ ok: true });
    expect(await s.api.login('ann@example.com', 'correct horse battery')).toMatchObject({ ok: true });
    let hold!: () => void;
    s.fetch.mockImplementationOnce(async (url: string, init: RequestInit) => {
      await new Promise<void>((res) => { hold = res; });
      s.calls.push({ url, init });
      return server({ url, init });
    });
    const step = s.api.submitCodes({ totp: '123456' });
    await new Promise((r) => setTimeout(r, 5));
    expect(await s.api.resendCode()).toMatchObject({ error: 'busy' });
    hold();
    expect(await step).toMatchObject({ ok: true });
  });

  it('login while signed in ends the old session first, then replaces it', async () => {
    const OLD = 'O'.repeat(42) + 'A';
    const s = setup((c) => server(c, { newDevice: false }));
    s.vault.load.mockResolvedValueOnce(OLD);
    await s.api.restore({ lock: false });
    expect(await s.api.login('ann@example.com', 'correct horse battery')).toMatchObject({ ok: true });
    expect(await s.api.submitCodes({ totp: '123456' })).toMatchObject({ ok: true, data: { me: ME } });
    const logout = s.calls.find((c) => new URL(c.url).pathname === '/v1/auth/logout');
    expect(new Headers(logout!.init.headers).get('authorization')).toBe(`Bearer ${OLD}`);
    const me = await s.api.call('me.get');
    expect(me.ok).toBe(true);
    expect(new Headers(s.calls.at(-1)!.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('state() tells signed in, locked and remember, never the token', async () => {
    const { api } = await signedIn(server);
    expect(api.state()).toEqual({ signedIn: true, locked: false, canRemember: true });
    api.lock();
    expect(api.state()).toEqual({ signedIn: true, locked: true, canRemember: true });
    expect(JSON.stringify(api.state())).not.toContain(TOKEN);
  });

  it('logout forgets the token', async () => {
    const { api, vault } = await signedIn(server);
    expect(await api.call('auth.logout')).toEqual({ ok: true, data: null });
    expect(vault.clear).toHaveBeenCalled();
    expect(api.signedIn()).toBe(false);
  });
});

describe('restore', () => {
  it('a remembered session starts locked: nothing is sent until the password is given', async () => {
    const s = setup();
    expect(await s.api.restore()).toEqual({ signedIn: true, locked: true });
    expect(await s.api.call('me.get')).toMatchObject({ ok: false, error: 'locked' });
    expect(s.fetch).not.toHaveBeenCalled();
  });
  it('with nothing remembered it is signed out', async () => {
    const s = setup();
    s.vault.load.mockResolvedValueOnce(null);
    expect(await s.api.restore()).toEqual({ signedIn: false, locked: false });
  });
});

describe('cmsBaseUrl', () => {
  it('takes the build URL, and in dev an env override on https or localhost only', () => {
    expect(cmsBaseUrl('https://cms.example.dev', true, 'http://127.0.0.1:1')).toBe('https://cms.example.dev');
    expect(cmsBaseUrl('https://cms.example.dev', false, 'http://127.0.0.1:8790')).toBe('http://127.0.0.1:8790');
    expect(cmsBaseUrl('https://cms.example.dev', false, 'http://evil.example')).toBe('https://cms.example.dev');
    expect(cmsBaseUrl('https://cms.example.dev/', false, 'http://localhost:8790/')).toBe('http://localhost:8790');
    expect(cmsBaseUrl('http://evil.example', true, undefined)).toBeNull();
    expect(cmsBaseUrl('https://u:p@cms.example.dev', true, undefined)).toBeNull();
    expect(cmsBaseUrl('', true, undefined)).toBeNull();
  });
});
