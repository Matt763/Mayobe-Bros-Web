// The routes only a website of the "wildlife" kind has (settings groups, the pictures library, readers' reactions, the Red
// List check): each is in the closed table, goes to the chosen website's own address, and is refused in main before any
// request when its name, its body or its size is not as agreed.
import { describe, it, expect, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { createApi } from '../src/main/api';
import { ROUTES, LIBRARY_MAX, FIELD_MAX, type RouteName } from '../src/main/routes';
import { featureOfPath, SITE_FEATURES } from '../src/main/sitePaths';

const BASE = 'https://cms.example.com';
const TOKEN = 'T'.repeat(43);
const SITES = {
  default: 'mayobe',
  sites: [
    { id: 'mayobe', name: 'Mayobe Bros', origin: 'https://mayobebros.com', kind: 'mayobe', role: 'owner', features: ['posts', 'settings'] },
    { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', role: 'owner', features: ['posts', 'audience', 'settings', 'media'] },
  ],
};
const WEBP = new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80]);

async function onWildlife(answer: (path: string, init: RequestInit) => { status: number; body: unknown } = () => ({ status: 200, body: {} })) {
  const calls: { method: string; path: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.slice(BASE.length);
    if (path !== '/v1/sites') calls.push({ method: String(init.method), path, init });
    const a = path === '/v1/sites' ? { status: 200, body: SITES } : answer(path, init);
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { 'content-type': 'application/json' } });
  });
  const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => TOKEN as string | null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
  const api = createApi({ baseUrl: BASE, fetch, vault, emit: vi.fn(), device: 'test', deviceId: async () => 'd'.repeat(43), derive: async () => 'k'.repeat(43), now: () => 1_000_000 });
  await api.restore({ lock: false });
  await api.site.load();
  await api.site.choose('wildlife');
  return { api, calls, fetch };
}

describe('the routes of a "wildlife" website', () => {
  it('are a website\'s own addresses, with the features the server gives them', async () => {
    expect(SITE_FEATURES).toContain('media');
    expect(featureOfPath(ROUTES['library.list'].path)).toBe('media');
    expect(featureOfPath(ROUTES['library.put'].path)).toBe('media');
    expect(featureOfPath(ROUTES['library.delete'].path)).toBe('media');
    expect(featureOfPath(ROUTES['audience.reactions'].path)).toBe('audience');
    expect(featureOfPath(ROUTES['iucn.verify'].path)).toBe('posts');
    const theirs = (await import(fileURLToPath(new URL('../site/cms-worker/src/sites.js', import.meta.url)))) as { featureOfPath(rest: string): string | null };
    for (const n of ['library.list', 'library.put', 'library.delete', 'audience.reactions', 'iucn.verify'] as RouteName[]) {
      expect(featureOfPath(ROUTES[n].path), n).toBe(theirs.featureOfPath(ROUTES[n].path.slice(4)));
    }
  });

  it('the picture limit is the server\'s', async () => {
    const mod = (await import(fileURLToPath(new URL('../site/cms-worker/src/wildlife-media.js', import.meta.url)))) as { MEDIA_MAX: number };
    expect(LIBRARY_MAX).toBe(mod.MEDIA_MAX);
  });

  it('the library: list, upload as raw WebP and delete go to the chosen website', async () => {
    const { api, calls } = await onWildlife((_p, init) => (init.method === 'PUT' ? { status: 201, body: { commit: 'a'.repeat(40), name: 'dev-zebra.webp' } } : { status: 200, body: { items: [], max: 1_500_000 } }));
    expect((await api.call('library.list', {})).ok).toBe(true);
    expect((await api.call('library.put', { name: 'dev-zebra.webp' }, WEBP)).ok).toBe(true);
    expect((await api.call('library.delete', { name: 'old.photo_1.jpg' })).ok).toBe(true);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /v1/sites/wildlife/media', 'PUT /v1/sites/wildlife/media/dev-zebra.webp', 'DELETE /v1/sites/wildlife/media/old.photo_1.jpg',
    ]);
    expect(new Headers(calls[1].init.headers).get('content-type')).toBe('image/webp');
    expect(calls[1].init.body).toEqual(WEBP);
  });

  it('an upload with a name that is not a WebP file name, or with no or too many bytes, is refused before any request', async () => {
    const { api, calls } = await onWildlife();
    for (const name of ['', 'a.png', 'A.webp', 'a b.webp', '../a.webp', 'a/b.webp', '.webp', 'a..webp', '-a.webp', `${'a'.repeat(96)}.webp`, 'a.webp.exe']) {
      await expect(api.call('library.put', { name }, WEBP), name).rejects.toThrow();
    }
    await expect(api.call('library.put', { name: 'a.webp' }, new Uint8Array(0))).rejects.toThrow();
    await expect(api.call('library.put', { name: 'a.webp' }, new Uint8Array(LIBRARY_MAX + 1))).rejects.toThrow();
    await expect(api.call('library.put', { name: 'a.webp' }, { not: 'bytes' })).rejects.toThrow();
    await expect(api.call('library.put', { name: 'a.webp', site: 'mayobe' }, WEBP)).rejects.toThrow();
    for (const name of ['', '..', 'a/b.webp', 'a.gif', 'A.JPG', 'x'.repeat(101)]) await expect(api.call('library.delete', { name }), name).rejects.toThrow();
    await expect(api.call('library.delete', { name: 'a.webp' }, {})).rejects.toThrow(); // no body is expected
    expect(calls).toEqual([]);
    expect((await api.call('library.put', { name: 'a.webp' }, new Uint8Array(LIBRARY_MAX).fill(1))).ok).toBe(true);
  });

  it('reactions and the Red List check: one address each, the check with the scientific name and nothing else', async () => {
    const { api, calls } = await onWildlife();
    await api.call('audience.reactions', {});
    await api.call('iucn.verify', {}, { scientific: 'Panthera leo' });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /v1/sites/wildlife/audience/reactions', 'POST /v1/sites/wildlife/iucn/verify']);
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ scientific: 'Panthera leo' });
    for (const body of [undefined, {}, { scientific: '' }, { scientific: 'x'.repeat(201) }, { scientific: 5 }, { scientific: 'Panthera leo', token: 'x' }]) {
      await expect(api.call('iucn.verify', {}, body)).rejects.toThrow();
    }
    await expect(api.call('audience.reactions', { limit: '5' })).rejects.toThrow();
    expect(calls).toHaveLength(2);
  });

  it('a settings save: a whole list of the website may be long, any other value keeps a field\'s length', async () => {
    const { api, calls } = await onWildlife(() => ({ status: 200, body: { state: 'unchanged', group: 'videos' } }));
    const videos = Array.from({ length: 60 }, (_, i) => ({ id: `v_${i}`, title: 'T'.repeat(100), description: 'D'.repeat(500), featured: false }));
    expect(JSON.stringify(videos).length).toBeGreaterThan(FIELD_MAX);
    expect((await api.call('site.put', { group: 'videos' }, { rev: 'a'.repeat(32), values: { videos } })).ok).toBe(true);
    expect(calls.at(-1)?.path).toBe('/v1/sites/wildlife/site/settings/videos');
    await expect(api.call('site.put', { group: 'details' }, { rev: 'a'.repeat(32), values: { tagline: 'x'.repeat(FIELD_MAX + 1) } })).rejects.toThrow();
    await expect(api.call('site.put', { group: 'home' }, { rev: 'a'.repeat(32), values: { popularPosts: videos } })).rejects.toThrow();
    await expect(api.call('site.put', { group: 'videos' }, { rev: 'a'.repeat(32), values: { videos: 'x'.repeat(120_001) } })).rejects.toThrow();
    await expect(api.call('site.put', { group: 'videos' }, { rev: 'a'.repeat(32), values: { videos }, extra: 1 })).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
});
