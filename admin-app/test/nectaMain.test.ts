// NECTA Results in main: the closed routes and their checks, the waiting times, the preview address and the notices.
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROUTES, buildPath, type RouteName } from '../src/main/routes';
import { timeoutFor, TIMEOUT_MS } from '../src/main/api';
import { previewAddress, createOpenPreview } from '../src/main/nectaPreview';
import { NECTA_POLL_MS, createNectaWatch, eventsOf, nectaPollEvery, noticeOf, readSeen, writeSeen, type NectaSeen } from '../src/main/nectaWatch';
import type { CallResult } from '../src/shared/ipc';

const ok = (name: RouteName, params: unknown, body?: unknown) => {
  const d = ROUTES[name] as { params: { safeParse(v: unknown): { success: boolean } }; body?: { safeParse(v: unknown): { success: boolean } } };
  return d.params.safeParse(params).success && (body === undefined ? !d.body : !!d.body?.safeParse(body).success);
};

describe('the routes', () => {
  it('are exactly the ones agreed', () => {
    const mine = Object.entries(ROUTES).filter(([n]) => n.startsWith('necta.')).map(([n, d]) => `${n} ${d.method} ${d.path}`);
    expect(mine).toEqual([
      'necta.get GET /v1/necta',
      'necta.check POST /v1/necta/check',
      'necta.auto POST /v1/necta/auto',
      'necta.ignore POST /v1/necta/ignore',
      'necta.restore POST /v1/necta/restore',
      'necta.addLabel POST /v1/necta/labels',
      'necta.start POST /v1/necta/runs',
      'necta.pause POST /v1/necta/runs/:id/pause',
      'necta.resume POST /v1/necta/runs/:id/resume',
      'necta.cancel POST /v1/necta/runs/:id/cancel',
      'necta.accept POST /v1/necta/runs/:id/accept',
      'necta.cover POST /v1/necta/runs/:id/cover',
      'necta.preview POST /v1/necta/runs/:id/preview',
      'necta.report GET /v1/necta/runs/:id/report',
      'necta.picture GET /v1/necta/runs/:id/picture/:which',
      'necta.publish POST /v1/necta/runs/:id/publish',
      'necta.takeOff POST /v1/necta/runs/:id/take-off',
    ]);
    for (const [n, d] of Object.entries(ROUTES)) if (n.startsWith('necta.')) expect((d as { auth: boolean; internal?: boolean }).auth && !(d as { internal?: boolean }).internal, n).toBe(true);
    expect(buildPath(ROUTES['necta.picture'].path, { id: '7', which: 'cover' })).toBe('/v1/necta/runs/7/picture/cover');
  });
  it('take only what was agreed', () => {
    for (const n of ['necta.ignore', 'necta.restore', 'necta.start'] as const) {
      expect(ok(n, {}, { exam: 'csee-2026' }), n).toBe(true);
      for (const bad of ['CSEE-2026', 'csee', 'c-2026', 'csee-26', 'csee-2026/..', '', 'averylongexam-2026', 5, null]) expect(ok(n, {}, { exam: bad }), `${n} ${bad}`).toBe(false);
      expect(ok(n, {}, { exam: 'csee-2026', address: 'https://x' })).toBe(false);
    }
    for (const n of ['necta.pause', 'necta.resume', 'necta.cancel', 'necta.cover', 'necta.preview', 'necta.report', 'necta.takeOff'] as const) {
      expect(ok(n, { id: 12 }), n).toBe(true);
      for (const bad of [0, -1, 1.5, '0', 'x', '../1', null, true]) expect(ok(n, { id: bad }), `${n} ${bad}`).toBe(false);
      expect(ok(n, {}), n).toBe(false);
    }
    const label = { exam: 'gatce-2026', name: 'Grade A Teachers Certificate Examination', about: 'Grade A Teachers Certificate Examination (GATCE) results of teachers’ colleges.' };
    expect(ok('necta.addLabel', {}, label)).toBe(true);
    for (const bad of [{ exam: 'GATCE' }, { name: 'Gatce' }, { name: '1 Grade Examination' }, { name: ` ${label.name}` }, { name: 'Grade  A Examination' }, { name: 'Grade <A> Examination' }, { name: 5 }, { about: 'Too short.' }, { about: 'x'.repeat(181) }, { about: `${label.about}\n` }, { title: 'x' }])
      expect(ok('necta.addLabel', {}, { ...label, ...bad }), JSON.stringify(bad)).toBe(false);
    expect(ok('necta.addLabel', {}, { exam: label.exam, name: label.name })).toBe(false);
    for (const which of ['share', 'label']) expect(ok('necta.picture', { id: 1, which })).toBe(true);
    expect(ok('necta.picture', { id: 1, which: 'raw' })).toBe(false);
    expect(ok('necta.accept', { id: 1 }, { total: 7900 })).toBe(true);
    for (const total of [0, -4, 1.5, '7900', null]) expect(ok('necta.accept', { id: 1 }, { total })).toBe(false);
    expect(ok('necta.publish', { id: 1 }, { hash: 'a'.repeat(64) })).toBe(true);
    for (const hash of ['', 'a'.repeat(63), 'A'.repeat(64), 5]) expect(ok('necta.publish', { id: 1 }, { hash })).toBe(false);
    expect(ok('necta.auto', {}, { on: false })).toBe(true);
    expect(ok('necta.auto', {}, { on: 'no' })).toBe(false);
  });
  it('wait as long as the work can take', () => {
    expect(timeoutFor('necta.check', undefined)).toBe(25_000);
    expect(timeoutFor('necta.preview', undefined)).toBe(60_000);
    expect(timeoutFor('necta.publish', undefined)).toBe(60_000);
    expect(timeoutFor('necta.get', undefined)).toBe(TIMEOUT_MS);
  });
});

const KEY = 'Ab_-'.repeat(10) + 'xyz';
describe('the preview address', () => {
  it('opens only a private preview of mayobebros.com', () => {
    expect(KEY).toHaveLength(43);
    const good = `https://mayobebros.com/necta-run/p/${KEY}/post/educational/necta-csee-results-2026/`;
    expect(previewAddress(good, true)).toBe(good);
    for (const bad of [
      good.replace('https', 'http'), good.replace('mayobebros.com', 'www.mayobebros.com'), good.replace('mayobebros.com', 'mayobebros.com.evil.example'),
      good.replace('mayobebros.com', 'mayobebros.com:8443'), good.replace('https://', 'https://a:b@'), good.replace(KEY, KEY.slice(1)), good.replace(KEY, `${KEY}x`),
      `https://mayobebros.com/necta-run/p/${KEY}`, `https://mayobebros.com/necta-run/p/${KEY}/../../../account/`, `${good}#x`, `${good}?next=https://evil.example`,
      `${good}%2e%2e/`, `${good}\n`, 'javascript:alert(1)', 'file:///etc/passwd', '', `https://mayobebros.com/necta-run/9/ask`,
    ]) expect(previewAddress(bad, true), bad).toBeNull();
  });
  it('a computer of this one only in a build that is not packaged', () => {
    const local = `http://127.0.0.1:4321/necta-run/p/${KEY}/`;
    expect(previewAddress(local, false)).toBe(local);
    expect(previewAddress(local, true)).toBeNull();
    for (const bad of [local.replace('127.0.0.1', 'localhost'), local.replace('127.0.0.1', '10.0.0.1'), local.replace(':4321', ''), local.replace('http:', 'https:')]) expect(previewAddress(bad, false), bad).toBeNull();
  });
  it('opens once a press, and says when nothing opened', async () => {
    let t = 0;
    const openExternal = vi.fn(async () => {});
    const open = createOpenPreview({ openExternal, packaged: true, now: () => t });
    const url = `https://mayobebros.com/necta-run/p/${KEY}/`;
    expect(await open(url)).toBe(true);
    expect(await open(url)).toBe(false);
    t = 1500;
    expect(await open('https://mayobebros.com/')).toBe(false);
    openExternal.mockRejectedValueOnce(new Error('no browser') as never);
    expect(await open(url)).toBe(false);
    expect(openExternal).toHaveBeenCalledTimes(2);
  });
});

// ---------- the notices ----------
const OWNER = { ok: true, data: { id: 7, role: 'owner' } } as CallResult;
const found = (exam: string, supported = true) => ({ exam, name: exam.toUpperCase(), supported });
const run = (state: string, at = 100, id = 3) => ({ id, exam: 'csee-2026', name: 'CSEE 2026', state, steps: [{ state: 'downloading', at: 1 }, { state, at }] });
const past = (id: number, state: string, exam = 'ftna-2026') => ({ id, exam, state });
const st = (o: Record<string, unknown> = {}): CallResult => ({ ok: true, data: { now: 5, found: [], ignored: [], run: null, history: [], ...o } });
const fail = (status: number, error = 'x'): CallResult => ({ ok: false, status, error });

function rig(script: (name: string) => CallResult | Promise<CallResult>, o: { on?: boolean; seen?: NectaSeen } = {}) {
  let t = 1_000_000;
  const session = { signedIn: true, locked: false };
  const site = { key: '', on: o.on ?? true, turn: 1 };
  const notes: string[] = [];
  let seen: NectaSeen = o.seen ?? {};
  const call = vi.fn(async (name: string) => script(name));
  const w = createNectaWatch({
    call: call as never, state: () => session, site: () => site, now: () => t, notify: (x) => void notes.push(x),
    readSeen: () => JSON.parse(JSON.stringify(seen)) as NectaSeen, writeSeen: (m) => void (seen = JSON.parse(JSON.stringify(m)) as NectaSeen),
  });
  return { w, call, notes, session, site, later: (ms = NECTA_POLL_MS + 1) => (t += ms), seen: () => seen };
}

describe('the words of a notice', () => {
  it('name the exam and nothing else', () => {
    const all = [...eventsOf(st({ found: [found('csee-2026'), found('gatce-2026', false)], run: { ...run('needs attention'), note: 'SECRET' }, history: [past(1, 'live'), past(2, 'cancelled')] }).ok ? { found: [found('csee-2026'), found('gatce-2026', false)], run: { ...run('needs attention'), note: 'SECRET' }, history: [past(1, 'live'), past(2, 'cancelled')] } : null)!];
    expect(all.map(noticeOf)).toEqual(['NECTA has published CSEE 2026 results', 'CSEE 2026 needs your attention', 'FTNA 2026 is live']);
    expect(noticeOf({ key: 'k', kind: 'ready', exam: 'psle-2026' })).toBe('The preview of PSLE 2026 is ready');
    // an exam that needs its label first is news too: the owner can create it. One nobody can read is not
    expect(eventsOf({ found: [{ ...found('gatce-2026', false), label: { title: 'NECTA GATCE Results', name: '', about: '' } }, { ...found('regna-2026', false), label: null }], run: null, history: [] })!.map(noticeOf)).toEqual(['NECTA has published GATCE 2026 results']);
    for (const bad of ['../x', 'CSEE', '<b>-2026']) expect(eventsOf({ found: [found(bad)], run: null, history: [] })).toEqual([]);
    expect(eventsOf('nonsense')).toBeNull();
    expect(eventsOf({ found: 3 })).toBeNull();
  });
});

describe('the file of what was told', () => {
  it('round trips and survives damage', () => {
    const d = mkdtempSync(join(tmpdir(), 'nw-'));
    const f = join(d, 's.json');
    expect(readSeen(f)).toEqual({});
    expect(writeSeen(f, { '7': ['found:csee-2026', 'live:3'] })).toBe(true);
    expect(readSeen(f)).toEqual({ '7': ['found:csee-2026', 'live:3'] });
    expect(readdirSync(d)).toEqual(['s.json']);
    writeFileSync(f, '{"7":["found:csee-2026",5,"x y"],"../":["live:1"],"8":4}');
    expect(readSeen(f)).toEqual({ '7': ['found:csee-2026'] });
    writeFileSync(f, 'nonsense');
    expect(readSeen(f)).toEqual({});
  });
});

describe('the watcher', () => {
  it('asks every 5 minutes; only an unpackaged build takes another time', () => {
    expect(NECTA_POLL_MS).toBe(300_000);
    expect(nectaPollEvery(undefined, false)).toBe(NECTA_POLL_MS);
    expect(nectaPollEvery('500', true)).toBe(NECTA_POLL_MS);
    expect(nectaPollEvery('500', false)).toBe(500);
    for (const bad of ['5', 'x', '1.5', '9999999']) expect(nectaPollEvery(bad, false)).toBe(NECTA_POLL_MS);
  });
  it('tells each event once, also after a restart; what went live before this computer knew it is not news', async () => {
    const answers = [st({ found: [found('csee-2026')], history: [past(1, 'live')] }), st({ found: [found('csee-2026')], history: [past(1, 'live')] }), st({ run: run('ready to preview', 50) }), st({ run: run('ready to preview', 50) }), st({ history: [past(3, 'live', 'csee-2026'), past(1, 'live')] })];
    const r = rig((n) => (n === 'me.get' ? OWNER : answers.shift()!));
    await r.w.tick();
    expect(r.notes).toEqual(['NECTA has published CSEE 2026 results']);
    await r.w.tick(); // not yet time
    expect(r.call).toHaveBeenCalledTimes(2);
    r.later();
    await r.w.tick();
    expect(r.notes).toHaveLength(1);
    r.later();
    await r.w.tick();
    expect(r.notes[1]).toBe('The preview of CSEE 2026 is ready');
    const again = rig((n) => (n === 'me.get' ? OWNER : answers.shift()!), { seen: r.seen() });
    await again.w.tick();
    expect(again.notes).toEqual([]);
    again.later();
    await again.w.tick();
    expect(again.notes).toEqual(['CSEE 2026 is live']);
  });
  it('a second stop of the same run is a new event', async () => {
    const answers = [st({ run: run('needs attention', 10) }), st({ run: run('downloading', 20) }), st({ run: run('needs attention', 30) })];
    const r = rig((n) => (n === 'me.get' ? OWNER : answers.shift()!));
    for (let i = 0; i < 3; i++) { await r.w.tick(); r.later(); }
    expect(r.notes).toEqual(['CSEE 2026 needs your attention', 'CSEE 2026 needs your attention']);
  });
  it('is silent while locked, signed out, on another website and for anyone but the owner', async () => {
    const r = rig((n) => (n === 'me.get' ? OWNER : st({ found: [found('csee-2026')] })));
    r.session.locked = true;
    await r.w.tick();
    r.session.locked = false;
    r.session.signedIn = false;
    await r.w.tick();
    r.session.signedIn = true;
    r.site.on = false;
    await r.w.tick();
    expect(r.call).not.toHaveBeenCalled();
    const admin = rig((n) => (n === 'me.get' ? ({ ok: true, data: { id: 8, role: 'admin' } } as CallResult) : st({ found: [found('csee-2026')] })));
    await admin.w.tick();
    admin.later();
    await admin.w.tick();
    expect(admin.call.mock.calls.map(([n]) => n)).toEqual(['me.get']);
    const refused = rig((n) => (n === 'me.get' ? OWNER : fail(403)));
    await refused.w.tick();
    refused.later();
    await refused.w.tick();
    expect(refused.call).toHaveBeenCalledTimes(2);
  });
  it('an answer that arrives after a lock, a sign-out or a change of website tells nothing', async () => {
    for (const change of ['locked', 'signedOut', 'site'] as const) {
      let give: (r: CallResult) => void = () => {};
      const r = rig((n) => (n === 'me.get' ? OWNER : new Promise<CallResult>((res) => (give = res))));
      const asking = r.w.tick();
      await vi.waitFor(() => expect(r.call).toHaveBeenCalledTimes(2));
      if (change === 'locked') r.session.locked = true;
      else if (change === 'signedOut') r.session.signedIn = false;
      else r.site.on = false;
      give(st({ found: [found('csee-2026')] }));
      await asking;
      expect(r.notes, change).toEqual([]);
      expect(r.seen(), change).toEqual({});
    }
  });
  it('what the person already sees on the screen is not told again; behind another window it is', async () => {
    const answers = [st(), st({ found: [found('csee-2026')], run: run('ready to preview', 9) })];
    const r = rig((n) => (n === 'me.get' ? OWNER : (answers.shift() ?? st({ found: [found('csee-2026')] }))));
    r.w.saw({ found: [found('csee-2026')], run: null, history: [] }, true); // nobody known yet: nothing is kept
    await r.w.tick();
    r.w.saw({ found: [found('csee-2026')], run: null, history: [] }, true);
    expect(r.notes).toEqual([]);
    r.later();
    await r.w.tick();
    expect(r.notes).toEqual(['The preview of CSEE 2026 is ready']);
    r.w.saw({ found: [], run: null, history: [past(3, 'live', 'csee-2026')] }, false);
    expect(r.notes[1]).toBe('CSEE 2026 is live');
  });
  it('a failed ask or a broken answer is no event, and a notice that cannot be shown stops nothing', async () => {
    const answers = [fail(0, 'network'), { ok: true, data: 5 } as CallResult, st({ found: [found('csee-2026')] }), st({ found: [found('psle-2026')] })];
    const r = rig((n) => (n === 'me.get' ? OWNER : answers.shift()!));
    for (let i = 0; i < 4; i++) { await r.w.tick(); r.later(); }
    expect(r.notes).toEqual(['NECTA has published CSEE 2026 results', 'NECTA has published PSLE 2026 results']);
  });
  it('keeps no school, number or note on this computer', () => {
    const src = readFileSync(new URL('../src/main/nectaWatch.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/\.note\b|\.schools\b|\.result\b/);
  });
});
