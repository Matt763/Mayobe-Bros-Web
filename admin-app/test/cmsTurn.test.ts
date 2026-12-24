// The page's side of "two websites, never mixed" (src/renderer/lib/cms.ts): every call the page makes carries the turn of the
// website it is showing, set in one place (stores.ts, when the page is shown a website). Main refuses a call for a website's
// own address that was made for another turn (test/siteTurn.test.ts). A screen cannot choose the turn itself.
import { describe, it, expect, vi, beforeAll } from 'vitest';

const raw = { call: vi.fn(async (..._a: unknown[]) => ({ ok: true, data: null })) };
let mod: typeof import('../src/renderer/lib/cms');

beforeAll(async () => {
  vi.stubGlobal('window', { cms: raw });
  mod = await import('../src/renderer/lib/cms');
});

describe('the turn goes with every call', () => {
  it('before main has said which website: none is sent (main then refuses a call for a website\'s own address)', async () => {
    await mod.cms.call('posts.list');
    expect(raw.call).toHaveBeenLastCalledWith('posts.list', undefined, undefined, undefined);
  });

  it('the turn the page was shown, on every call after', async () => {
    mod.setSiteTurn(4);
    await mod.cms.call('posts.list', { q: 1 });
    expect(raw.call).toHaveBeenLastCalledWith('posts.list', { q: 1 }, undefined, 4);
    await mod.cms.call('drafts.save', { draftId: 'd' }, { body: 'x' });
    expect(raw.call).toHaveBeenLastCalledWith('drafts.save', { draftId: 'd' }, { body: 'x' }, 4);
    mod.setSiteTurn(5);
    await mod.cms.call('me.get');
    expect(raw.call).toHaveBeenLastCalledWith('me.get', undefined, undefined, 5);
  });

  it('a screen cannot name a turn of its own', async () => {
    mod.setSiteTurn(6);
    await (mod.cms.call as (...a: unknown[]) => Promise<unknown>)('posts.list', {}, undefined, 99);
    expect(raw.call).toHaveBeenLastCalledWith('posts.list', {}, undefined, 6);
  });

  it('a screen\'s own bridge keeps the turn it was made in, whatever website is shown later', async () => {
    mod.setSiteTurn(7);
    const screen = mod.siteCms();
    await screen.call('drafts.save', { draftId: 'd' }, { body: 'x' });
    expect(raw.call).toHaveBeenLastCalledWith('drafts.save', { draftId: 'd' }, { body: 'x' }, 7);
    mod.setSiteTurn(8); // the person changed website; the old screen's upload or queued save still runs
    await screen.call('media.put', { draftId: 'd', name: 'a.webp' }, new Uint8Array(1));
    expect(raw.call.mock.calls.at(-1)?.[3]).toBe(7); // main refuses it: made for another turn
    await mod.cms.call('posts.list');
    expect(raw.call.mock.calls.at(-1)?.[3]).toBe(8); // what follows the page carries the turn of now
    const next = mod.siteCms();
    await next.call('posts.list');
    expect(raw.call.mock.calls.at(-1)?.[3]).toBe(8);
    // a screen made before main said which website sends no turn, ever (main refuses its calls for a website's address)
    mod.setSiteTurn(-1);
    const early = mod.siteCms();
    mod.setSiteTurn(9);
    await early.call('posts.list');
    expect(raw.call.mock.calls.at(-1)?.[3]).toBe(undefined);
  });

  it('unknown again (sign-out): none is sent', async () => {
    mod.setSiteTurn(-1);
    await mod.cms.call('posts.list');
    expect(raw.call).toHaveBeenLastCalledWith('posts.list', undefined, undefined, undefined);
    for (const bad of [1.5, NaN, Infinity, -7]) {
      mod.setSiteTurn(bad);
      await mod.cms.call('posts.list');
      expect(raw.call, String(bad)).toHaveBeenLastCalledWith('posts.list', undefined, undefined, undefined);
    }
  });

  it('an answer that says the website changed does not mark the server as unreachable', async () => {
    const { get } = await import('svelte/store');
    mod.setSiteTurn(1);
    await mod.cms.call('me.get');
    expect(get(mod.connection)).toBe('live');
    raw.call.mockResolvedValueOnce({ ok: false, status: 0, error: 'site_changed' } as never);
    await mod.cms.call('posts.list');
    expect(get(mod.connection)).toBe('live');
  });
});
