// revealWhenReady (src/main/window.ts): a window made with show: false is shown on 'ready-to-show', and ALSO when that event
// never comes. Found 2026-12-23 on Ubuntu 26.04 (GNOME 50, Wayland): with safe graphics the page loaded but 'ready-to-show' did
// not arrive, the window was never shown, and the running app answered every later launch while staying invisible.
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { revealWhenReady, REVEAL_AFTER_LOAD_MS, REVEAL_LATEST_MS, type RevealTarget } from '../src/main/window';

function fakeWin(init: { visible?: boolean } = {}) {
  const s = { visible: init.visible ?? false, destroyed: false };
  const calls: string[] = [];
  const win = new EventEmitter() as EventEmitter & RevealTarget;
  const wc = new EventEmitter();
  Object.assign(win, {
    webContents: wc,
    isDestroyed: () => s.destroyed,
    isVisible: () => s.visible,
    show: () => {
      calls.push('show');
      s.visible = true;
    },
  });
  return { win, wc, s, calls };
}

function clock() {
  const timers: { fn: () => void; ms: number }[] = [];
  return {
    timers,
    setTimeout: (fn: () => void, ms: number) => {
      timers.push({ fn, ms });
    },
    /** Runs the timers that are due after `ms`. */
    run(ms: number) {
      for (const t of timers.filter((x) => x.ms <= ms)) {
        timers.splice(timers.indexOf(t), 1);
        t.fn();
      }
    },
  };
}

describe('revealWhenReady', () => {
  it('shows the window on ready-to-show, after the step that must come first (maximize)', () => {
    const { win, calls } = fakeWin();
    const c = clock();
    revealWhenReady(win, { onReveal: () => calls.push('before'), setTimeout: c.setTimeout });
    expect(calls).toEqual([]);
    win.emit('ready-to-show');
    expect(calls).toEqual(['before', 'show']);
  });

  it('shows it a moment after the page loaded when ready-to-show never comes', () => {
    const { win, wc, calls } = fakeWin();
    const c = clock();
    revealWhenReady(win, { setTimeout: c.setTimeout });
    wc.emit('did-finish-load');
    expect(calls).toEqual([]); // ready-to-show still has its chance: no flash of an unpainted window
    c.run(REVEAL_AFTER_LOAD_MS);
    expect(calls).toEqual(['show']);
  });

  it('shows it at once when the page failed to load (the problem dialog needs a window behind it)', () => {
    const { win, wc, calls } = fakeWin();
    revealWhenReady(win, { setTimeout: clock().setTimeout });
    wc.emit('did-fail-load');
    expect(calls).toEqual(['show']);
  });

  it('shows it at the deadline when nothing at all arrives', () => {
    const { win, calls } = fakeWin();
    const c = clock();
    revealWhenReady(win, { setTimeout: c.setTimeout });
    c.run(REVEAL_LATEST_MS - 1);
    expect(calls).toEqual([]);
    c.run(REVEAL_LATEST_MS);
    expect(calls).toEqual(['show']);
  });

  it('shows it once, whatever arrives afterwards', () => {
    const { win, wc, calls } = fakeWin();
    const c = clock();
    let before = 0;
    revealWhenReady(win, { onReveal: () => (before += 1), setTimeout: c.setTimeout });
    win.emit('ready-to-show');
    wc.emit('did-finish-load');
    wc.emit('did-fail-load');
    c.run(REVEAL_LATEST_MS);
    expect(calls).toEqual(['show']);
    expect(before).toBe(1);
  });

  it('a window already put on screen (a second launch showed it) still gets its first step, and is not shown twice', () => {
    const { win, calls } = fakeWin({ visible: true });
    let before = 0;
    revealWhenReady(win, { onReveal: () => (before += 1), setTimeout: clock().setTimeout });
    win.emit('ready-to-show');
    expect(before).toBe(1);
    expect(calls).toEqual([]);
  });

  it('leaves a destroyed window alone', () => {
    const { win, wc, s, calls } = fakeWin();
    const c = clock();
    let before = 0;
    revealWhenReady(win, { onReveal: () => (before += 1), setTimeout: c.setTimeout });
    s.destroyed = true;
    wc.emit('did-finish-load');
    c.run(REVEAL_LATEST_MS);
    expect(calls).toEqual([]);
    expect(before).toBe(0);
  });

  it('answers a function that shows the window now', () => {
    const { win, calls } = fakeWin();
    const reveal = revealWhenReady(win, { setTimeout: clock().setTimeout });
    reveal();
    reveal();
    expect(calls).toEqual(['show']);
  });

  it('waits a short moment after the load and has a deadline of a few seconds', () => {
    expect(REVEAL_AFTER_LOAD_MS).toBeGreaterThanOrEqual(200);
    expect(REVEAL_AFTER_LOAD_MS).toBeLessThanOrEqual(1500);
    expect(REVEAL_LATEST_MS).toBeGreaterThan(REVEAL_AFTER_LOAD_MS);
    expect(REVEAL_LATEST_MS).toBeLessThanOrEqual(10_000);
  });
});
