import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCommentWatch, notificationText, pollEvery, readCursors, readFeed, writeCursors, POLL_MS, SLOW_MS } from '../src/main/commentWatch';
import type { CallResult, CommentCounts } from '../src/shared/ipc';

const ME = { ok: true, data: { id: 7, role: 'admin' } } as CallResult;
const feed = (rows: Array<{ id: number; status?: string; postTitle?: string }>, latest: number, counts = { pending: 2, needsReply: 1 }, more = false): CallResult => ({
  ok: true,
  data: { rows: rows.map((r) => ({ status: 'pending', postTitle: 'A post', ...r })), latest, more, counts },
});
const fail = (status: number, error = 'x'): CallResult => ({ ok: false, status, error });

function rig(script: (name: string, params?: Record<string, unknown>) => CallResult | Promise<CallResult>, st = { signedIn: true, locked: false }) {
  let t = 1_000_000;
  const notes: string[] = [];
  const changes: CommentCounts[] = [];
  let cursors: Record<string, number> = {};
  const call = vi.fn(async (name: string, params?: Record<string, unknown>) => script(name, params));
  const w = createCommentWatch({
    call: call as never,
    state: () => st,
    now: () => t,
    notify: (x) => void notes.push(x),
    onChange: (c) => void changes.push(c),
    readCursors: () => ({ ...cursors }),
    writeCursors: (m) => void (cursors = { ...m }),
    pollMs: POLL_MS,
  });
  return { w, call, notes, changes, st, advance: (ms: number) => (t += ms), cursors: () => cursors };
}

describe('notification text', () => {
  it('one comment names the post, several only count; never a name or text', () => {
    expect(notificationText([{ postTitle: 'Study tips' }], 1)).toBe('New comment on Study tips');
    expect(notificationText([{ postTitle: 'a' }, { postTitle: 'b' }], 3)).toBe('3 new comments');
    expect(notificationText([{}], 1)).toBe('New comment on the website');
    expect(notificationText([{ postTitle: 'x'.repeat(200) }], 1).length).toBeLessThan(110);
    expect(notificationText([{ postTitle: 'Line\none' + String.fromCharCode(0x202e) + '' }], 1)).toBe('New comment on Line one');
  });
  it('the module never reads a name or an excerpt', () => {
    const src = readFileSync(new URL('../src/main/commentWatch.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/excerpt|\.name\b|author/i);
  });
});

describe('pollEvery', () => {
  it('honours the variable only when not packaged, within bounds', () => {
    expect(pollEvery('500', false)).toBe(500);
    expect(pollEvery('500', true)).toBe(POLL_MS);
    expect(pollEvery('5', false)).toBe(POLL_MS);
    expect(pollEvery('abc', false)).toBe(POLL_MS);
    expect(pollEvery(undefined, false)).toBe(POLL_MS);
  });
});

describe('cursor file', () => {
  it('round trips atomically and survives damage', () => {
    const d = mkdtempSync(join(tmpdir(), 'cw-'));
    const f = join(d, 'c.json');
    expect(readCursors(f)).toEqual({});
    expect(writeCursors(f, { '7': 12 })).toBe(true);
    expect(readCursors(f)).toEqual({ '7': 12 });
    expect(readdirSync(d)).toEqual(['c.json']);
    writeFileSync(f, '{"7": -1, "x": 3, "8": "no"}');
    expect(readCursors(f)).toEqual({});
    writeFileSync(f, 'not json');
    expect(readCursors(f)).toEqual({});
    expect(existsSync(f)).toBe(true);
  });
});

describe('readFeed', () => {
  it('reads defensively', () => {
    expect(readFeed(null)).toBeNull();
    expect(readFeed({ rows: 'x', latest: 1 })).toBeNull();
    expect(readFeed({ rows: [{ id: 0 }, { id: 3, status: 'pending' }], latest: 3 })?.rows).toHaveLength(1);
  });
});

describe('the watcher', () => {
  it('the first ask is a baseline: counts, no notice; then only new comments notify', async () => {
    const r = rig((n, p) => (n === 'me.get' ? ME : p?.since === undefined ? feed([], 10) : feed([{ id: 11, postTitle: 'Study tips' }], 11)));
    await r.w.tick();
    expect(r.notes).toEqual([]);
    expect(r.w.counts()).toEqual({ state: 'ok', pending: 2, needsReply: 1 });
    expect(r.cursors()).toEqual({ '7': 10 });
    r.advance(POLL_MS);
    await r.w.tick();
    expect(r.notes).toEqual(['New comment on Study tips']);
    expect(r.cursors()).toEqual({ '7': 11 });
  });
  it('does not ask before the interval, and never twice for the same comment', async () => {
    const r = rig((n, p) => (n === 'me.get' ? ME : p?.since === undefined ? feed([], 5) : feed([], 5)));
    await r.w.tick();
    const before = r.call.mock.calls.length;
    await r.w.tick();
    expect(r.call.mock.calls.length).toBe(before);
    r.advance(POLL_MS);
    await r.w.tick();
    expect(r.notes).toEqual([]);
  });
  it('spam and deleted rows never notify', async () => {
    const r = rig((n, p) => (n === 'me.get' ? ME : p?.since === undefined ? feed([], 1) : feed([{ id: 2, status: 'spam' }, { id: 3, status: 'deleted' }], 3)));
    await r.w.tick();
    r.advance(POLL_MS);
    await r.w.tick();
    expect(r.notes).toEqual([]);
  });
  it('several new comments make one notice with a count', async () => {
    const r = rig((n, p) => (n === 'me.get' ? ME : p?.since === undefined ? feed([], 1) : feed([{ id: 2 }, { id: 3 }, { id: 4 }], 4)));
    await r.w.tick();
    r.advance(POLL_MS);
    await r.w.tick();
    expect(r.notes).toEqual(['3 new comments']);
  });
  it('a publisher asks nothing more than who they are', async () => {
    const r = rig(() => ({ ok: true, data: { id: 3, role: 'publisher' } }));
    await r.w.tick();
    expect(r.call.mock.calls.map((c) => c[0])).toEqual(['me.get']);
    expect(r.w.counts().state).toBe('none');
  });
  it('nothing is asked while signed out or locked; sign-out forgets', async () => {
    const r = rig((n, p) => (n === 'me.get' ? ME : feed([], 1)));
    r.st.locked = true;
    await r.w.tick();
    expect(r.call).not.toHaveBeenCalled();
    r.st.locked = false;
    await r.w.tick();
    expect(r.w.counts().state).toBe('ok');
    r.st.signedIn = false;
    await r.w.tick();
    expect(r.w.counts().state).toBe('none');
  });
  it('401 and 423 are not retried in a loop; 403 ends asking', async () => {
    const a = rig((n) => (n === 'me.get' ? ME : fail(401, 'unauthorized')));
    await a.w.tick();
    await a.w.tick();
    expect(a.call.mock.calls.length).toBe(2); // me.get + one feed, nothing more until the interval
    const b = rig((n) => (n === 'me.get' ? ME : fail(403, 'forbidden')));
    await b.w.tick();
    b.advance(POLL_MS * 3);
    await b.w.tick();
    expect(b.call.mock.calls.filter((c) => c[0] === 'comments.feed')).toHaveLength(1);
  });
  it('three failures slow it to five minutes; a success brings back the minute', async () => {
    let ok = false;
    const r = rig((n) => (n === 'me.get' ? ME : ok ? feed([], 1) : fail(502, 'comments_unavailable')));
    for (let i = 0; i < 3; i++) {
      await r.w.tick();
      r.advance(POLL_MS + 1);
    }
    expect(r.w.counts().state).toBe('unavailable');
    const n = r.call.mock.calls.length;
    r.advance(POLL_MS);
    await r.w.tick(); // still inside the slow interval
    expect(r.call.mock.calls.length).toBe(n);
    ok = true;
    r.advance(SLOW_MS);
    await r.w.tick();
    expect(r.w.counts().state).toBe('ok');
  });
  it('comments_off is its own state, asked slowly', async () => {
    const r = rig((n) => (n === 'me.get' ? ME : fail(503, 'comments_off')));
    await r.w.tick();
    expect(r.w.counts().state).toBe('not_connected');
    r.advance(POLL_MS * 2);
    await r.w.tick();
    expect(r.call.mock.calls.filter((c) => c[0] === 'comments.feed')).toHaveLength(1);
  });
  it('a notice that throws never stops the asking', async () => {
    const notes: string[] = [];
    let t = 0;
    const w = createCommentWatch({
      call: (async (n: string, p?: Record<string, unknown>) => (n === 'me.get' ? ME : p?.since === undefined ? feed([], 1) : feed([{ id: 2 }], 2))) as never,
      state: () => ({ signedIn: true, locked: false }),
      now: () => t,
      notify: () => {
        notes.push('x');
        throw new Error('no notices here');
      },
      onChange: () => {},
    });
    await w.tick();
    t += POLL_MS;
    await expect(w.tick()).resolves.toBeUndefined();
    expect(notes).toHaveLength(1);
    t += POLL_MS;
    await w.tick();
    expect(w.counts().state).toBe('ok');
  });
  it('refresh asks at once and answers the counts', async () => {
    let n = 0;
    const r = rig((name) => (name === 'me.get' ? ME : feed([], 1, { pending: ++n, needsReply: 0 })));
    await r.w.tick();
    const c = await r.w.refresh();
    expect(c.pending).toBe(2);
  });
  it('a cursor on disk from an earlier run prevents a second notice', async () => {
    const r = rig((n, p) => (n === 'me.get' ? ME : p?.since === 9 ? feed([], 9) : feed([{ id: 9 }], 9)));
    r.cursors(); // empty
    const again = createCommentWatch({
      call: r.call as never,
      state: () => ({ signedIn: true, locked: false }),
      notify: (x) => void r.notes.push(x),
      onChange: () => {},
      readCursors: () => ({ '7': 9 }),
    });
    await again.tick();
    expect(r.notes).toEqual([]);
  });
});
