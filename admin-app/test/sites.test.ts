// Several websites behind one sign-in, the app's side (src/main/sitePaths.ts, src/main/api.ts). The site the person chose lives
// in MAIN: the renderer names a route, main adds the site to the address (/v1/sites/:site/...). So a screen can never send a
// post of one site to another by mistake, and a site id is only ever one the server listed.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApi } from '../src/main/api';
import { ROUTES, type RouteName } from '../src/main/routes';
import { featureOfPath, withSite, SITE_ID_RE } from '../src/main/sitePaths';

const BASE = 'https://cms.example.com';
const TOKEN = 'T'.repeat(43);
const SITES = {
  default: 'mayobe',
  sites: [
    { id: 'mayobe', name: 'Mayobe Bros', origin: 'https://mayobebros.com', kind: 'mayobe', role: 'owner', features: ['posts', 'pages', 'comments', 'stats', 'readiness', 'settings', 'pictures'] },
    { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', role: 'owner', features: [] },
  ],
};

async function signedIn(answers: Record<string, { status: number; body: unknown }> = {}) {
  const calls: { method: string; path: string }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.slice(BASE.length);
    calls.push({ method: String(init.method), path });
    const a = answers[path] ?? (path === '/v1/sites' ? { status: 200, body: SITES } : { status: 200, body: {} });
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { 'content-type': 'application/json' } });
  });
  const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => TOKEN as string | null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
  const emit = vi.fn();
  const api = createApi({ baseUrl: BASE, fetch, vault, emit, device: 'test', deviceId: async () => 'd'.repeat(43), derive: async () => 'k'.repeat(43), now: () => 1_000_000 });
  await api.restore({ lock: false });
  return { api, calls, fetch, emit };
}

describe('which addresses belong to a site', () => {
  it('posts, drafts, pages, comments, stats and the site\'s own settings do; accounts and the team do not', () => {
    expect(featureOfPath('/v1/posts')).toBe('posts');
    expect(featureOfPath('/v1/posts/:slug/unpublish')).toBe('posts');
    expect(featureOfPath('/v1/drafts/:draftId/media/:name')).toBe('posts');
    expect(featureOfPath('/v1/status/:oid')).toBe('posts');
    expect(featureOfPath('/v1/site')).toBe('posts');
    expect(featureOfPath('/v1/site/settings/:group')).toBe('settings');
    expect(featureOfPath('/v1/site/pictures')).toBe('pictures');
    expect(featureOfPath('/v1/pages/:slug')).toBe('pages');
    expect(featureOfPath('/v1/comments/feed')).toBe('comments');
    expect(featureOfPath('/v1/stats/cloudflare/dims')).toBe('stats');
    expect(featureOfPath('/v1/readiness')).toBe('readiness');
    for (const p of ['/v1/me', '/v1/me/site', '/v1/team', '/v1/audit', '/v1/auth/login', '/v1/settings/connections', '/v1/sites', '/v1/site/other', '/v2/posts', '/v1/postsx']) {
      expect(featureOfPath(p), p).toBe(null);
    }
  });

  it('agrees with the server about every route of the app (cms-worker/src/sites.js, featureOfPath)', async () => {
    const mod = (await import(fileURLToPath(new URL('../site/cms-worker/src/sites.js', import.meta.url)))) as { featureOfPath(rest: string): string | null };
    for (const [name, def] of Object.entries(ROUTES)) {
      const theirs = def.path.startsWith('/v1/') ? mod.featureOfPath(def.path.slice(4)) : null;
      expect(featureOfPath(def.path), name).toBe(theirs);
    }
  });

  it('adds the site to a site\'s address and leaves every other address alone', () => {
    expect(withSite('/v1/posts', 'wildlife')).toBe('/v1/sites/wildlife/posts');
    expect(withSite('/v1/drafts/:draftId', 'mayobe')).toBe('/v1/sites/mayobe/drafts/:draftId');
    expect(withSite('/v1/me', 'wildlife')).toBe('/v1/me');
    expect(withSite('/v1/posts', null)).toBe('/v1/posts'); // a server that has no list of sites: the old address
  });

  it('a site id is short, lower-case and has no separators', () => {
    for (const ok of ['mayobe', 'wildlife', 'a', 'site-2']) expect(SITE_ID_RE.test(ok), ok).toBe(true);
    for (const bad of ['', 'A', 'a/b', '..', 'a b', '-a', 'a-', 'a'.repeat(41), 'a%2fb']) expect(SITE_ID_RE.test(bad), bad).toBe(false);
  });
});

describe('the site the person works on', () => {
  it('before the list has been asked nothing is sent to a website\'s address; the account\'s own addresses work', async () => {
    const { api, calls } = await signedIn();
    // the app does not know yet whether this person works on the first website at all, or was last on another one
    expect(await api.call('posts.list' as RouteName, {})).toEqual({ ok: false, status: 0, error: 'site_changed' });
    expect(await api.call('drafts.save' as RouteName, { draftId: 'd1' }, { data: {}, body: 'x', rev: 1 })).toEqual({ ok: false, status: 0, error: 'site_changed' });
    expect(calls).toEqual([]);
    expect((await api.call('me.get' as RouteName, {})).ok).toBe(true);
    expect(calls.at(-1)).toEqual({ method: 'GET', path: '/v1/me' });
    expect(api.site.current()).toEqual({ site: null, sites: [], turn: 0 });
  });

  it('an older server has no list (404): that is an answer, and the old addresses are used from then on', async () => {
    const { api, calls } = await signedIn({ '/v1/sites': { status: 404, body: { error: 'not_found' } } });
    await api.site.load();
    await api.call('posts.list' as RouteName, {});
    expect(calls.at(-1)).toEqual({ method: 'GET', path: '/v1/posts' });
  });

  it('after a sign-out the next person starts from "not asked" again', async () => {
    const { api, calls } = await signedIn();
    await api.site.load();
    expect((await api.call('posts.list' as RouteName, {})).ok).toBe(true);
    await api.call('auth.logout' as RouteName, {});
    const sent = calls.length;
    await api.restore({ lock: false }); // (the vault of this test still answers a session: the next sign-in)
    expect(await api.call('posts.list' as RouteName, {})).toEqual({ ok: false, status: 0, error: 'site_changed' });
    expect(calls.length).toBe(sent);
    expect(api.site.watching().on).toBe(false); // and the comment watcher asks nothing either
  });

  it('the list comes from the server; the first use picks the server\'s first site', async () => {
    const { api, calls } = await signedIn();
    const r = await api.site.load();
    expect(r).toEqual({ site: 'mayobe', sites: SITES.sites, turn: 1 });
    expect(calls.at(-1)).toEqual({ method: 'GET', path: '/v1/sites' });
    await api.call('posts.list' as RouteName, {});
    expect(calls.at(-1)?.path).toBe('/v1/sites/mayobe/posts');
    await api.call('me.get' as RouteName, {});
    expect(calls.at(-1)?.path).toBe('/v1/me');
  });

  it('choosing a site sends every later content call to it', async () => {
    const { api, calls } = await signedIn();
    await api.site.load();
    expect(api.site.choose('wildlife')).toEqual({ site: 'wildlife', sites: SITES.sites, turn: 2 });
    await api.call('posts.list' as RouteName, {});
    expect(calls.at(-1)?.path).toBe('/v1/sites/wildlife/posts');
    await api.call('comments.feed' as RouteName, {}).catch(() => {});
  });

  it('only a site the server listed can be chosen', async () => {
    const { api } = await signedIn();
    expect(() => api.site.choose('wildlife')).toThrow(/unknown_site/); // nothing listed yet
    await api.site.load();
    for (const bad of ['nope', '../x', 'MAYOBE', '', 'wildlife/../mayobe']) expect(() => api.site.choose(bad), bad).toThrow(/unknown_site/);
    expect(api.site.current().site).toBe('mayobe');
  });

  it('a remembered choice is kept when the server still lists it, and dropped when it does not', async () => {
    const a = await signedIn();
    expect((await a.api.site.load('wildlife')).site).toBe('wildlife');
    const b = await signedIn();
    expect((await b.api.site.load('gone')).site).toBe('mayobe');
  });

  it('a server without a list of sites (404) leaves the app on its one site', async () => {
    const { api, calls } = await signedIn({ '/v1/sites': { status: 404, body: { error: 'not_found' } } });
    expect(await api.site.load()).toEqual({ site: null, sites: [], turn: 0 });
    await api.call('posts.list' as RouteName, {});
    expect(calls.at(-1)?.path).toBe('/v1/posts');
  });

  it('a list that is not what was agreed is not trusted', async () => {
    const bad = { default: 'mayobe', sites: [{ id: '../x', name: 'X', origin: 'https://x.example', kind: 'mayobe', role: 'owner', features: [] }] };
    const { api } = await signedIn({ '/v1/sites': { status: 200, body: bad } });
    expect(await api.site.load()).toEqual({ site: null, sites: [], turn: 0 });
  });

  it('signing out forgets the site', async () => {
    const { api } = await signedIn();
    await api.site.load();
    await api.call('auth.logout' as RouteName, {});
    expect(api.site.current()).toEqual({ site: null, sites: [], turn: 2 });
  });

  it('the renderer cannot name a site in a call: the route table has no site parameter', () => {
    const src = readFileSync(fileURLToPath(new URL('../src/main/routes.ts', import.meta.url)), 'utf8');
    expect(src).not.toMatch(/\/v1\/sites\/:/);
  });
});
