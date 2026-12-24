import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSubscriberWatch, readFeed, readMarks, writeMarks, noticeText, type SubMarks } from '../src/main/subscriberWatch';
import { POLL_MS, SLOW_MS } from '../src/main/commentWatch';
import type { CallResult, SubscriberCounts } from '../src/shared/ipc';

const OWNER = { ok: true, data: { id: 7, role: 'owner' } } as CallResult;
const feed = (latest: number, fresh: number, total: number): CallResult => ({ ok: true, data: { latest, fresh, total, counts: { active: total, pending: 0, unsubscribed: 0 } } });
const fail = (status: number, error = 'x'): CallResult => ({ ok: false, status, error });

type Site = { key: string; on: boolean; turn: number; name: string };

function rig(script: (name: string, params?: Record<string, unknown>, turn?: number) => CallResult | Promise<CallResult>, opts: { site?: () => Site; marks?: SubMarks } = {}) {
  let t = 1_000_000;
  const st = { signedIn: true, locked: false };
  const notes: Array<{ arrived: number; total: number; site: string }> = [];
  const changes: SubscriberCounts[] = [];
  let marks: SubMarks = opts.marks ?? {};
  const call = vi.fn(async (name: string, params?: Record<string, unknown>, turn?: number) => script(name, params, turn));
  const w = createSubscriberWatch({
    call: call as never,
    state: () => st,
    site: opts.site ?? (() => ({ key: '', on: true, turn: 1, name: 'Mayobe Bros' })),
    now: () => t,
    notify: (arrived, total, site) => void notes.push({ arrived, total, site }),
    onChange: (c) => void changes.push(c),
    readMarks: () => JSON.parse(JSON.stringify(marks)) as SubMarks,
    writeMarks: (m) => void (marks = JSON.parse(JSON.stringify(m)) as SubMarks),
    pollMs: POLL_MS,
  });
  return { w, call, notes, changes, st, advance: (ms: number) => (t += ms), marks: () => marks };
}

describe('the words of the notice', () => {
  it('one or several, with the website and the total; never an address', () => {
    expect(noticeText(1, 128, 'Mayobe Bros')).toEqual({ title: 'New subscriber', body: 'Mayobe Bros: 128 in total' });
    expect(noticeText(3, 1200, 'Wildlife Universe')).toEqual({ title: '3 new subscribers', body: 'Wildlife Universe: 1,200 in total' });
    expect(noticeText(1, 5, '')).toEqual({ title: 'New subscriber', body: '5 in total' });
  });
  it('the module never reads an address', () => {
    const src = readFileSync(new URL('../src/main/subscriberWatch.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/\.email\b|\brows\b/);
  });
});

describe('the marks file', () => {
  it('round trips atomically and survives damage', () => {
    const d = mkdtempSync(join(tmpdir(), 'sw-'));
    const f = join(d, 's.json');
    expect(readMarks(f)).toEqual({});
    expect(writeMarks(f, { '7': { at: 12, unseen: 2 }, '7@wildlife': { at: 5, unseen: 0 } })).toBe(true);
    expect(readMarks(f)).toEqual({ '7': { at: 12, unseen: 2 }, '7@wildlife': { at: 5, unseen: 0 } });
    expect(readdirSync(d)).toEqual(['s.json']);
    writeFileSync(f, '{"7": {"at": -1, "unseen": 1}, "x y": {"at": 1, "unseen": 1}, "8": 3}');
    expect(readMarks(f)).toEqual({});
    writeFileSync(f, 'not json');
    expect(readMarks(f)).toEqual({});
  });
});

describe('readFeed', () => {
  it('reads defensively', () => {
    expect(readFeed({ latest: 10, fresh: 2, total: 9 })).toEqual({ latest: 10, fresh: 2, total: 9 });
    expect(readFeed({ latest: 10, fresh: -1, total: 9 })).toBeNull();
    expect(readFeed({ latest: '10', fresh: 0, total: 9 })).toBeNull();
    expect(readFeed(null)).toBeNull();
  });
});

describe('the watcher', () => {
  it('the first ask is a baseline: the total, nothing new, no notice; later arrivals notify with the total', async () => {
    const answers = [feed(1000, 0, 40), feed(2000, 2, 42)];
    const r = rig((name) => (name === 'me.get' ? OWNER : answers.shift()!));
    await r.w.tick();
    expect(r.w.counts()).toEqual({ state: 'ok', fresh: 0, total: 40, arrived: 0, seq: 0 });
    expect(r.notes).toEqual([]);
    expect(r.call.mock.calls[1]).toEqual(['subscribers.feed', {}, 1]);
    r.advance(POLL_MS + 1);
    await r.w.tick();
    expect(r.call.mock.calls[2]).toEqual(['subscribers.feed', { since: 1000 }, 1]);
    expect(r.w.counts()).toEqual({ state: 'ok', fresh: 2, total: 42, arrived: 2, seq: 1 });
    expect(r.notes).toEqual([{ arrived: 2, total: 42, site: 'Mayobe Bros' }]);
    expect(r.marks()).toEqual({ '7': { at: 2000, unseen: 2 } });
  });

  it('what is new adds up until the screen is opened; seen() empties it and keeps the total', async () => {
    const answers = [feed(1000, 0, 40), feed(2000, 1, 41), feed(3000, 2, 43)];
    const r = rig((name) => (name === 'me.get' ? OWNER : answers.shift()!));
    await r.w.tick();
    r.advance(POLL_MS + 1);
    await r.w.tick();
    r.advance(POLL_MS + 1);
    await r.w.tick();
    expect(r.w.counts()).toMatchObject({ fresh: 3, total: 43, arrived: 2, seq: 2 });
    expect(r.w.seen()).toMatchObject({ fresh: 0, total: 43, seq: 2 });
    expect(r.marks()).toEqual({ '7': { at: 3000, unseen: 0 } });
  });

  it('does not ask before the interval', async () => {
    const r = rig((name) => (name === 'me.get' ? OWNER : feed(1000, 0, 1)));
    await r.w.tick();
    await r.w.tick();
    r.advance(POLL_MS - 5);
    await r.w.tick();
    expect(r.call).toHaveBeenCalledTimes(2);
  });

  it('only the owner asks: an admin or a publisher asks nothing more than who they are', async () => {
    for (const role of ['admin', 'publisher']) {
      const r = rig((name) => (name === 'me.get' ? ({ ok: true, data: { id: 9, role } } as CallResult) : feed(1, 5, 5)));
      await r.w.tick();
      r.advance(POLL_MS + 1);
      await r.w.tick();
      expect(r.call).toHaveBeenCalledTimes(1);
      expect(r.w.counts().state).toBe('none');
      expect(r.notes).toEqual([]);
    }
  });

  it('nothing is asked while signed out or locked; a sign-out forgets', async () => {
    const r = rig((name) => (name === 'me.get' ? OWNER : feed(1000, 0, 40)));
    r.st.locked = true;
    await r.w.tick();
    expect(r.call).not.toHaveBeenCalled();
    r.st.locked = false;
    await r.w.tick();
    expect(r.w.counts().state).toBe('ok');
    r.st.signedIn = false;
    await r.w.tick();
    expect(r.w.counts()).toEqual({ state: 'none', fresh: 0, total: 0, arrived: 0, seq: 0 });
  });

  it('401 and 423 are not retried in a loop; 403 ends asking; three failures slow it down', async () => {
    let answer: CallResult = fail(401);
    const r = rig((name) => (name === 'me.get' ? OWNER : answer));
    await r.w.tick();
    await r.w.tick();
    expect(r.call).toHaveBeenCalledTimes(2);
    answer = fail(403);
    r.advance(POLL_MS + 1);
    await r.w.tick();
    r.advance(SLOW_MS + 1);
    await r.w.tick();
    expect(r.call).toHaveBeenCalledTimes(3);
    const s = rig((name) => (name === 'me.get' ? OWNER : fail(500)));
    for (let i = 0; i < 3; i++) {
      await s.w.tick();
      s.advance(POLL_MS + 1);
    }
    expect(s.w.counts().state).toBe('unavailable');
    const n = s.call.mock.calls.length;
    await s.w.tick();
    expect(s.call).toHaveBeenCalledTimes(n);
  });

  it('a website whose subscribers are not connected says so and is asked slowly', async () => {
    const r = rig((name) => (name === 'me.get' ? OWNER : fail(503, 'subscribers_off')));
    await r.w.tick();
    expect(r.w.counts().state).toBe('not_connected');
    r.advance(POLL_MS + 1);
    await r.w.tick();
    expect(r.call).toHaveBeenCalledTimes(2);
  });

  it('a notice that throws never stops the asking, and the mark still moves', async () => {
    const answers = [feed(1000, 0, 1), feed(2000, 1, 2)];
    const st = { signedIn: true, locked: false };
    let marks: SubMarks = {};
    const w = createSubscriberWatch({
      call: (async (name: string) => (name === 'me.get' ? OWNER : answers.shift()!)) as never,
      state: () => st,
      site: () => ({ key: '', on: true, turn: 1, name: 'x' }),
      now: (() => { let t = 0; return () => (t += POLL_MS + 1); })(),
      notify: () => { throw new Error('no notices here'); },
      onChange: () => {},
      readMarks: () => marks,
      writeMarks: (m) => void (marks = m),
    });
    await w.tick();
    await w.tick();
    expect(w.counts()).toMatchObject({ fresh: 1, total: 2 });
    expect(marks['7']).toEqual({ at: 2000, unseen: 1 });
  });

  it('marks from an earlier run: what arrived while the app was closed is announced once, and what was unseen stays', async () => {
    const r = rig((name) => (name === 'me.get' ? OWNER : feed(9000, 4, 50)), { marks: { '7': { at: 5000, unseen: 1 } } });
    await r.w.tick();
    expect(r.call.mock.calls[1]).toEqual(['subscribers.feed', { since: 5000 }, 1]);
    expect(r.w.counts()).toEqual({ state: 'ok', fresh: 5, total: 50, arrived: 4, seq: 1 });
    expect(r.notes).toEqual([{ arrived: 4, total: 50, site: 'Mayobe Bros' }]);
  });
});

describe('the watcher and two websites', () => {
  it('each website has its own mark, its own count and its own notice; a change empties the counts at once', async () => {
    let site: Site = { key: '', on: true, turn: 1, name: 'Mayobe Bros' };
    const asked: Array<[string, unknown, number | undefined]> = [];
    const r = rig((name, params, turn) => {
      asked.push([name, params, turn]);
      if (name === 'me.get') return OWNER;
      return site.key === '' ? feed(1000, 0, 40) : feed(7000, 0, 3);
    }, { site: () => site });
    await r.w.tick();
    expect(r.w.counts().total).toBe(40);
    site = { key: 'wildlife', on: true, turn: 2, name: 'Wildlife Universe' };
    const p = r.w.tick();
    expect(r.w.counts()).toEqual({ state: 'none', fresh: 0, total: 0, arrived: 0, seq: 0 });
    await p;
    expect(r.w.counts().total).toBe(3);
    expect(asked.at(-1)).toEqual(['subscribers.feed', {}, 2]);
    expect(r.marks()).toEqual({ '7': { at: 1000, unseen: 0 }, '7@wildlife': { at: 7000, unseen: 0 } });
  });

  it('a website without subscribers is never asked', async () => {
    const r = rig(() => OWNER, { site: () => ({ key: 'wildlife', on: false, turn: 3, name: 'W' }) });
    await r.w.tick();
    expect(r.call).not.toHaveBeenCalled();
    expect(r.w.counts().state).toBe('none');
  });

  it('an answer on its way when the website changes is thrown away: no count, no notice, no mark', async () => {
    let site: Site = { key: '', on: true, turn: 1, name: 'Mayobe Bros' };
    let release: (v: CallResult) => void = () => {};
    let first = true;
    const r = rig((name) => {
      if (name === 'me.get') return OWNER;
      if (first) {
        first = false;
        return new Promise<CallResult>((res) => (release = res));
      }
      return feed(7000, 0, 3);
    }, { site: () => site, marks: { '7': { at: 10, unseen: 0 } } });
    const p = r.w.tick(); // asks the first website; the answer is held back
    await new Promise((res) => setTimeout(res, 0));
    expect(first).toBe(false);
    site = { key: 'wildlife', on: true, turn: 2, name: 'Wildlife Universe' };
    const q = r.w.tick();
    release(feed(9000, 6, 46)); // the first website's answer arrives after the change
    await p;
    await q;
    expect(r.notes).toEqual([]);
    expect(r.w.counts()).toMatchObject({ state: 'ok', total: 3, fresh: 0 });
    expect(r.marks()['7']).toEqual({ at: 10, unseen: 0 });
  });

  it('seen() marks only the website being worked on', async () => {
    let site: Site = { key: '', on: true, turn: 1, name: 'Mayobe Bros' };
    const r = rig((name) => (name === 'me.get' ? OWNER : site.key === '' ? feed(2000, 2, 42) : feed(8000, 1, 4)), {
      site: () => site,
      marks: { '7': { at: 1000, unseen: 0 }, '7@wildlife': { at: 7000, unseen: 0 } },
    });
    await r.w.tick();
    site = { key: 'wildlife', on: true, turn: 2, name: 'Wildlife Universe' };
    await r.w.tick();
    r.w.seen();
    expect(r.marks()).toEqual({ '7': { at: 2000, unseen: 2 }, '7@wildlife': { at: 8000, unseen: 0 } });
  });
});
