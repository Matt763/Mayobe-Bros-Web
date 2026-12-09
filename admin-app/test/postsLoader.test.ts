import { describe, it, expect } from 'vitest';
import { get } from 'svelte/store';
import { createPostsLoader, findPost } from '../src/renderer/lib/postsLoader';
import type { CallResult } from '../src/shared/ipc';

const ok = (titles: string[]): CallResult => ({ ok: true, data: titles.map((t, i) => ({ slug: `s${i}`, title: t, status: 'live', date: `2026-01-0${i + 1}` })) });

function fake() {
  const calls: ((r: CallResult) => void)[] = [];
  const request = () => new Promise<CallResult>((r) => calls.push(r));
  return { calls, request };
}

describe('the shared post loader', () => {
  it('asks once and reuses the answer; two screens asking at once share one request', async () => {
    const f = fake();
    const l = createPostsLoader(f.request);
    const a = l.load();
    const b = l.load();
    expect(f.calls).toHaveLength(1);
    expect(get(l.state)).toBe('loading');
    f.calls[0](ok(['One', 'Two']));
    await Promise.all([a, b]);
    expect(get(l.state)).toBe('ready');
    expect(get(l.rows).map((r) => r.title)).toEqual(['Two', 'One']); // newest first
    await l.load();
    expect(f.calls).toHaveLength(1);
  });
  it('force asks again; an older answer arriving late is dropped', async () => {
    const f = fake();
    const l = createPostsLoader(f.request);
    const first = l.load();
    const second = l.load({ force: true });
    expect(f.calls).toHaveLength(2);
    f.calls[1](ok(['New']));
    await second;
    f.calls[0](ok(['Old']));
    await first;
    expect(get(l.rows).map((r) => r.title)).toEqual(['New']);
  });
  it('a failure keeps the rows loaded before and says error; reset (sign-out) empties it and drops an answer on its way', async () => {
    const f = fake();
    const l = createPostsLoader(f.request);
    const p = l.load();
    f.calls[0](ok(['Kept']));
    await p;
    const q = l.load({ force: true });
    f.calls[1]({ ok: false, status: 0, error: 'network' });
    await q;
    expect(get(l.state)).toBe('error');
    expect(get(l.rows).map((r) => r.title)).toEqual(['Kept']);
    const late = l.load({ force: true });
    l.reset();
    f.calls[2](ok(['Someone else']));
    await late;
    expect(get(l.rows)).toEqual([]);
    expect(get(l.state)).toBe('idle');
  });
  it('a request that throws counts as a failure', async () => {
    const l = createPostsLoader(() => Promise.reject(new Error('x')));
    await l.load();
    expect(get(l.state)).toBe('error');
  });
  it('"Open post" before the list has loaded waits for the load, then finds the post (its draft first)', async () => {
    const f = fake();
    const l = createPostsLoader(f.request);
    const waiting: boolean[] = [];
    const found = findPost(l, 's1', (w) => waiting.push(w));
    expect(f.calls).toHaveLength(1);
    f.calls[0]({ ok: true, data: [
      { slug: 's0', title: 'Zero', status: 'live', date: '2026-01-01' },
      { slug: 's1', title: 'One', status: 'live+draft', date: '2026-01-02', draftId: 'd1', updatedAt: 1 },
    ] });
    expect((await found)?.title).toBe('One');
    expect(waiting).toEqual([true, false]);
    // already loaded: no new request, no waiting note
    const again: boolean[] = [];
    expect((await findPost(l, 's0', (w) => again.push(w)))?.title).toBe('Zero');
    expect(f.calls).toHaveLength(1);
    expect(again).toEqual([]);
    // read-only and unknown rows: nothing to open
    expect(await findPost(l, 'nope')).toBeNull();
  });
  it('a draft is opened by its id: two drafts with no address open each their own; an empty address opens nothing', async () => {
    const l = createPostsLoader(async () => ({ ok: true, data: [
      { slug: '', title: 'Mine', status: 'draft', draftId: 'd-mine', updatedAt: 2 },
      { slug: '', title: 'Theirs', status: 'draft', draftId: 'd-theirs', updatedAt: 1 },
      { slug: 'live-one', title: 'Live', status: 'live+draft', draftId: 'd-live', updatedAt: 3, date: '2026-01-01' },
    ] }));
    await l.load();
    expect((await findPost(l, { draftId: 'd-theirs' }))?.title).toBe('Theirs');
    expect((await findPost(l, { draftId: 'd-mine' }))?.title).toBe('Mine');
    expect((await findPost(l, { slug: '', draftId: 'd-theirs' }))?.title).toBe('Theirs');
    expect(await findPost(l, '')).toBeNull();
    expect(await findPost(l, { draftId: 'gone' })).toBeNull();
    expect((await findPost(l, { slug: 'live-one' }))?.draftId).toBe('d-live');
  });
});
