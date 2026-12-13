// The loader's timing (lib/loading.ts): a fast wait shows no loader; one that shows stays at least MIN_SHOWN_MS; quick
// flips never show two loaders; nothing is left running when the last subscriber leaves.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { writable, get } from 'svelte/store';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { delayedFlag, waitFlag, SHOW_AFTER_MS, MIN_SHOWN_MS } from '../src/renderer/lib/loading';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function watch(src: ReturnType<typeof writable<boolean>>, opts?: Parameters<typeof delayedFlag>[1]) {
  const flag = delayedFlag(src, opts);
  const seen: boolean[] = [];
  const stop = flag.subscribe((v) => seen.push(v));
  return { flag, seen, stop, ups: () => seen.filter((v, i) => v && !seen[i - 1]).length };
}

describe('delayedFlag', () => {
  it('has the agreed values', () => {
    expect(SHOW_AFTER_MS).toBe(180);
    expect(MIN_SHOWN_MS).toBe(450);
  });
  it('never shows for a source that is true for only 100 ms', () => {
    const src = writable(false);
    const w = watch(src);
    src.set(true);
    vi.advanceTimersByTime(100);
    src.set(false);
    vi.advanceTimersByTime(2000);
    expect(w.seen).not.toContain(true);
    w.stop();
  });
  it('shows at 180 ms and, when the source falls at 300 ms, keeps it until 630 ms', () => {
    const src = writable(false);
    const w = watch(src);
    src.set(true);
    vi.advanceTimersByTime(179);
    expect(get(w.flag)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(get(w.flag)).toBe(true);
    vi.advanceTimersByTime(120); // 300 ms
    src.set(false);
    vi.advanceTimersByTime(180); // 480 ms: still shown
    expect(get(w.flag)).toBe(true);
    vi.advanceTimersByTime(149); // 629 ms
    expect(get(w.flag)).toBe(true);
    vi.advanceTimersByTime(1); // 630 ms
    expect(get(w.flag)).toBe(false);
    w.stop();
  });
  it('falls at once when the source falls after the minimum has passed', () => {
    const src = writable(false);
    const w = watch(src);
    src.set(true);
    vi.advanceTimersByTime(1000);
    src.set(false);
    expect(get(w.flag)).toBe(false);
    w.stop();
  });
  it('true, false, true inside 100 ms shows one flag', () => {
    const src = writable(false);
    const w = watch(src);
    src.set(true);
    vi.advanceTimersByTime(40);
    src.set(false);
    vi.advanceTimersByTime(30);
    src.set(true);
    vi.advanceTimersByTime(1000);
    src.set(false);
    vi.advanceTimersByTime(1000);
    expect(w.ups()).toBe(1);
    w.stop();
  });
  it('a second wait inside the minimum keeps the same loader (no hide and show)', () => {
    const src = writable(false);
    const w = watch(src);
    src.set(true);
    vi.advanceTimersByTime(200);
    src.set(false);
    vi.advanceTimersByTime(100);
    src.set(true);
    vi.advanceTimersByTime(1000);
    src.set(false);
    vi.advanceTimersByTime(1000);
    expect(w.ups()).toBe(1);
    expect(get(w.flag)).toBe(false);
    w.stop();
  });
  it('clears its timers when the last subscriber leaves', () => {
    const src = writable(true);
    const w = watch(src);
    expect(vi.getTimerCount()).toBe(1);
    w.stop();
    expect(vi.getTimerCount()).toBe(0);
    const v = writable(true);
    const x = watch(v);
    vi.advanceTimersByTime(200);
    v.set(false);
    expect(vi.getTimerCount()).toBe(1);
    x.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('takes its own timing', () => {
    const src = writable(false);
    const w = watch(src, { showAfter: 50, minShown: 100 });
    src.set(true);
    vi.advanceTimersByTime(50);
    expect(get(w.flag)).toBe(true);
    src.set(false);
    vi.advanceTimersByTime(99);
    expect(get(w.flag)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(get(w.flag)).toBe(false);
    w.stop();
  });
});

describe('the loader stylesheet (brand/logo.css)', () => {
  const css = readFileSync(fileURLToPath(new URL('../src/renderer/brand/logo.css', import.meta.url)), 'utf8');
  const hand = css.slice(css.indexOf('hand-written below'));
  it('swirls with transform alone, in keyframes named mbl-*', () => {
    const frames = [...hand.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?)\}\s*\}/g)];
    expect(frames.map((f) => f[1]).sort()).toEqual(['mbl-breathe', 'mbl-turn-ccw', 'mbl-turn-cw']);
    for (const [, , body] of frames) for (const prop of body.matchAll(/([a-z-]+)\s*:/g)) expect(prop[1]).toBe('transform');
  });
  it('turns and sets will-change only while the loader is shown', () => {
    for (const rule of hand.matchAll(/([^{}]+)\{([^{}]*(?:animation:\s*mbl-|will-change:\s*transform)[^{}]*)\}/g)) {
      expect(rule[1]).toContain('.is-shown');
    }
  });
  it('stands still under reduced motion (no swirl, no fade)', () => {
    const reduced = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(hand)?.[1] ?? '';
    expect(reduced).toMatch(/\.mbl-loader\.is-shown \.mbl-half \{ animation: none;/);
    expect(reduced).toMatch(/transition: none/);
  });
  it('the sizes are 28, 56 and 96 px', () => {
    expect(hand).toMatch(/\.mbl-loader\.sm \{ --mbl-size: 28px; \}/);
    expect(hand).toMatch(/\.mbl-loader\.md \{ --mbl-size: 56px; \}/);
    expect(hand).toMatch(/\.mbl-loader\.lg \{ --mbl-size: 96px; \}/);
  });
});

describe('waitFlag', () => {
  it('is a delayedFlag fed by set', () => {
    const w = waitFlag();
    const stop = w.shown.subscribe(() => {});
    w.set(true);
    vi.advanceTimersByTime(SHOW_AFTER_MS);
    expect(get(w.shown)).toBe(true);
    w.set(false); // the load ended right after the loader appeared: it stays its minimum time
    expect(get(w.shown)).toBe(true);
    vi.advanceTimersByTime(MIN_SHOWN_MS);
    expect(get(w.shown)).toBe(false);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
