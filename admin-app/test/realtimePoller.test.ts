// Stats > Real time timing (lib/realtimePoller.ts) with fake timers: nothing runs after the panel closes (timers
// cleared, a late answer applied nowhere, no call, no storage), no request and no count while the app is locked, and the
// wiring in Realtime.svelte / Stats.svelte that closes the panel on tab change, a new person and sign-out.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPoller } from '../src/renderer/lib/realtimePoller';
import { createCallBudget, CALLS_KEY, REFRESH_MS, IDLE_STOP_MS } from '../src/renderer/lib/stats';

type Pending = { resolve: (v: string) => void };

function rig(opts: { locked?: boolean; focused?: boolean } = {}) {
  const writes: string[] = [];
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      writes.push(k);
      store.set(k, v);
    },
  };
  const budget = createCallBudget({ storage, memory: new Map(), now: () => Date.now() });
  const pending: Pending[] = [];
  const applied: string[] = [];
  const fetch = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        pending.push({ resolve });
      }),
  );
  const p = createPoller<string>({
    fetch,
    apply: (r) => applied.push(r),
    take: () => budget.take(7),
    locked: opts.locked ?? false,
    focused: opts.focused ?? true,
    visible: true,
  });
  const answerAll = async (v = 'ok') => {
    while (pending.length) pending.shift()!.resolve(v);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { p, fetch, applied, pending, writes, budget, answerAll };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T09:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('realtime poller', () => {
  it('asks once, then again every 60 s while visible, focused and unlocked', async () => {
    const r = rig();
    void r.p.start();
    await r.answerAll();
    expect(r.fetch).toHaveBeenCalledTimes(1);
    expect(r.p.armed).toBe(true);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    await r.answerAll();
    expect(r.fetch).toHaveBeenCalledTimes(2);
    expect(r.applied).toEqual(['ok', 'ok']);
  });

  it('destroy clears the timer: nothing more is asked', async () => {
    const r = rig();
    void r.p.start();
    await r.answerAll();
    expect(r.p.armed).toBe(true);
    r.p.destroy();
    expect(r.p.armed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * REFRESH_MS);
    expect(r.fetch).toHaveBeenCalledTimes(1);
  });

  it('a late answer after destroy changes nothing, arms nothing, asks nothing and writes no storage', async () => {
    const r = rig();
    void r.p.start(); // on its way
    expect(r.fetch).toHaveBeenCalledTimes(1);
    const writesBefore = r.writes.length;
    r.p.destroy();
    await r.answerAll('late');
    expect(r.applied).toEqual([]);
    expect(r.p.armed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * REFRESH_MS);
    expect(r.fetch).toHaveBeenCalledTimes(1);
    expect(r.writes.length).toBe(writesBefore);
    await r.p.refresh(); // a press that lands after the close
    expect(r.fetch).toHaveBeenCalledTimes(1);
    expect(r.writes.length).toBe(writesBefore);
  });

  it('stops while the window has no focus and asks again when it comes back', async () => {
    const r = rig();
    void r.p.start();
    await r.answerAll();
    r.p.setFocused(false);
    expect(r.p.armed).toBe(false);
    await vi.advanceTimersByTimeAsync(5 * REFRESH_MS);
    expect(r.fetch).toHaveBeenCalledTimes(1);
    r.p.setFocused(true);
    await r.answerAll();
    expect(r.fetch).toHaveBeenCalledTimes(2);
  });

  it('locked: no request, no count against the 600, no timer; unlock resumes', async () => {
    const r = rig();
    void r.p.start();
    await r.answerAll();
    expect(r.budget.used(7)).toBe(1);
    r.p.setLocked(true);
    expect(r.p.armed).toBe(false);
    await vi.advanceTimersByTimeAsync(5 * REFRESH_MS);
    await r.p.refresh(); // the Refresh button under the lock
    expect(r.fetch).toHaveBeenCalledTimes(1);
    expect(r.budget.used(7)).toBe(1);
    r.p.setLocked(false);
    await r.answerAll();
    expect(r.fetch).toHaveBeenCalledTimes(2);
    expect(r.budget.used(7)).toBe(2);
    expect(r.p.armed).toBe(true);
  });

  it('locked: no timer runs at all, whatever else happens (focus, visibility, input, Refresh); unlock arms it again', async () => {
    const r = rig();
    void r.p.start();
    await r.answerAll();
    r.p.setLocked(true);
    r.p.setFocused(false);
    r.p.setFocused(true);
    r.p.setVisible(false);
    r.p.setVisible(true);
    r.p.input();
    await r.p.refresh();
    // count the timer rounds over ten minutes: a loop that keeps ticking under the lock shows here
    let rounds = 0;
    for (let i = 0; i < 600; i++) {
      if (r.p.armed || vi.getTimerCount() > 0) rounds += 1;
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(rounds).toBe(0);
    expect(r.p.armed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(r.fetch).toHaveBeenCalledTimes(1);
    r.p.setLocked(false);
    await r.answerAll();
    expect(r.fetch).toHaveBeenCalledTimes(2);
    expect(r.p.armed).toBe(true);
  });

  it('a panel opened under the lock asks nothing until unlocked (and only when focused)', async () => {
    const r = rig({ locked: true, focused: false });
    await r.p.start();
    await vi.advanceTimersByTimeAsync(5 * REFRESH_MS);
    expect(r.fetch).not.toHaveBeenCalled();
    expect(r.budget.used(7)).toBe(0);
    r.p.setLocked(false); // unlocked but the window has no focus
    await vi.advanceTimersByTimeAsync(5 * REFRESH_MS);
    expect(r.fetch).not.toHaveBeenCalled();
    r.p.setFocused(true);
    await r.answerAll();
    expect(r.fetch).toHaveBeenCalledTimes(1);
  });

  it('stops after 30 minutes without input; Refresh starts it again', async () => {
    const stopped: boolean[] = [];
    const fetch = vi.fn(async () => 'ok');
    const p = createPoller<string>({ fetch, apply: () => {}, take: () => true, onStopped: (b) => stopped.push(b) });
    await p.start();
    await vi.advanceTimersByTimeAsync(IDLE_STOP_MS + 2 * REFRESH_MS);
    expect(stopped).toEqual([true]);
    const n = fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * REFRESH_MS);
    expect(fetch.mock.calls.length).toBe(n);
    await p.refresh();
    expect(stopped).toEqual([true, false]);
    expect(fetch.mock.calls.length).toBe(n + 1);
    p.destroy();
  });

  it('a refused budget is said once and arms nothing', async () => {
    const limited: boolean[] = [];
    const fetch = vi.fn(async () => 'ok');
    const p = createPoller<string>({ fetch, apply: () => {}, take: () => false, onLimited: (b) => limited.push(b) });
    await p.start();
    expect(fetch).not.toHaveBeenCalled();
    expect(limited).toEqual([true]);
    expect(p.armed).toBe(false);
  });

  it('the storage key is the one listed', () => {
    expect(CALLS_KEY).toBe('mb-admin-stats-calls');
  });
});

describe('Real time wiring (source contract)', () => {
  const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
  const rt = read('../src/renderer/screens/stats/Realtime.svelte');
  const stats = read('../src/renderer/screens/stats/Stats.svelte');

  it('Realtime.svelte ends the poller and the lock subscription when it unmounts', () => {
    const destroy = rt.slice(rt.indexOf('onDestroy('));
    expect(destroy).toMatch(/poller\.destroy\(\)/);
    expect(destroy).toMatch(/offLocked\(\)/);
    expect(rt).toMatch(/locked\.subscribe\(\(l\) => poller\.setLocked\(l\)\)/);
    expect(rt).not.toMatch(/\bsetTimeout\(/); // no timer of its own outside the tested poller
  });

  it('Stats.svelte makes the panel again for a new tab or a new person', () => {
    expect(stats).toMatch(/\{#key `\$\{view\.tab\}:\$\{userId\}`\}/);
  });
});
