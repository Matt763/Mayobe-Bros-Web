import { describe, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cardText, estimatedNote, rangeLabel, sinceLabel, sourceLabel, hourSpans, eatDay, overviewChart, counterHasViews, engagedReads,
  isRealtimeUnavailable, minuteLabel, minuteRows, listRows, createCallBudget, mayAutoRefresh, newestPublished,
  CALLS_KEY, DAILY_CALLS, FAST_CALLS, SAVING_REFRESH_MS, liveEvery, REFRESH_MS, OVERVIEW_REFRESH_MS, UNFOCUSED_REFRESH_MS, IDLE_STOP_MS, LOWER_ESTIMATE, type Estimated,
  loadedOf, failedCard, readsCard, gapNote, msToNextDay, createDayClock, LOAD_FAILED, STATS_REFUSED,
  rewriteCandidates, rewriteUnchecked, REWRITE_HINT, REWRITE_RULE, type SearchRow,
} from '../src/renderer/lib/stats';

const EST: Estimated = [{ day: '2026-12-10', hours: [14, 15, 16, 17], rate: 4 }];

describe('cardText: the number of a card and its note', () => {
  it('1234 with nothing estimated is 1,234 with no note', () => {
    expect(cardText(1234, [])).toEqual({ value: '1,234', note: null });
    expect(cardText(1234, 0 as unknown as Estimated)).toEqual({ value: '1,234', note: null });
  });
  it('with an estimated range the note names the rate and the hours', () => {
    const t = cardText(1234, EST, 'views', 300);
    expect(t.value).toBe('1,234');
    expect(t.note).toContain('estimated from 1 in 4 views, 14:00 to 18:00');
    expect(t.note).toContain('about 300');
  });
  it('average daily visitors: always "at least", estimated hours named as left out', () => {
    expect(cardText(56.5, [], 'visitors')).toEqual({ value: 'at least 56.5', note: null });
    expect(cardText(1200, EST, 'visitors').note).toMatch(/^Not in this figure: views estimated from 1 in 4 views, 14:00 to 18:00/);
    expect(LOWER_ESTIMATE).toMatch(/lower estimate/i);
  });
  it('no number is "Not collected yet.", never 0 or a dash', () => {
    for (const k of ['views', 'visitors', 'reads', 'count'] as const) expect(cardText(null, [], k)).toEqual({ value: 'Not collected yet.', note: null });
  });
});

describe('estimatedNote', () => {
  it('is null when nothing is estimated', () => {
    expect(estimatedNote([])).toBeNull();
    expect(estimatedNote(null)).toBeNull();
    expect(estimatedNote(undefined)).toBeNull();
  });
  it('one day: the rate, the hours and the day', () => {
    expect(estimatedNote(EST)).toBe('estimated from 1 in 4 views, 14:00 to 18:00 on Thu 10 Dec');
  });
  it('several days with the same hours; different rates; different hours', () => {
    const two: Estimated = [{ day: '2026-12-10', hours: [14, 15], rate: 2 }, { day: '2026-12-11', hours: [14, 15], rate: 4 }];
    expect(estimatedNote(two)).toBe('estimated from 1 in 2 to 1 in 4 views, 14:00 to 16:00 on 2 days');
    const mixed: Estimated = [
      { day: '2026-12-10', hours: [9], rate: 4 },
      { day: '2026-12-11', hours: [14, 15, 23], rate: 4 },
      { day: '2026-12-12', hours: [1], rate: 4 },
      { day: '2026-12-13', hours: [2], rate: 4 },
    ];
    expect(estimatedNote(mixed)).toBe(
      'estimated from 1 in 4 views on 4 days: Thu 10 Dec 09:00 to 10:00; Fri 11 Dec 14:00 to 16:00, 23:00 to 24:00; Sat 12 Dec 01:00 to 02:00; and 1 more day',
    );
  });
  it('hour spans join neighbouring hours', () => {
    expect(hourSpans([17, 14, 15, 16])).toBe('14:00 to 18:00');
    expect(hourSpans([0, 2, 3])).toBe('00:00 to 01:00, 02:00 to 04:00');
    expect(hourSpans([])).toBe('');
  });
});

describe('range and source labels', () => {
  it('names each range; All time says since when', () => {
    expect(rangeLabel('today', null)).toBe('Today');
    expect(rangeLabel('week', null)).toBe('Last 7 days');
    expect(rangeLabel('month', null)).toBe('Last 30 days');
    expect(rangeLabel('year', null)).toBe('Last 365 days');
    expect(rangeLabel('all', '2025-11-17')).toBe('All time, since 17 November 2025');
    expect(rangeLabel('all', null)).toBe('All time');
    expect(sinceLabel('2025-11-17')).toBe('since 17 Nov 2025');
    expect(sinceLabel(null)).toBe('');
    expect(sinceLabel('nonsense')).toBe('');
  });
  it('the source ids of the server, in words', () => {
    expect(sourceLabel('counter')).toBe('our counter');
    expect(sourceLabel('engage')).toBe('reads count');
    expect(sourceLabel('search-console')).toBe('Google Search Console');
    expect(sourceLabel('cloudflare')).toBe('Cloudflare Web Analytics');
    expect(sourceLabel('adsense')).toBe('AdSense');
    expect(sourceLabel('mystery')).toBe('mystery');
  });
  it('Dar es Salaam days', () => {
    expect(eatDay(Date.parse('2026-12-12T20:59:59Z'))).toBe('2026-12-12');
    expect(eatDay(Date.parse('2026-12-12T21:00:00Z'))).toBe('2026-12-13');
  });
});

describe('overviewChart: one day per day of the range, a gap is null, never 0', () => {
  const answer = {
    range: { from: '2026-12-08', to: '2026-12-12' },
    gaps: ['2026-12-10'],
    estimated: [{ day: '2026-12-11', hours: [14], rate: 4 }],
    series: [
      { day: '2026-12-08', views: 10, viewsEst: 0 },
      { day: '2026-12-09', views: 0, viewsEst: 0 },
      { day: '2026-12-11', views: 7, viewsEst: 20 },
      { day: '2026-12-12', views: 5, viewsEst: 0 },
    ],
  };
  it('days, two lines when something was estimated, the table with an empty cell for the gap', () => {
    const c = overviewChart(answer);
    expect(c.days).toEqual(['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12']);
    expect(c.series.map((s) => s.name)).toEqual(['Counted views', 'Estimated views']);
    expect(c.series[0].points).toEqual([10, 0, null, 7, 5]);
    expect(c.series[1].points).toEqual([0, 0, null, 20, 0]);
    expect(c.series.every((s) => s.fold === 'none')).toBe(true); // counted and estimated are never added
    expect(c.estimatedDays).toEqual(['2026-12-11']);
    expect(c.table.rows).toHaveLength(5);
    const gap = c.table.rows[2];
    expect(gap.s0).toBeNull();
    expect(gap.s1).toBeNull();
    expect(c.table.rows[1].s0).toBe(0); // a real 0 stays 0
  });
  it('one line when nothing was estimated; a broken answer gives no days', () => {
    const c = overviewChart({ ...answer, estimated: [], series: answer.series.map((s) => ({ ...s, viewsEst: 0 })) });
    expect(c.series.map((s) => s.name)).toEqual(['Counted views']);
    expect(overviewChart({}).days).toEqual([]);
    expect(overviewChart({ range: { from: 'x', to: 'y' } }).days).toEqual([]);
  });
});

describe('counterHasViews: the quiet sentence above the Cloudflare history shows only while the counter has no day with views', () => {
  const line = (points: (number | null)[], style?: 'previous') => ({ name: 'x', points, fold: 'none' as const, ...(style ? { style } : {}) });
  it('a counter with at least one day of views has views', () => {
    expect(counterHasViews([line([null, 0, 3, null])])).toBe(true);
    expect(counterHasViews([line([null, null]), line([0, 2])])).toBe(true);
  });
  it('a new counter (nothing, only gaps, only zeros) has none, and so has a broken answer', () => {
    expect(counterHasViews([])).toBe(false);
    expect(counterHasViews([line([])])).toBe(false);
    expect(counterHasViews([line([null, null, null])])).toBe(false);
    expect(counterHasViews([line([0, 0, null])])).toBe(false);
    expect(counterHasViews(overviewChart({}).series)).toBe(false);
    expect(counterHasViews([line([Number.NaN, Number.POSITIVE_INFINITY])])).toBe(false);
  });
  it('the faint previous-period line is not the range itself', () => {
    expect(counterHasViews([line([null, 0]), line([40, 50], 'previous')])).toBe(false);
  });
  it('is read from the real Overview chart of an answer', () => {
    const range = { from: '2026-12-08', to: '2026-12-10' };
    expect(counterHasViews(overviewChart({ range, gaps: [], series: [] }).series)).toBe(false);
    expect(counterHasViews(overviewChart({ range, gaps: ['2026-12-08'], series: [{ day: '2026-12-10', views: 4, viewsEst: 0 }] }).series)).toBe(true);
  });
});

describe('engagedReads: from the reads count, in UTC days', () => {
  it('a range with no finished reads day is not collected yet', () => {
    expect(engagedReads({ range: { from: '2026-12-13', to: '2026-12-13' }, engage: { reads: 0 }, engageGaps: [] }, '2026-12-13')).toEqual({ n: null, missing: 0 });
    expect(engagedReads({ range: { from: '2026-12-10', to: '2026-12-13' }, engage: { reads: 0 }, engageGaps: ['2026-12-10', '2026-12-11', '2026-12-12'] }, '2026-12-13')).toEqual({ n: null, missing: 3 });
  });
  it('days counted: the number, and how many days are missing', () => {
    expect(engagedReads({ range: { from: '2026-12-10', to: '2026-12-13' }, engage: { reads: 42 }, engageGaps: ['2026-12-11'] }, '2026-12-13')).toEqual({ n: 42, missing: 1 });
    expect(engagedReads(null, '2026-12-13')).toEqual({ n: null, missing: 0 });
  });
});

describe('real time shaping', () => {
  it('unavailable when the server says so, or the answer is not a real-time answer', () => {
    expect(isRealtimeUnavailable({ available: false, realtime: { unavailable: true, reason: 'unexpected_ae_format' } })).toBe(true);
    expect(isRealtimeUnavailable({ available: true, realtime: { unavailable: true } })).toBe(true);
    expect(isRealtimeUnavailable(null)).toBe(true);
    expect(isRealtimeUnavailable({ available: true, realtime: { unavailable: false }, minutes: [] })).toBe(false);
  });
  it('minutes in Dar es Salaam time; only counted views in the bars', () => {
    expect(minuteLabel('2026-12-12T11:05:00.000Z')).toBe('14:05');
    expect(minuteLabel('bad')).toBe('');
    const rows = minuteRows([
      { at: '2026-12-12T11:05:00.000Z', views: 3, viewsEst: 8 },
      { at: '2026-12-12T11:06:00.000Z', views: 0, viewsEst: 0 },
      { at: 'nope', views: 2, viewsEst: 0 },
    ]);
    expect(rows).toEqual([
      { key: '2026-12-12T11:05:00.000Z', label: '14:05', value: 3 },
      { key: '2026-12-12T11:06:00.000Z', label: '14:06', value: 0 },
    ]);
  });
  it('list rows: names in words, estimated views kept apart', () => {
    const r = listRows([{ country: 'TZ', views: 4, viewsEst: 2 }, { country: '', views: 1, viewsEst: 0 }], 'country');
    expect(r.bars.map((b) => b.label)).toEqual(['Tanzania', '(not known)']);
    expect(r.bars.map((b) => b.value)).toEqual([4, 1]);
    expect(r.bars.every((b) => b.est === undefined)).toBe(true);
    expect(r.estimated).toBe(2);
    expect(r.table.rows[0]).toEqual({ name: 'Tanzania', views: 'fewer than 5', est: 2 }); // B4b: a handful of views is words
    const p = listRows([{ path: '/post/x/', title: 'X post', views: 1, viewsEst: 0 }, { path: '/', title: null, views: 2, viewsEst: 0 }], 'page');
    expect(p.bars.map((b) => b.label)).toEqual(['X post', '/']);
    expect(listRows([{ channel: '', views: 1, viewsEst: 0 }], 'channel').bars[0].label).toBe('(direct or not known)');
  });
});

function mem(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe('the live-screens call budget: 3,600 a day per person, Tanzania date, one key', () => {
  it('counts each call and refuses the 3,601st', () => {
    let t = Date.parse('2026-12-12T10:00:00Z');
    const s = mem();
    const b = createCallBudget({ storage: s, now: () => t, memory: new Map() });
    expect(DAILY_CALLS).toBe(3600);
    for (let i = 0; i < 3600; i++) expect(b.take(7)).toBe(true);
    expect(b.take(7)).toBe(false);
    expect(b.used(7)).toBe(3600);
    expect(b.take(9)).toBe(true); // another person has their own count
    expect([...s.m.keys()]).toEqual([CALLS_KEY]);
    expect(CALLS_KEY).toBe('mb-admin-stats-calls');
    t = Date.parse('2026-12-12T21:00:00Z'); // midnight in Dar es Salaam: a new day
    expect(b.take(7)).toBe(true);
    expect(b.used(7)).toBe(1);
    expect(Object.keys(JSON.parse(s.m.get(CALLS_KEY)!))).toEqual(['7']); // yesterday's counts are dropped
  });
  it('memory survives a storage that forgets; a stored count survives a new memory', () => {
    const t = Date.parse('2026-12-12T10:00:00Z');
    const memory = new Map();
    const bad = { getItem: () => { throw new Error('off'); }, setItem: () => { throw new Error('off'); } };
    const b = createCallBudget({ storage: bad, now: () => t, memory });
    for (let i = 0; i < 3600; i++) b.take(7);
    expect(createCallBudget({ storage: bad, now: () => t, memory }).take(7)).toBe(false);
    const s = mem({ [CALLS_KEY]: JSON.stringify({ 7: { day: '2026-12-12', n: 3599 } }) });
    const c = createCallBudget({ storage: s, now: () => t, memory: new Map() });
    expect(c.take(7)).toBe(true);
    expect(c.take(7)).toBe(false);
  });
  it('hostile or broken stored values count as nothing, and no id means no call', () => {
    const t = Date.parse('2026-12-12T10:00:00Z');
    for (const v of ['{', 'null', '[]', JSON.stringify({ 7: { day: '2026-12-12', n: -5 } }), JSON.stringify({ 7: { day: 1, n: 'x' } })]) {
      expect(createCallBudget({ storage: mem({ [CALLS_KEY]: v }), now: () => t, memory: new Map() }).used(7), v).toBe(0);
    }
    expect(createCallBudget({ storage: mem(), now: () => t, memory: new Map() }).take(null)).toBe(false);
  });
});

describe('when real time refreshes by itself', () => {
  const now = 10_000_000;
  it('every 5 s at first, every 15 s once the fast part of the day is used', () => {
    expect(FAST_CALLS).toBe(1200);
    expect(SAVING_REFRESH_MS).toBe(15_000);
    expect([0, 1199, 1200, 3000].map(liveEvery)).toEqual([5_000, 5_000, 15_000, 15_000]);
  });
  it('every 5 s with the focus, every 120 s without it, never while hidden, and not after 30 minutes without input (with the focus)', () => {
    expect(REFRESH_MS).toBe(5_000);
    expect(OVERVIEW_REFRESH_MS).toBe(30_000);
    expect(UNFOCUSED_REFRESH_MS).toBe(120_000);
    expect(IDLE_STOP_MS).toBe(30 * 60_000);
    expect(mayAutoRefresh({ visible: true, focused: true, lastInput: now - 1000, now })).toBe(true);
    expect(mayAutoRefresh({ visible: false, focused: true, lastInput: now, now })).toBe(false);
    expect(mayAutoRefresh({ visible: false, focused: false, lastInput: now, now })).toBe(false);
    expect(mayAutoRefresh({ visible: true, focused: false, lastInput: now - IDLE_STOP_MS * 4, now })).toBe(true); // no input can come to a window without the focus
    expect(mayAutoRefresh({ visible: true, focused: true, lastInput: now - IDLE_STOP_MS, now })).toBe(false);
  });
});

describe('newestPublished: the newest live post up to today', () => {
  it('skips drafts and future dates', () => {
    const rows = [
      { slug: 'draft', status: 'draft', date: '2026-12-12', title: 'D' },
      { slug: 'future', status: 'live', date: '2026-12-20', title: 'F' },
      { slug: 'b', status: 'live+draft', date: '2026-12-10', title: 'B' },
      { slug: 'a', status: 'live', date: '2026-12-01', title: 'A' },
    ];
    expect(newestPublished(rows, '2026-12-13')?.slug).toBe('b');
    expect(newestPublished([], '2026-12-13')).toBeNull();
  });
});

describe('the dev seed stays out of the Worker', () => {
  it('no file under cms-worker/src imports dev.mjs or the test fakes', () => {
    const src = fileURLToPath(new URL('../site/cms-worker/src', import.meta.url));
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
    const files = walk(src).filter((f) => f.endsWith('.js'));
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      const specifiers = [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
      for (const sp of specifiers) expect(sp, f).not.toMatch(/dev\.mjs|(^|\/)test\/|fake-/);
      expect(text, f).not.toMatch(/seedStats|liveStatsAe|__dev\/stats/);
    }
  });
});

describe('fix round 1: failures, refusals, gap days and the day', () => {
  const RANGE = { from: '2026-12-01', to: '2026-12-10' };
  const today = '2026-12-10';
  function xs(from: string, to: string) {
    const out: string[] = [];
    for (let t = Date.parse(`${from}T00:00:00Z`); t < Date.parse(`${to}T00:00:00Z`); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
    return out;
  }
  const notRolled = {
    ok: true as const,
    data: { range: RANGE, engage: { reads: 0 }, engageGaps: xs(RANGE.from, today), states: [{ day: '2026-12-01', state: 'not_rolled' }] },
  };

  it('loadedOf: data, 403 refusal, any other failure (network included)', () => {
    expect(loadedOf({ ok: true, data: { a: 1 } })).toEqual({ state: 'ok', data: { a: 1 } });
    expect(loadedOf({ ok: false, status: 403, error: 'stats_forbidden' })).toEqual({ state: 'refused' });
    expect(loadedOf({ ok: false, status: 0, error: 'network' })).toEqual({ state: 'failed' });
    expect(loadedOf({ ok: false, status: 500, error: 'server' })).toEqual({ state: 'failed' });
  });

  it('Engaged reads: not_rolled says Not collected yet; a failure never does', () => {
    const nr = readsCard(loadedOf(notRolled), today);
    expect(nr.value).toBe('Not collected yet.');
    expect(nr.retry).toBe(false);

    const net = readsCard(loadedOf({ ok: false, status: 0, error: 'network' }), today);
    expect(net).toEqual({ value: LOAD_FAILED, retry: true, missing: 0 });
    expect(net.value).not.toBe('Not collected yet.');

    const refused = readsCard(loadedOf({ ok: false, status: 403, error: 'stats_forbidden' }), today);
    expect(refused).toEqual({ value: STATS_REFUSED, retry: false, missing: 0 });

    const good = readsCard(loadedOf({ ok: true, data: { range: RANGE, engage: { reads: 1234 }, engageGaps: [] } }), today);
    expect(good).toEqual({ value: '1,234', retry: false, missing: 0 });
  });

  it('failedCard: nothing to say while there is data or no answer yet', () => {
    expect(failedCard(null)).toBeNull();
    expect(failedCard({ state: 'ok', data: {} })).toBeNull();
    expect(failedCard({ state: 'failed' })).toEqual({ value: 'Could not load this.', retry: true });
    expect(failedCard({ state: 'refused' })?.retry).toBe(false);
  });

  it('gapNote: the Views card and the chart say the same about gap days', () => {
    expect(gapNote([])).toBeNull();
    expect(gapNote(undefined)).toBeNull();
    expect(gapNote(['2026-12-05'])).toBe('1 day has no figures yet and is left out.');
    expect(gapNote(['2026-12-05', '2026-12-06'])).toBe('2 days have no figures yet and are left out.');
    expect(gapNote(['nope'])).toBeNull();
  });

  it('Overview.svelte: gapNote under both the Views card and the chart, failures by readsCard/failedCard, the day clock stopped', () => {
    const src = readFileSync(fileURLToPath(new URL('../src/renderer/screens/stats/Overview.svelte', import.meta.url)), 'utf8');
    expect(src).toMatch(/\.\.\.\(gaps \? \[gaps\] : \[\]\)/);
    expect(src).toMatch(/if \(gaps\) parts\.push\(gaps\)/);
    expect(src).toMatch(/readsCard\(ev, today\)/);
    expect(src).not.toMatch(/\? NOT_COLLECTED/);
    expect(src).toMatch(/onDestroy\(\(\) => clock\.stop\(\)\)/);
    expect(src).toMatch(/today = eatDay\(Date\.now\(\)\);[\s\S]*today = eatDay\(Date\.now\(\)\);/); // read again at each load
  });

  it('msToNextDay: to the next Dar es Salaam midnight (21:00 UTC)', () => {
    expect(msToNextDay(Date.parse('2026-12-10T20:59:00Z'))).toBe(60_000);
    expect(msToNextDay(Date.parse('2026-12-10T21:00:00Z'))).toBe(86_400_000);
    expect(msToNextDay(Date.parse('2026-12-10T09:00:00Z'))).toBe(12 * 3600e3);
  });

  it('createDayClock: a fake clock across midnight gives the new Tanzania day once', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-10T20:58:00Z')); // 23:58 in Dar es Salaam
      const days: string[] = [];
      const clock = createDayClock({ onDay: (d) => days.push(d) });
      expect(eatDay(Date.now())).toBe('2026-12-10');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(days).toEqual([]);
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(days).toEqual(['2026-12-11']);
      await vi.advanceTimersByTimeAsync(86_400_000);
      expect(days).toEqual(['2026-12-11', '2026-12-12']);
      clock.stop();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(3 * 86_400_000);
      expect(days.length).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------- C2: "Good position, few clicks" ----------

const row = (key: string, position: number | null, impressions: number, clicks: number): SearchRow =>
  ({ key, position, impressions, clicks, ctr: impressions > 0 ? clicks / impressions : null });
// four healthy neighbours at positions 3 to 5 with 10% to 20% click rates: their median is about 15%
const NEIGHBOURS = [row('n1', 3.2, 500, 100), row('n2', 3.9, 400, 60), row('n3', 4.6, 300, 45), row('n4', 5.0, 200, 40)];

describe('rewriteCandidates: a good position and few clicks', () => {
  it('picks the row at position 4 with 300 impressions and 0.5% clicks; skips the one at position 30', () => {
    const a = row('the-candidate', 4, 300, 1.5); // 0.5%
    const far = row('far-away', 30, 300, 0);
    expect(rewriteCandidates([...NEIGHBOURS, a, far]).map((r) => r.key)).toEqual(['the-candidate']);
  });
  it('position 10 counts, 10.01 and 11 do not', () => {
    const near = [row('m1', 9.5, 400, 40), row('m2', 10, 400, 36), row('m3', 10.2, 400, 38)]; // click rate about 9-10%
    expect(rewriteCandidates([...near, row('p10', 10, 300, 0)]).map((r) => r.key)).toEqual(['p10']);
    expect(rewriteCandidates([...near, row('p1001', 10.01, 300, 0)])).toEqual([]);
    expect(rewriteCandidates([...near, row('p11', 11, 300, 0)])).toEqual([]);
  });
  it('100 impressions count, 99 do not', () => {
    expect(rewriteCandidates([...NEIGHBOURS, row('i100', 4, 100, 0)]).map((r) => r.key)).toEqual(['i100']);
    expect(rewriteCandidates([...NEIGHBOURS, row('i99', 4, 99, 0)])).toEqual([]);
  });
  it('the click rate must be UNDER half the median of the others nearby (exactly half is not under)', () => {
    // the others' click rates: 20%, 20%, 20%, 20%: median 20%, half is 10%
    const same = [row('s1', 4, 100, 20), row('s2', 4.2, 100, 20), row('s3', 3.8, 100, 20), row('s4', 4.5, 100, 20)];
    expect(rewriteCandidates([...same, row('half', 4, 1000, 100)])).toEqual([]); // 10% = half
    expect(rewriteCandidates([...same, row('under', 4, 1000, 99)]).map((r) => r.key)).toEqual(['under']); // 9.9%
  });
  it('"a similar position" means within one place; a far-off row does not set the bar', () => {
    // the only healthy rows are at position 8 and 9: they say nothing about a row at position 3 (more than 1 apart)
    const far = [row('f1', 8, 400, 80), row('f2', 8.5, 400, 80), row('f3', 9, 400, 80)];
    expect(rewriteCandidates([...far, row('top', 3, 300, 0)])).toEqual([]);
    expect(rewriteCandidates([...far, row('eight', 8, 300, 0)]).map((r) => r.key)).toEqual(['eight']); // the other two of the three
  });
  it('with fewer than 3 other rows nearby there is nothing to compare with: no candidate', () => {
    expect(rewriteCandidates([row('a', 4, 500, 0), row('b', 4.1, 500, 50), row('c', 4.2, 500, 50)])).toEqual([]);
    expect(rewriteCandidates([row('only', 4, 500, 0)])).toEqual([]);
    expect(rewriteCandidates([])).toEqual([]);
  });
  it('a row with no position or no click rate is never a candidate, and null is not 0', () => {
    expect(rewriteCandidates([...NEIGHBOURS, row('nopos', null, 500, 0)])).toEqual([]);
    expect(rewriteCandidates([...NEIGHBOURS, { key: 'noctr', position: 4, impressions: 500, clicks: 0, ctr: null }]).map((r) => r.key)).toEqual(['noctr']); // the rate is worked out from clicks and impressions
    expect(rewriteCandidates([...NEIGHBOURS, { key: 'nulls', position: 4, impressions: null, clicks: null, ctr: null } as unknown as SearchRow])).toEqual([]);
    // a neighbour without a rate (no impressions) is left out of the median, not counted as 0%
    const quiet = [row('q1', 4, 0, 0), row('q2', 4, 0, 0), row('q3', 4, 0, 0)];
    expect(rewriteCandidates([...quiet, row('x', 4, 500, 0)])).toEqual([]);
  });
  it('lists the biggest chance first and does not change the rows it was given', () => {
    const a = row('small', 4, 150, 0);
    const b = row('big', 4.4, 900, 0);
    const input = [...NEIGHBOURS, a, b];
    const copy = JSON.stringify(input);
    expect(rewriteCandidates(input).map((r) => r.key)).toEqual(['big', 'small']);
    expect(JSON.stringify(input)).toBe(copy);
  });
  it('says what to do, and the rule in words', () => {
    expect(REWRITE_HINT).toBe('Rewrite the title and description.');
    expect(REWRITE_RULE).toContain('position 10 or better');
    expect(REWRITE_RULE).toContain('100');
    expect(REWRITE_RULE).toContain('half');
  });
});


describe('Minor 5: rewriteUnchecked counts the rows that could not be judged', () => {
  const row = (key: string, impressions: number, position: number, clicks: number): SearchRow => ({ key, impressions, clicks, ctr: clicks / impressions, position });
  it('a good-position, 100+ impressions row with fewer than 3 neighbours is "unchecked", not "fine"', () => {
    const rows = [row('a', 200, 3, 2), row('b', 50, 4, 5), row('c', 300, 12, 9)];
    expect(rewriteCandidates(rows)).toEqual([]);
    expect(rewriteUnchecked(rows)).toBe(1); // only "a" has a good position and enough impressions
  });
  it('a row that was judged is not counted as unchecked', () => {
    const rows = [row('a', 200, 3, 1), row('b', 200, 3.2, 20), row('c', 200, 3.4, 20), row('d', 200, 3.6, 20)];
    expect(rewriteCandidates(rows).map((r) => r.key)).toEqual(['a']);
    expect(rewriteUnchecked(rows)).toBe(0);
  });
  it('rows outside the position or impressions bars are never counted', () => {
    expect(rewriteUnchecked([row('a', 99, 3, 1), row('b', 200, 11, 1)])).toBe(0);
    expect(rewriteUnchecked([])).toBe(0);
  });
});


// ---------- C3: the status words of the page speed numbers ----------
import { vitalStatus, VITAL_WORDS } from '../src/renderer/lib/stats';

describe('C3 vitalStatus: good up to and including the first threshold, poor above the second (the server\'s rule)', () => {
  it('LCP: 2500 ms is good, 2501 needs work, 4000 needs work, 4001 poor', () => {
    expect(vitalStatus('lcp', 2500)).toBe('good');
    expect(vitalStatus('lcp', 2501)).toBe('needs-work');
    expect(vitalStatus('lcp', 4000)).toBe('needs-work');
    expect(vitalStatus('lcp', 4001)).toBe('poor');
    expect(vitalStatus('lcp', 2400)).toBe('good');
  });
  it('INP: 200 ms is good, 201 needs work, 500 needs work, 501 poor', () => {
    expect(vitalStatus('inp', 200)).toBe('good');
    expect(vitalStatus('inp', 201)).toBe('needs-work');
    expect(vitalStatus('inp', 500)).toBe('needs-work');
    expect(vitalStatus('inp', 501)).toBe('poor');
    expect(vitalStatus('inp', 600)).toBe('poor');
  });
  it('CLS: 0.1 is good, 0.1001 needs work, 0.25 needs work, 0.2501 poor', () => {
    expect(vitalStatus('cls', 0.1)).toBe('good');
    expect(vitalStatus('cls', 0.1001)).toBe('needs-work');
    expect(vitalStatus('cls', 0.25)).toBe('needs-work');
    expect(vitalStatus('cls', 0.2501)).toBe('poor');
    expect(vitalStatus('cls', 0)).toBe('good'); // a real 0 is a good score
  });
  it('null, a missing, a negative or a non-finite value gives null (never "good" for no data); an unknown metric gives null', () => {
    for (const m of ['lcp', 'inp', 'cls'] as const) {
      expect(vitalStatus(m, null)).toBeNull();
      expect(vitalStatus(m, undefined)).toBeNull();
      expect(vitalStatus(m, -1)).toBeNull();
      expect(vitalStatus(m, Number.NaN)).toBeNull();
      expect(vitalStatus(m, '100' as unknown as number)).toBeNull();
    }
    expect(vitalStatus('ttfb', 10)).toBeNull();
  });
  it('the words are Good, Needs work and Poor', () => {
    expect(VITAL_WORDS).toEqual({ good: 'Good', 'needs-work': 'Needs work', poor: 'Poor' });
  });
});
