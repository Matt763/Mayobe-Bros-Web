// Cloudflare's saved breakdowns on the Pages, Traffic sources and Audience screens (lib/statsCloudflare.ts, the group component),
// from GET /v1/stats/cloudflare/dims (cms-worker/src/stats/routes.js cloudflareDimsRoute). Rulings under test: a separate sampled
// source, never added to the counter's; not connected, connected with nothing saved, failing (older days kept) and could-not-load
// are four different states; a day with no saved breakdown is named in words; the bars are page loads (they add up over rows) and
// the visits are a column of the table; the "(other)" row is in the table and one sentence, not a bar; an unknown key is shown
// as it came; server text loses control characters.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { render } from 'svelte/server';
import { cfDimView, cfName, cfGapNote, cfGroupTip, createCfDimController, CF_SOURCE, CF_DAYS_FOOTER } from '../src/renderer/lib/statsCloudflare';
import { loadedOf } from '../src/renderer/lib/stats';

const ok = (data: Record<string, unknown>) => loadedOf({ ok: true, data });
const NOTES = [
  { id: 'sampled', text: 'Cloudflare counts a sample of page loads and scales it up.' },
  { id: 'utc', text: 'Days are UTC days.' },
];
const answer = (over: Record<string, unknown> = {}) => ({
  source: 'cloudflare', connected: true, sampled: true, tz: 'UTC', dim: 'page', state: 'ok', lastError: null, asked: 'week',
  range: { from: '2026-12-10', to: '2026-12-15' }, days: { from: '2026-12-10', to: '2026-12-15', saved: 6 }, gaps: [], states: [],
  rows: [
    { key: '/post/educational/a/', title: 'Post A', visits: 41, views: 55 },
    { key: '/', title: null, visits: 30, views: 40 },
    { key: '(other)', title: null, visits: null, views: 12 },
  ],
  total: { visits: 120, views: 190 }, truncated: false, clamped: null, notes: NOTES,
  ...over,
});

describe('names', () => {
  it('a page: the title, else the path; a referrer: empty is direct; a country code becomes its name; others as they came', () => {
    expect(cfName('page', '/a/', 'Post A')).toBe('Post A');
    expect(cfName('page', '/a/', null)).toBe('/a/');
    expect(cfName('page', '', null)).toBe('(not known)');
    expect(cfName('page', '/', null)).toBe('Home page');
    expect(cfName('referrer', '', null)).toBe('Direct');
    expect(cfName('referrer', 'www.google.com')).toBe('www.google.com');
    expect(cfName('referrer', 'mayobebros.com')).toBe('This site (mayobebros.com)');
    expect(cfName('referrer', 'mbagamc.blogspot.com')).toBe('Old blog (mbagamc.blogspot.com)');
    expect(cfName('country', 'TZ')).toBe('Tanzania');
    expect(cfName('country', 'Tanzania')).toBe('Tanzania');
    expect(cfName('country', '')).toBe('(not known)');
    expect(cfName('country', 'XX')).toBe('(not known)');
    expect(cfName('country', 'T1')).toBe('Tor network');
    expect(cfName('country', 'VN')).toBe('Vietnam');
    expect(cfName('device', 'mobile')).toBe('Mobile');
    expect(cfName('browser', 'Chrome')).toBe('Chrome');
    expect(cfName('browser', 'ChromeMobile')).toBe('Chrome (mobile)');
    expect(cfName('browser', 'MobileSafari')).toBe('Safari (mobile)');
    expect(cfName('browser', 'SamsungBrowser')).toBe('Samsung Internet');
    expect(cfName('browser', 'OperaMini')).toBe('Opera Mini');
    expect(cfName('browser', 'FooMobile')).toBe('Foo (mobile)');
    expect(cfName('browser', 'HeadlessChrome')).toBe('Headless Chrome');
    expect(cfName('browser', '(other)')).toBe('(everything else)');
  });
  it('control and bidi characters from the server are removed', () => {
    expect(cfName('browser', 'Chr‮ome\u0007')).toBe('Chrome');
  });
});

describe('cfDimView', () => {
  it('rows: bars are page loads, visits are a table column, (other) is in the table and one sentence only', () => {
    const v = cfDimView(ok(answer()), 'page');
    expect(v?.kind).toBe('rows');
    if (v?.kind !== 'rows') return;
    expect(v.bars.map((b) => [b.label, b.value])).toEqual([['Post A', 55], ['Home page', 40]]);
    expect(v.table.columns.map((c) => c.label)).toEqual(['Page', 'Page views (sampled)', 'Visits (sampled)']);
    expect(v.table.rows).toEqual([
      { name: 'Post A', views: 55, visits: 41 },
      { name: 'Home page', views: 40, visits: 30 },
      { name: '(everything else)', views: 12, visits: null }, // no visits for the rest: a gap in the table, not 0
    ]);
    expect(v.otherNote).toBe('Plus 12 page views from smaller items, not listed one by one.');
    expect(v.failure).toBeNull();
    expect(v.none).toBe(false);
    expect(v.daysLine).toBe('10 Dec to 15 Dec (UTC), 6 of 6 days saved');
    expect(v.notes).toEqual(NOTES.map((n) => n.text));
  });
  it('the (other) row is last in the table and in no bar, even when the server sends it first or it is the biggest', () => {
    const v = cfDimView(ok(answer({ rows: [
      { key: '(other)', title: null, visits: null, views: 900 },
      { key: '/post/educational/a/', title: 'Post A', visits: 41, views: 55 },
      { key: '/', title: null, visits: 30, views: 40 },
    ] })), 'page');
    if (v?.kind !== 'rows') throw new Error('rows');
    expect(v.table.rows.map((r) => r.name)).toEqual(['Post A', 'Home page', '(everything else)']);
    expect(v.bars.map((b) => b.label)).toEqual(['Post A', 'Home page']);
    expect(v.otherNote).toBe('Plus 900 page views from smaller items, not listed one by one.');
  });
  it('a long page path is kept whole in the bar title', () => {
    const v = cfDimView(ok(answer()), 'page');
    if (v?.kind !== 'rows') throw new Error('rows');
    expect(v.bars[0].title).toBe('Post A (/post/educational/a/)');
  });
  it('not connected', () => {
    expect(cfDimView(ok({ source: 'cloudflare', connected: false, tz: 'UTC', dim: 'page' }), 'page')).toEqual({ kind: 'off' });
  });
  it('connected, nothing saved yet', () => {
    expect(cfDimView(ok(answer({ state: 'empty', rows: [], total: null, days: { from: null, to: null, saved: 0 } })), 'page')).toEqual({ kind: 'empty' });
  });
  it('failing keeps the older days and says why (the server sentence, else the plain one)', () => {
    const v = cfDimView(ok(answer({ state: 'failing', lastError: 'Cloudflare refused the token.' })), 'page');
    expect(v).toMatchObject({ kind: 'rows', failure: 'Cloudflare refused the token.' });
    const w = cfDimView(ok(answer({ state: 'failing', lastError: null })), 'page');
    expect(w).toMatchObject({ kind: 'rows', failure: 'Cloudflare could not be read the last time it was asked.' });
  });
  it('could not load and refused are their own states', () => {
    expect(cfDimView(loadedOf({ ok: false, status: 500, error: 'x' }), 'page')).toMatchObject({ kind: 'fail', retry: true });
    expect(cfDimView(loadedOf({ ok: false, status: 403, error: 'x' }), 'page')).toMatchObject({ kind: 'fail', retry: false });
  });
  it('an answer in a shape nobody documented is a failure, not a blank', () => {
    expect(cfDimView(ok({ connected: true, state: 'weird', rows: [] }), 'page')).toMatchObject({ kind: 'fail', retry: true });
    expect(cfDimView(ok({ connected: true, state: 'ok' }), 'page')).toMatchObject({ kind: 'fail' });
    expect(cfDimView(ok({}), 'page')).toMatchObject({ kind: 'fail' });
  });
  it('connected with days saved but no row: none, never a zero bar', () => {
    const v = cfDimView(ok(answer({ rows: [], total: null })), 'page');
    expect(v).toMatchObject({ kind: 'rows', none: true, otherNote: null });
  });
  it('a row with no page loads is left out (nothing is invented)', () => {
    const v = cfDimView(ok(answer({ rows: [{ key: 'x', visits: 1, views: null }, { key: 'y', visits: 2, views: 3 }] })), 'country');
    if (v?.kind !== 'rows') throw new Error('rows');
    expect(v.bars.map((b) => b.label)).toEqual(['y']);
  });
  it('days with no saved breakdown are named in words', () => {
    const v = cfDimView(ok(answer({ days: { from: '2026-12-10', to: '2026-12-15', saved: 4 }, gaps: ['2026-12-11', '2026-12-14'], states: [{ day: '2026-12-11', state: 'pending' }, { day: '2026-12-14', state: 'no_events' }] })), 'page');
    if (v?.kind !== 'rows') throw new Error('rows');
    expect(v.gapNote).toBe('Left out: 1 day not saved yet, 1 day with no events recorded by Cloudflare.');
    expect(v.daysLine).toBe('10 Dec to 15 Dec (UTC), 4 of 6 days saved');
  });
  it('gap words', () => {
    expect(cfGapNote([], [])).toBeNull();
    expect(cfGapNote(['2026-12-01', '2026-12-02', '2026-12-03'], [{ day: '2026-12-01', state: 'lost' }, { day: '2026-12-02', state: 'lost' }]))
      .toBe('Left out: 2 days older than Cloudflare keeps, 1 day with no saved breakdown.');
    expect(cfGapNote(['2026-12-01'], [{ day: '2026-12-01', state: 'unavailable' }])).toBe('Left out: 1 day with no breakdown from Cloudflare.');
  });
  it('the group tip names the source, says it is separate and carries the server notes as they came', () => {
    const tip = cfGroupTip(['A note.']);
    expect(tip[0]).toContain(`Source: ${CF_SOURCE}`);
    expect(tip[0]).toContain('never added to them');
    expect(tip[1]).toBe('A note.');
    expect(CF_DAYS_FOOTER).toBe('Days: UTC, as Cloudflare counts them');
  });
});

describe('the controller', () => {
  it('asks one list for one range and drops an answer that comes late', async () => {
    const calls: unknown[] = [];
    let release: (v: unknown) => void = () => {};
    const slow = new Promise((r) => (release = r));
    let n = 0;
    const ctl = createCfDimController({
      call: async (route, args) => {
        calls.push([route, args]);
        n++;
        return (n === 1 ? slow : { ok: true, data: answer() }) as never;
      },
      user: () => 7,
    });
    const seen: string[] = [];
    const a = ctl.load('page', 'week', (s) => seen.push(`a:${s.loading ? 'loading' : s.loaded?.state}`));
    const b = ctl.load('page', 'month', (s) => seen.push(`b:${s.loading ? 'loading' : s.loaded?.state}`));
    await b;
    release({ ok: true, data: answer() });
    await a;
    expect(calls).toEqual([['stats.cloudflareDims', { dim: 'page', range: 'week' }], ['stats.cloudflareDims', { dim: 'page', range: 'month' }]]);
    expect(seen).toEqual(['a:loading', 'b:loading', 'b:ok']); // a's late answer never landed
  });
});

describe('the controller with three lists at once (the Audience screen)', () => {
  it('a newer request for one list does not drop the answer of another list', async () => {
    const ctl = createCfDimController({ call: async () => ({ ok: true, data: answer() }) as never, user: () => 7 });
    const seen: Record<string, string> = {};
    await Promise.all((['country', 'device', 'browser'] as const).map((d) => ctl.load(d, 'month', (s) => (seen[d] = s.loading ? 'loading' : (s.loaded?.state ?? '?')))));
    expect(seen).toEqual({ country: 'ok', device: 'ok', browser: 'ok' });
  });
});

describe('the group does not ask in a loop', () => {
  it('its effect reads only the range and the list, and asks inside untrack (an effect that reads what it writes asks forever)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/renderer/screens/stats/CloudflareGroup.svelte', import.meta.url), 'utf8');
    const effect = src.slice(src.indexOf('$effect('), src.indexOf('});', src.indexOf('$effect(')) + 3);
    expect(effect).toContain('untrack(');
    expect(effect.indexOf('ctl.load')).toBeGreaterThan(effect.indexOf('untrack('));
  });
});

describe('the group renders (server side)', () => {
  const ssr = render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
  let CloudflareGroup: unknown;
  beforeAll(async () => {
    // the renderer reads the preload's bridge when it loads; the server render has neither window nor document
    vi.stubGlobal('window', { cms: { call: vi.fn(), state: vi.fn(), on: vi.fn(() => () => {}) }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    CloudflareGroup = (await import('../src/renderer/screens/stats/CloudflareGroup.svelte')).default;
  });
  it('starts with its title, the "i" holding the source, and a loader (no figure before an answer)', () => {
    const out = ssr(CloudflareGroup, { props: { range: 'month', dims: ['page'] } }).body;
    expect(out).toContain('Earlier visits (Cloudflare, sampled)');
    expect(out).toContain('Source: Cloudflare Web Analytics (sampled)');
    expect(out).toContain('never added to them');
    expect(out).not.toMatch(/\bNo data\b/);
  });
});
