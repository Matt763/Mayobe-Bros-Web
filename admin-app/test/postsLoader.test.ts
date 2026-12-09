import { describe, it, expect } from 'vitest';
import { get } from 'svelte/store';
import { createPostsLoader } from '../src/renderer/lib/postsLoader';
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
});
