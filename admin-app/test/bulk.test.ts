// Several posts at once (src/renderer/lib/bulk.ts): the calls go one after another, the run stops at the first "too many
// requests", the progress is said, and the summary says what was done.
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { runBulk, bulkSummary, leftSelected, allState, toggleAll, BULK_TEXT, BULK_BUDGET, type BulkResult } from '../src/renderer/lib/bulk';
import type { CallResult } from '../src/shared/ipc';

const ok = (n: number): CallResult => ({ ok: true, data: { commit: String(n % 10).repeat(40) } });
const no = (status: number, error: string, more: Record<string, unknown> = {}): CallResult => ({ ok: false, status, error, ...more });
const tick = () => new Promise<void>((r) => setTimeout(r, 1));

describe('the run', () => {
  it('one call after another, in order, never two at a time', async () => {
    let open = 0;
    let most = 0;
    const order: string[] = [];
    const r = await runBulk(['a', 'b', 'c', 'd'], async (s) => {
      open += 1;
      most = Math.max(most, open);
      await tick();
      order.push(s);
      open -= 1;
      return ok(order.length);
    });
    expect(order).toEqual(['a', 'b', 'c', 'd']);
    expect(most).toBe(1);
    expect(r).toEqual({ total: 4, done: ['a', 'b', 'c', 'd'], failed: [], stopped: null, commit: '4'.repeat(40) });
  });
  it('says which one it is working on: 1 of 3, 2 of 3, 3 of 3', async () => {
    const seen: string[] = [];
    await runBulk(['a', 'b', 'c'], async () => ok(1), (at, total) => seen.push(BULK_TEXT.progress(at, total)));
    expect(seen).toEqual(['1 of 3', '2 of 3', '3 of 3']);
  });
  it('stops at the first "too many requests" and sends nothing more', async () => {
    const asked: string[] = [];
    const r = await runBulk(['a', 'b', 'c', 'd', 'e'], async (s) => {
      asked.push(s);
      return s === 'c' ? no(429, 'rate_limited', { retryAfter: 120 }) : ok(1);
    });
    expect(asked).toEqual(['a', 'b', 'c']);
    expect(r.done).toEqual(['a', 'b']);
    expect(r.stopped).toBe('rate_limited');
    expect(r.retryAfter).toBe(120);
    expect(r.failed).toEqual([]);
    // an older server's plain 429 stops it too
    expect((await runBulk(['a', 'b'], async () => no(429, 'http_429'))).stopped).toBe('rate_limited');
  });
  it('a post refused for its own reason is kept for the summary and the run goes on', async () => {
    const r = await runBulk(['a', 'b', 'c'], async (s) => (s === 'b' ? no(409, 'draft_differs') : ok(1)));
    expect(r.done).toEqual(['a', 'c']);
    expect(r.failed).toEqual([{ item: 'b', error: 'draft_differs' }]);
    expect(r.stopped).toBe(null);
  });
  it('stops when the server cannot be reached, when the website changed, and when the screen is left', async () => {
    for (const error of ['network', 'timeout', 'no_server', 'site_changed']) {
      const asked: string[] = [];
      const r = await runBulk(['a', 'b', 'c'], async (s) => {
        asked.push(s);
        return s === 'b' ? no(0, error) : ok(1);
      });
      expect(asked, error).toEqual(['a', 'b']);
      expect(r.stopped, error).toBe('offline');
    }
    let alive = true;
    const asked: string[] = [];
    const r = await runBulk(['a', 'b', 'c'], async (s) => {
      asked.push(s);
      alive = false;
      return ok(1);
    }, () => {}, () => alive);
    expect(asked).toEqual(['a']);
    expect(r.stopped).toBe('left');
  });
  it('a call that throws counts as refused, and the commit is only ever a commit id', async () => {
    const r = await runBulk(['a', 'b'], async (s) => {
      if (s === 'a') throw new Error('bad');
      return { ok: true, data: { commit: 'not-one' } };
    });
    expect(r.failed).toEqual([{ item: 'a', error: 'bad_arguments' }]);
    expect(r.done).toEqual(['b']);
    expect(r.commit).toBe(null);
  });
  it('the budget named in the question is the server\'s', async () => {
    const mod = (await import(fileURLToPath(new URL('../site/cms-worker/src/limits.js', import.meta.url)).replace(/limits\.js$/, 'limits.js'))) as { BUDGETS: Record<string, [number, number]> };
    expect(mod.BUDGETS.publish).toEqual([BULK_BUDGET, 10 * 60 * 1000]);
  });
});

describe('what is said', () => {
  const res = (more: Partial<BulkResult<string>>): BulkResult<string> => ({ total: 7, done: [], failed: [], stopped: null, commit: null, ...more });
  const name = (s: string) => `Post ${s}`;
  it('all done', () => {
    expect(bulkSummary('unpublish', res({ done: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }), name)).toEqual({ ok: true, lines: ['7 posts unpublished.'] });
    expect(bulkSummary('delete', res({ total: 1, done: ['a'] }), name)).toEqual({ ok: true, lines: ['1 post deleted.'] });
  });
  it('stopped by the budget: how many were done and how many were left alone', () => {
    expect(bulkSummary('unpublish', res({ done: ['a', 'b', 'c'], stopped: 'rate_limited', retryAfter: 90 }), name)).toEqual({
      ok: false, lines: ['3 of 7 posts unpublished.', 'Too many requests. Try again in 90 seconds. The other 4 were not changed.'],
    });
    expect(bulkSummary('delete', res({ total: 3, done: ['a', 'b'], stopped: 'offline' }), name).lines).toEqual(['2 of 3 posts deleted.', 'The server could not be reached. The other 1 was not changed.']);
  });
  it('a refused post is named with its reason', () => {
    const s = bulkSummary('unpublish', res({ total: 3, done: ['a', 'c'], failed: [{ item: 'b', error: 'draft_differs' }] }), name);
    expect(s.ok).toBe(false);
    expect(s.lines[0]).toBe('2 of 3 posts unpublished.');
    expect(s.lines[1]).toMatch(/^Post b: This post has an open draft/);
    const many = bulkSummary('delete', res({ total: 8, done: [], failed: Array.from({ length: 8 }, (_x, n) => ({ item: String(n), error: 'not_found' })) }), name);
    expect(many.lines).toHaveLength(7);
    expect(many.lines.at(-1)).toBe('3 more could not be deleted.');
  });
  it('the bar and the questions', () => {
    expect(BULK_TEXT.selected(2)).toBe('2 selected');
    expect(BULK_TEXT.unpublishTitle(2)).toBe('Unpublish 2 posts?');
    expect(BULK_TEXT.deleteTitle(1)).toBe('Delete 1 post?');
    expect(BULK_TEXT.budget(30)).toBe('');
    expect(BULK_TEXT.budget(31)).toMatch(/takes 30 of these in ten minutes/);
  });
});

describe('the selection', () => {
  it('the box in the heading: none, some, all of the posts shown', () => {
    expect(allState(['a', 'b'], new Set())).toBe('none');
    expect(allState(['a', 'b'], new Set(['a']))).toBe('some');
    expect(allState(['a', 'b'], new Set(['a', 'b', 'z']))).toBe('all');
    expect(allState([], new Set(['z']))).toBe('none');
  });
  it('it ticks every post shown, or clears them when all are ticked', () => {
    expect([...toggleAll(['a', 'b'], new Set(['a']))].sort()).toEqual(['a', 'b']);
    expect([...toggleAll(['a', 'b'], new Set(['a', 'b', 'z']))]).toEqual(['z']);
  });
  it('after a run, what was done is no longer selected and the rest stays', () => {
    expect([...leftSelected(new Set(['a', 'b', 'c']), ['a', 'c'])]).toEqual(['b']);
  });
});
