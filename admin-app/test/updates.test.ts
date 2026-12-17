// The window's side of updates (src/renderer/lib/updates.ts): the words for each state, the banner rule and "Restart to update".
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import type { UpdateState } from '../src/shared/ipc';

// lib/stores.ts reads window.cms when it loads; a plain object is enough here
vi.hoisted(() => {
  (globalThis as unknown as { window: unknown }).window = { cms: {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
});
import { UPDATE_TEXT, answerRestart, bannerText, closeBanner, dismissed, requestRestart, restartAsk, runUpdate, updateState, updateView, watchUpdates } from '../src/renderer/lib/updates';
import { editorFlush } from '../src/renderer/lib/stores';

const base = { current: '0.2.1', lastChecked: null };
const S: Record<string, UpdateState> = {
  idle: { ...base, state: 'idle' },
  checking: { ...base, state: 'checking' },
  none: { ...base, state: 'none', lastChecked: 1_700_000_000_000 },
  available: { ...base, state: 'available', version: '0.3.0', notes: 'New things' },
  downloading: { ...base, state: 'downloading', version: '0.3.0', percent: 42 },
  verifying: { ...base, state: 'verifying', version: '0.3.0' },
  ready: { ...base, state: 'ready', version: '0.3.0', onQuit: false },
  readyQuit: { ...base, state: 'ready', version: '0.3.0', onQuit: true },
  error: { ...base, state: 'error', reason: 'The update could not be verified and was not installed.', version: '0.3.0' },
  unsupported: { ...base, state: 'unsupported', reason: 'This install (a .deb package) cannot update itself.', url: 'https://github.com/Matt763/Mayobe-Bros-Web/releases/latest' },
};

describe('updateView', () => {
  it('has a headline for every state and offers the right buttons', () => {
    const ids = (k: string) => updateView(S[k]).actions.map((a) => a.id);
    expect(ids('idle')).toEqual(['check']);
    expect(ids('checking')).toEqual([]);
    expect(ids('none')).toEqual(['check']);
    expect(ids('available')).toEqual(['download']);
    expect(ids('downloading')).toEqual([]);
    expect(ids('verifying')).toEqual([]);
    expect(ids('ready')).toEqual(['install', 'later']);
    expect(ids('readyQuit')).toEqual(['install']);
    expect(ids('error')).toEqual(['check']);
    expect(ids('unsupported')).toEqual([]);
    for (const k of Object.keys(S)) expect(updateView(S[k]).headline.length).toBeGreaterThan(3);
  });
  it('shows progress only while downloading or checking the file, and the link only when the install cannot update', () => {
    expect(updateView(S.downloading).progress).toBe(42);
    expect(updateView(S.verifying).progress).toBe(100);
    expect(updateView(S.available).progress).toBeNull();
    expect(updateView(S.unsupported).link).toBe('https://github.com/Matt763/Mayobe-Bros-Web/releases/latest');
    expect(updateView(S.ready).link).toBeNull();
    expect(updateView(S.available).notes).toBe('New things');
    expect(updateView(S.downloading).busy && updateView(S.verifying).busy && updateView(S.checking).busy).toBe(true);
    expect(updateView(S.available).busy).toBe(false);
  });
  it('the ready state explains the choice and the restart notice replaces the line', () => {
    expect(updateView(S.ready).detail).toMatch(/Restart/);
    expect(updateView(S.readyQuit).detail).toMatch(/when you close the app/);
    expect(updateView({ ...base, state: 'ready', version: '0.3.0', onQuit: false, notice: 'Saving is in progress. Try again in a moment.' }).detail).toMatch(/Saving/);
  });
  it('no word the person reads is "Sorry", "Please", an exclamation mark or "code"', () => {
    for (const k of Object.keys(S)) {
      const v = updateView(S[k]);
      for (const t of [v.headline, v.detail, ...v.actions.map((a) => a.label)]) expect(t, `${k}: ${t}`).not.toMatch(/sorry|please|!|\bcodes?\b/i);
    }
    for (const t of Object.values(UPDATE_TEXT)) expect(t).not.toMatch(/sorry|please|!|\bcodes?\b/i);
  });
  it('before the first answer it says it is loading and offers nothing', () => {
    const v = updateView(null);
    expect(v.busy).toBe(true);
    expect(v.actions).toEqual([]);
  });
});

describe('bannerText', () => {
  it('shows for an available or a ready version, not for anything else', () => {
    expect(bannerText(S.available)).toMatchObject({ text: 'Version 0.3.0 is available.', action: 'download' });
    expect(bannerText(S.ready)).toMatchObject({ text: 'Version 0.3.0 is ready. Restart to update.', action: 'install' });
    for (const k of ['idle', 'checking', 'none', 'downloading', 'verifying', 'readyQuit', 'error', 'unsupported']) expect(bannerText(S[k]), k).toBeNull();
    expect(bannerText(null)).toBeNull();
  });
  it('closing it hides it for that version only', () => {
    expect(bannerText(S.ready, new Set(['0.3.0']))).toBeNull();
    expect(bannerText({ ...base, state: 'ready', version: '0.4.0', onQuit: false }, new Set(['0.3.0']))).not.toBeNull();
    dismissed.set(new Set());
    closeBanner('0.3.0');
    expect(get(dismissed).has('0.3.0')).toBe(true);
  });
});

function bridge(answer: UpdateState = S.ready) {
  return {
    update: {
      check: vi.fn(async () => S.checking),
      download: vi.fn(async () => S.downloading),
      install: vi.fn(async () => answer),
      later: vi.fn(async () => S.readyQuit),
    },
  };
}

describe('Restart to update', () => {
  beforeEach(() => {
    editorFlush.set(null);
    restartAsk.set(false);
    updateState.set(null);
    localStorage_clear();
  });

  it('installs at once when there is no editor and nothing unsaved', async () => {
    const b = bridge();
    await runUpdate(b, 'install');
    expect(b.update.install).toHaveBeenCalledTimes(1);
    expect(get(restartAsk)).toBe(false);
  });

  it('an open editor saves first; installs only after it reports saved', async () => {
    const order: string[] = [];
    editorFlush.set(async () => {
      order.push('flush');
      return true;
    });
    const b = bridge();
    b.update.install.mockImplementation(async () => {
      order.push('install');
      return S.ready;
    });
    await requestRestart(b);
    expect(order).toEqual(['flush', 'install']);
  });

  it('when the editor could not save, nothing installs and the person is asked', async () => {
    editorFlush.set(async () => false);
    const b = bridge();
    await requestRestart(b);
    expect(b.update.install).not.toHaveBeenCalled();
    expect(get(restartAsk)).toBe(true);
    await answerRestart(b, false);
    expect(get(restartAsk)).toBe(false);
    expect(b.update.install).not.toHaveBeenCalled();
    await requestRestart(b);
    await answerRestart(b, true);
    expect(b.update.install).toHaveBeenCalledTimes(1);
    expect(UPDATE_TEXT.unsaved).toMatch(/unsaved changes/);
  });

  it('a flush that throws counts as unsaved', async () => {
    editorFlush.set(async () => {
      throw new Error('x');
    });
    const b = bridge();
    await requestRestart(b);
    expect(get(restartAsk)).toBe(true);
    expect(b.update.install).not.toHaveBeenCalled();
  });

  it('the other buttons answer the new state into the store', async () => {
    const b = bridge();
    await runUpdate(b, 'check');
    expect(get(updateState)?.state).toBe('checking');
    await runUpdate(b, 'download');
    expect(get(updateState)?.state).toBe('downloading');
    await runUpdate(b, 'later');
    expect(get(updateState)).toMatchObject({ state: 'ready', onQuit: true });
  });

  it('a refused press leaves the state as it was', async () => {
    const b = bridge();
    b.update.check.mockRejectedValue(new Error('refused'));
    updateState.set(S.none);
    await runUpdate(b, 'check');
    expect(get(updateState)?.state).toBe('none');
  });
});

describe('watchUpdates', () => {
  it('loads the state, follows the event and stops', async () => {
    let cb: () => void = () => {};
    const off = vi.fn();
    const state = vi.fn(async () => S.none);
    const stop = watchUpdates({ update: { state }, on: (_e, f) => { cb = f; return off; } });
    await Promise.resolve();
    await Promise.resolve();
    expect(get(updateState)?.state).toBe('none');
    state.mockResolvedValue(S.available);
    cb();
    await Promise.resolve();
    await Promise.resolve();
    expect(get(updateState)?.state).toBe('available');
    stop();
    expect(off).toHaveBeenCalled();
  });
});

function localStorage_clear() {
  try {
    globalThis.localStorage?.clear();
  } catch {
    /* node has none */
  }
}
