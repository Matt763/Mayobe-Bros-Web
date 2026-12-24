// A second launch of the app (src/main/secondLaunch.ts). The copy that is already open must put a window in front of the
// person: it shows a window that is not on screen (found 2026-12-23: a copy whose window was never shown answered every later
// click with focus() on that invisible window, so the app "did not open at all"), asks the desktop for the front in the same
// turn, and says "already open" in a notice when the desktop refuses. Plain Node: fake windows and a hand-driven clock.
import { describe, it, expect } from 'vitest';
import { createSecondLaunch, ALREADY_OPEN, FORWARD_CHECK_MS, type ForwardWindow } from '../src/main/secondLaunch';

type WinState = { visible: boolean; minimized: boolean; focused: boolean; destroyed: boolean; grantsFocus: boolean };

function fakeWindow(init: Partial<WinState> = {}) {
  const s: WinState = { visible: true, minimized: false, focused: false, destroyed: false, grantsFocus: true, ...init };
  const calls: string[] = [];
  const w: ForwardWindow = {
    isDestroyed: () => s.destroyed,
    isVisible: () => s.visible,
    isMinimized: () => s.minimized,
    isFocused: () => s.focused,
    show: () => {
      calls.push('show');
      s.visible = true;
    },
    restore: () => {
      calls.push('restore');
      s.minimized = false;
    },
    focus: () => {
      calls.push('focus');
      if (s.grantsFocus) s.focused = true;
    },
  };
  return { w, s, calls };
}

function world(opts: { windows?: ForwardWindow[]; started?: boolean } = {}) {
  const windows = opts.windows ?? [];
  const timers: { fn: () => void; ms: number }[] = [];
  const notices: { text: { title: string; body: string }; press: () => void }[] = [];
  const state = { started: opts.started ?? true, made: 0 };
  const second = createSecondLaunch({
    windows: () => windows,
    started: () => state.started,
    createWindow: () => {
      state.made += 1;
    },
    notice: (text, press) => {
      notices.push({ text, press });
    },
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms });
    },
  });
  /** Lets the waiting checks run, as if their time had passed. */
  const tick = () => {
    for (const t of timers.splice(0)) t.fn();
  };
  return { second, windows, timers, notices, state, tick };
}

describe('a second launch while the app has no window', () => {
  it('opens a window when the app is running without one', () => {
    const x = world({ started: true });
    expect(x.second.onSecondLaunch()).toBe('window_made');
    expect(x.state.made).toBe(1);
  });

  it('makes none while the first window is still on its way (the start has not finished)', () => {
    const x = world({ started: false });
    expect(x.second.onSecondLaunch()).toBe('starting');
    expect(x.state.made).toBe(0);
    x.tick();
    expect(x.state.made).toBe(0);
    expect(x.notices).toEqual([]);
  });

  it('does not count a window that is already destroyed', () => {
    const gone = fakeWindow({ destroyed: true });
    const x = world({ windows: [gone.w] });
    expect(x.second.onSecondLaunch()).toBe('window_made');
    expect(gone.calls).toEqual([]);
  });
});

describe('a second launch while the app has a window', () => {
  it('shows a window that was never shown or is hidden, then asks for the front', () => {
    const win = fakeWindow({ visible: false });
    const x = world({ windows: [win.w] });
    expect(x.second.onSecondLaunch()).toBe('forwarded');
    expect(win.calls).toEqual(['show', 'focus']);
    expect(win.s.visible).toBe(true);
  });

  it('restores a minimised window, then asks for the front', () => {
    const win = fakeWindow({ minimized: true });
    const x = world({ windows: [win.w] });
    x.second.onSecondLaunch();
    expect(win.calls).toEqual(['restore', 'focus']);
  });

  it('only asks for the front when the window is on screen (behind others or on another workspace)', () => {
    const win = fakeWindow();
    const x = world({ windows: [win.w] });
    x.second.onSecondLaunch();
    expect(win.calls).toEqual(['focus']);
  });

  it('asks in the same turn: the permission a launch brings is used by the first ask, so nothing may wait for a timer', () => {
    const win = fakeWindow({ visible: false, minimized: true });
    const x = world({ windows: [win.w] });
    x.second.onSecondLaunch();
    // before any timer ran
    expect(win.calls).toEqual(['show', 'restore', 'focus']);
    expect(x.timers.map((t) => t.ms)).toEqual([FORWARD_CHECK_MS]);
  });

  it('says nothing more when the window came to the front', () => {
    const win = fakeWindow({ grantsFocus: true });
    const x = world({ windows: [win.w] });
    x.second.onSecondLaunch();
    x.tick();
    expect(x.notices).toEqual([]);
    expect(x.state.made).toBe(0);
  });

  it('shows the "already open" notice when the desktop did not bring the window forward', () => {
    const win = fakeWindow({ grantsFocus: false });
    const x = world({ windows: [win.w] });
    x.second.onSecondLaunch();
    expect(x.notices).toEqual([]); // not before the desktop had its time
    x.tick();
    expect(x.notices.map((n) => n.text)).toEqual([ALREADY_OPEN]);
  });

  it('pressing the notice asks again (a press carries the permission the launch did not have)', () => {
    const win = fakeWindow({ grantsFocus: false });
    const x = world({ windows: [win.w] });
    x.second.onSecondLaunch();
    x.tick();
    win.calls.length = 0;
    win.s.minimized = true;
    win.s.grantsFocus = true;
    x.notices[0].press();
    expect(win.calls).toEqual(['restore', 'focus']);
    expect(win.s.focused).toBe(true);
    // a press is not followed by another notice
    x.tick();
    expect(x.notices.length).toBe(1);
  });

  it('pressing the notice after the window closed opens a new one', () => {
    const win = fakeWindow({ grantsFocus: false });
    const x = world({ windows: [win.w] });
    x.second.onSecondLaunch();
    x.tick();
    win.s.destroyed = true;
    x.notices[0].press();
    expect(x.state.made).toBe(1);
  });

  it('several launches in a row make one check and one notice', () => {
    const win = fakeWindow({ grantsFocus: false });
    const x = world({ windows: [win.w] });
    x.second.onSecondLaunch();
    x.second.onSecondLaunch();
    x.second.onSecondLaunch();
    expect(x.timers.length).toBe(1);
    expect(win.calls.filter((c) => c === 'focus').length).toBe(3); // every launch still asks at once
    x.tick();
    expect(x.notices.length).toBe(1);
    // a later launch is checked again
    x.second.onSecondLaunch();
    x.tick();
    expect(x.notices.length).toBe(2);
  });

  it('a window that closed before the check is opened again instead of a notice about nothing', () => {
    const win = fakeWindow({ grantsFocus: false });
    const x = world({ windows: [win.w] });
    x.second.onSecondLaunch();
    win.s.destroyed = true;
    x.tick();
    expect(x.notices).toEqual([]);
    expect(x.state.made).toBe(1);
  });

  it('a window that lost the screen again before the check is shown again', () => {
    const win = fakeWindow({ grantsFocus: true });
    const x = world({ windows: [win.w] });
    x.second.onSecondLaunch();
    win.s.visible = false; // focused is still reported, but nothing is on screen
    x.tick();
    expect(x.notices.map((n) => n.text)).toEqual([ALREADY_OPEN]);
  });
});

describe('the "already open" notice', () => {
  it('keeps the wording rules', () => {
    const said = `${ALREADY_OPEN.title} ${ALREADY_OPEN.body}`;
    expect(said).not.toMatch(/sorry|please/i);
    expect(said).not.toContain('!');
    expect(said).not.toMatch(/\bcodes?\b/i);
    expect(ALREADY_OPEN.title).toContain('Mayobe Bros Admin');
  });

  it('gives the desktop a moment, but not long enough to feel like nothing happened', () => {
    expect(FORWARD_CHECK_MS).toBeGreaterThanOrEqual(1000);
    expect(FORWARD_CHECK_MS).toBeLessThanOrEqual(3000);
  });
});
