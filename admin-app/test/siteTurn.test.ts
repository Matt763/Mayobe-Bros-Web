// Two websites, never mixed (src/main/api.ts). The website the person works on lives in MAIN, with a number that goes up
// every time it changes (the "turn"). Three rules are kept there, where no screen can get around them:
//  1. a call is addressed to the website that was chosen when the call was MADE;
//  2. a call that says it was made for an earlier turn is refused before anything is sent;
//  3. an answer that arrives after the website changed is not handed over.
// So text, lists and figures of one website can never be shown under, or sent to, the other.
import { describe, it, expect, vi } from 'vitest';
import { createApi } from '../src/main/api';
import type { RouteName } from '../src/main/routes';

const BASE = 'https://cms.example.com';
const TOKEN = 'T'.repeat(43);
const SITES = {
  default: 'mayobe',
  sites: [
    { id: 'mayobe', name: 'Mayobe Bros', origin: 'https://mayobebros.com', kind: 'mayobe', role: 'owner', features: ['posts', 'pages', 'comments', 'stats'] },
    { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', role: 'owner', features: ['posts', 'audience'] },
  ],
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A signed-in api whose answers can be held back: `hold(path)` makes the next request to that path wait for `release()`. */
async function signedIn() {
  const calls: { method: string; path: string }[] = [];
  const held = new Map<string, { promise: Promise<void>; release: () => void }>();
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.slice(BASE.length);
    calls.push({ method: String(init.method), path });
    const plain = path.split('?')[0];
    const h = held.get(plain);
    if (h) {
      held.delete(plain);
      await h.promise;
    }
    if (path === '/v1/sites') return json(SITES);
    if (path === '/v1/me') return json({ id: 1, email: 'owner@example.com', role: 'owner' });
    return json({ from: path });
  });
  const hold = (path: string) => {
    let release = () => {};
    const promise = new Promise<void>((res) => (release = res));
    held.set(path, { promise, release });
    return release;
  };
  const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => TOKEN as string | null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
  const api = createApi({ baseUrl: BASE, fetch, vault, emit: vi.fn(), device: 'test', deviceId: async () => 'd'.repeat(43), derive: async () => 'k'.repeat(43), now: () => 1_000_000 });
  await api.restore({ lock: false });
  return { api, calls, fetch, hold };
}
const CHANGED = { ok: false, status: 0, error: 'site_changed' };
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('the turn: a number that goes up whenever the website changes', () => {
  it('starts at 0, moves when the list gives the first website, and is part of what the page is told', async () => {
    const { api } = await signedIn();
    expect(api.site.current().turn).toBe(0);
    const st = await api.site.load();
    expect(st.site).toBe('mayobe');
    expect(st.turn).toBe(1);
    expect(api.site.current()).toEqual(st);
  });

  it('moves on every change, and not when the same website is chosen again', async () => {
    const { api } = await signedIn();
    const first = (await api.site.load()).turn;
    expect(api.site.choose('mayobe').turn).toBe(first);
    const second = api.site.choose('wildlife').turn;
    expect(second).toBe(first + 1);
    expect(api.site.choose('wildlife').turn).toBe(second);
    expect(api.site.choose('mayobe').turn).toBe(second + 1);
  });

  it('asking the list again keeps the website and the turn', async () => {
    const { api } = await signedIn();
    await api.site.load();
    const t = api.site.choose('wildlife').turn;
    const again = await api.site.load();
    expect(again.site).toBe('wildlife');
    expect(again.turn).toBe(t);
  });

  it('signing out moves it: nothing of the person before is handed to the next one', async () => {
    const { api } = await signedIn();
    const t = (await api.site.load()).turn;
    await api.call('auth.logout' as RouteName, {});
    expect(api.site.current()).toEqual({ site: null, sites: [], turn: t + 1 });
  });
});

describe('the list of websites could not be asked', () => {
  // "No list" (an older server answers 404) and "no answer" are different things. With no answer the app does not yet know
  // which websites this person has, so it must not behave as if there were only the first one.
  async function withList(answer: () => Response | Promise<Response>) {
    const s = await signedIn();
    const plain = s.fetch.getMockImplementation()!;
    s.fetch.mockImplementation(async (url: string, init: RequestInit) => (url.endsWith('/v1/sites') ? answer() : plain(url, init)));
    return s;
  }

  it('no network, a server error, too many requests: the answer says "pending" and nothing changes', async () => {
    for (const answer of [() => Promise.reject(new TypeError('fetch failed')), () => json({ error: 'down' }, 503), () => json({ error: 'slow_down' }, 429)]) {
      const { api } = await withList(answer);
      expect(await api.site.load('wildlife')).toEqual({ site: null, sites: [], turn: 0, pending: true });
      expect(api.site.current()).toEqual({ site: null, sites: [], turn: 0 });
    }
  });

  it('the website already chosen stays when a later ask gets no answer', async () => {
    const s = await signedIn();
    await s.api.site.load();
    const st = s.api.site.choose('wildlife');
    s.fetch.mockImplementationOnce(async () => json({ error: 'down' }, 502));
    expect(await s.api.site.load()).toEqual({ ...st, pending: true });
    await s.api.call('posts.list' as RouteName, {});
    expect(s.calls.at(-1)?.path).toBe('/v1/sites/wildlife/posts');
  });

  it('an older server (404) is an answer: one website, and not pending', async () => {
    const { api } = await withList(() => json({ error: 'not_found' }, 404));
    expect(await api.site.load()).toEqual({ site: null, sites: [], turn: 0 });
  });

  it('a list asked by one person and answered after a sign-out is thrown away: the next person never gets it', async () => {
    const s = await signedIn();
    const release = s.hold('/v1/sites');
    const asked = s.api.site.load('wildlife');
    await Promise.resolve();
    await s.api.call('auth.logout' as RouteName, {});
    await s.api.restore({ lock: false }); // the next sign-in on this computer
    release();
    expect(await asked).toEqual({ site: null, sites: [], turn: 0, pending: true });
    expect(s.api.site.current()).toEqual({ site: null, sites: [], turn: 0 });
    // still "not asked" for the new person: nothing of a website is sent on the strength of the old answer
    const sent = s.calls.length;
    expect(await s.api.call('posts.list' as RouteName, {})).toEqual(CHANGED);
    expect(s.calls.length).toBe(sent);
    // and their own ask works as usual
    expect((await s.api.site.load()).site).toBe('mayobe');
  });

  it('the server says this person works on no website (403 no_site): the answer says "none", and nothing of a website is sent', async () => {
    const s = await withList(() => json({ error: 'no_site' }, 403));
    expect(await s.api.site.load('wildlife')).toEqual({ site: null, sites: [], turn: 0, pending: true, none: true });
    expect(s.api.site.current()).toEqual({ site: null, sites: [], turn: 0 });
    const sent = s.calls.length;
    expect(await s.api.call('posts.list' as RouteName, {})).toEqual(CHANGED);
    expect(await s.api.call('posts.list' as RouteName, {}, undefined, 0)).toEqual(CHANGED);
    expect(s.calls.length).toBe(sent);
    expect(s.api.site.watching().on).toBe(false); // the comment watcher asks nothing either
    // any other 403 is not "no website": it is no answer, and is asked again
    const other = await withList(() => json({ error: 'forbidden' }, 403));
    expect(await other.api.site.load()).toEqual({ site: null, sites: [], turn: 0, pending: true });
  });

  it('a person who had a website and now has none: the website before is forgotten at once', async () => {
    const s = await signedIn();
    await s.api.site.load();
    s.api.site.choose('wildlife');
    const before = s.api.site.current().turn;
    s.fetch.mockImplementationOnce(async () => json({ error: 'no_site' }, 403));
    const st = await s.api.site.load();
    expect(st).toMatchObject({ site: null, sites: [], pending: true, none: true });
    expect(st.turn).toBeGreaterThan(before); // what was made for the website before is refused from now on
    const sent = s.calls.length;
    expect(await s.api.call('posts.list' as RouteName, {}, undefined, st.turn)).toEqual(CHANGED);
    expect(s.calls.length).toBe(sent);
  });
});

describe('a call made for an earlier turn', () => {
  it('is refused before anything is sent', async () => {
    const { api, calls } = await signedIn();
    const before = (await api.site.load()).turn;
    api.site.choose('wildlife');
    const sent = calls.length;
    expect(await api.call('posts.list' as RouteName, {}, undefined, before)).toEqual(CHANGED);
    expect(await api.call('drafts.save' as RouteName, { draftId: 'd1' }, { data: {}, body: 'text of the other website', rev: 1 }, before)).toEqual(CHANGED);
    expect(calls.length).toBe(sent);
  });

  it('goes through when the turn is the one of now', async () => {
    const { api, calls } = await signedIn();
    await api.site.load();
    const now = api.site.choose('wildlife').turn;
    const r = await api.call('posts.list' as RouteName, {}, undefined, now);
    expect(r.ok).toBe(true);
    expect(calls.at(-1)?.path).toBe('/v1/sites/wildlife/posts');
  });

  it('a call that belongs to no website (the account, the team) is never refused for its turn', async () => {
    const { api, calls } = await signedIn();
    const before = (await api.site.load()).turn;
    api.site.choose('wildlife');
    expect((await api.call('me.get' as RouteName, {}, undefined, before)).ok).toBe(true);
    expect(calls.at(-1)?.path).toBe('/v1/me');
    expect((await api.call('team.list' as RouteName, {}, undefined, before)).ok).toBe(true);
  });
});

describe('an answer that arrives after the website changed', () => {
  it('is not handed over: the page gets site_changed, never the other website\'s list', async () => {
    const { api, hold } = await signedIn();
    await api.site.load();
    const release = hold('/v1/sites/mayobe/posts');
    const pending = api.call('posts.list' as RouteName, {});
    await tick();
    api.site.choose('wildlife');
    release();
    expect(await pending).toEqual(CHANGED);
  });

  it('also when the website was changed and changed back while it was on its way', async () => {
    const { api, hold } = await signedIn();
    await api.site.load();
    const release = hold('/v1/sites/mayobe/stats/overview');
    const pending = api.call('stats.overview' as RouteName, { range: 'week' });
    await tick();
    api.site.choose('wildlife');
    api.site.choose('mayobe');
    release();
    expect(await pending).toEqual(CHANGED);
  });

  it('also a refusal, with whatever it carried', async () => {
    const { api, hold, fetch } = await signedIn();
    await api.site.load();
    const release = hold('/v1/sites/mayobe/drafts/d1');
    fetch.mockImplementationOnce(async () => {
      await new Promise<void>((r) => setTimeout(r, 5));
      return json({ error: 'newer_version', rev: 9, body: 'the first website\'s text' }, 409);
    });
    const pending = api.call('drafts.save' as RouteName, { draftId: 'd1' }, { data: {}, body: 'x', rev: 1 });
    await tick();
    api.site.choose('wildlife');
    release();
    expect(await pending).toEqual(CHANGED);
  });

  it('an answer that belongs to no website is handed over as always', async () => {
    const { api, hold } = await signedIn();
    await api.site.load();
    const release = hold('/v1/me');
    const pending = api.call('me.get' as RouteName, {});
    await tick();
    api.site.choose('wildlife');
    release();
    expect((await pending).ok).toBe(true);
  });

  it('an answer for the website still chosen is handed over', async () => {
    const { api, hold } = await signedIn();
    await api.site.load();
    api.site.choose('wildlife');
    const release = hold('/v1/sites/wildlife/posts');
    const pending = api.call('posts.list' as RouteName, {});
    await tick();
    release();
    expect(await pending).toEqual({ ok: true, data: { from: '/v1/sites/wildlife/posts' } });
  });
});

describe('the address of a call', () => {
  it('is the website chosen when the call was made, whatever is chosen while it waits to be sent', async () => {
    const { api, calls } = await signedIn();
    await api.site.load();
    // two calls made one after the other, the website changed between them in the same tick
    const a = api.call('posts.list' as RouteName, {});
    api.site.choose('wildlife');
    const b = api.call('posts.list' as RouteName, {});
    await Promise.all([a, b]);
    const posts = calls.filter((c) => c.path.endsWith('/posts')).map((c) => c.path);
    expect(posts).toEqual(['/v1/sites/mayobe/posts', '/v1/sites/wildlife/posts']);
    expect(await a).toEqual(CHANGED);
    expect((await b).ok).toBe(true);
  });
});
