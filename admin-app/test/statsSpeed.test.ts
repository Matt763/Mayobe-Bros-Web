// C3 (app side): the Page speed panel's shaping and the Overview's Cloudflare card, from the server's answer
// GET /v1/stats/speed (cms-worker/src/stats/routes.js speedAnswer). Rulings under test: Cloudflare's visits are their own
// sampled source and never added to the counter's; a day with no figures is null, never 0; a status is a word AND an
// icon (never colour alone); the server's notes are shown as they came; a failing sync says so and labels older numbers
// with their last-saved date; a late answer never lands.
import { describe, it, expect } from 'vitest';
import {
  speedState, vitalCards, vitalChart, cfVisits, speedTable, speedNotes, speedFailure, createSpeedController, cloudflareCard, cloudflareHistory,
  SPEED_SOURCE, LATEST_DEFINITION, TYPICAL_DEFINITION, SPEED_EMPTY, SPEED_NOT_CONNECTED, SPEED_DAYS_FOOTER, vitalValueText, NO_DATA, CF_GROUP_TITLE, CF_HISTORY_TITLE, CF_COUNTER_NEW,
} from '../src/renderer/lib/statsSpeed';

const DAYS = ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'];
const day = (d: string, over: Record<string, unknown> = {}) => ({ day: d, visits: 80, pageviews: 150, sampled: true, sampleInterval: 1, lcp: 2400, inp: 180, cls: 0.08, ...over });
const gapDay = (d: string) => ({ day: d, visits: null, pageviews: null, sampled: null, sampleInterval: null, lcp: null, inp: null, cls: null });
const NOTES = [
  { id: 'p75', text: 'Each speed value is the 75th percentile of one day, as Cloudflare reports it. "median" is not a 75th percentile of the range.' },
  { id: 'sampled', text: 'Visits and page views are estimates: Cloudflare counts a sample.' },
];
const answer = (over: Record<string, unknown> = {}) => ({
  source: 'cloudflare-web-analytics', connected: true, tz: 'UTC', sampled: true, asked: 'week', state: 'ok', lastError: null,
  range: { from: '2026-12-04', to: '2026-12-10' }, since: '2026-11-01', estimated: [], gaps: [], states: [], partial: false, clamped: null,
  days: DAYS.map((d) => day(d)),
  totals: { visits: 560, pageviews: 1050 },
  latest: { lcp: { value: 2400, status: 'good', day: '2026-12-10' }, inp: { value: 180, status: 'good', day: '2026-12-10' }, cls: { value: 0.08, status: 'good', day: '2026-12-10' } },
  median: { lcp: { value: 2350, status: 'good', days: 7 }, inp: { value: 190, status: 'good', days: 7 }, cls: { value: 0.09, status: 'good', days: 7 } },
  vitalsNote: null, notes: NOTES,
  ...over,
});
const withGap = (over: Record<string, unknown> = {}) =>
  answer({ gaps: ['2026-12-06'], days: DAYS.map((d) => (d === '2026-12-06' ? gapDay(d) : day(d))), totals: { visits: 480, pageviews: 900 }, ...over });
const loaded = (data: unknown) => ({ state: 'ok' as const, data: data as Record<string, any> });
const NO_VITALS = { lcp: null, inp: null, cls: null };

describe('speedState', () => {
  it('loading, failed, refused pass through', () => {
    expect(speedState(null)).toBe('loading');
    expect(speedState({ state: 'failed' })).toBe('failed');
    expect(speedState({ state: 'refused' })).toBe('refused');
  });
  it('connected:false is not connected; connected without a known state is a failure, not a figure', () => {
    expect(speedState(loaded({ source: 'cloudflare-web-analytics', connected: false, tz: 'UTC' }))).toBe('not-connected');
    expect(speedState(loaded({}))).toBe('failed');
    expect(speedState(loaded({ connected: true }))).toBe('failed');
    expect(speedState(loaded(answer({ state: 'weird' })))).toBe('failed');
  });
  it('state empty, failing and ok are their own states', () => {
    expect(speedState(loaded(answer({ state: 'empty', since: null, days: [], totals: null, latest: NO_VITALS, median: NO_VITALS })))).toBe('empty');
    expect(speedState(loaded(answer({ state: 'failing', lastError: 'Cloudflare refused the token for Web Analytics' })))).toBe('failing');
    expect(speedState(loaded(answer()))).toBe('ok');
  });
  it('an "ok" answer that has no saved day (since null) is empty, never zeros', () => {
    expect(speedState(loaded(answer({ since: null, days: [] })))).toBe('empty');
  });
});

describe('vital cards: latest and median, each with a word and an icon', () => {
  it('shows LCP in seconds, INP in ms, CLS as a score', () => {
    expect(vitalValueText('lcp', 2400)).toBe('2.40 s');
    expect(vitalValueText('inp', 180)).toBe('180 ms');
    expect(vitalValueText('cls', 0.08)).toBe('0.080');
  });
  it('has the three vitals in order, each with latest (with its day) and the median of the daily values', () => {
    const c = vitalCards(answer());
    expect(c.map((x) => x.id)).toEqual(['lcp', 'inp', 'cls']);
    expect(c[0].latest).toMatchObject({ text: '2.40 s', status: 'good', word: 'Good', icon: 'circle-check', day: '10 December 2026' });
    expect(c[0].median).toMatchObject({ text: '2.35 s', days: 7 });
    expect(c[1].latest?.text).toBe('180 ms');
    expect(c[2].median?.text).toBe('0.090');
  });
  it('the word and the icon follow the value, worked out here (not read from the server\'s status)', () => {
    const a = answer({ latest: { lcp: { value: 3000, status: 'good', day: '2026-12-10' }, inp: { value: 600, status: 'good', day: '2026-12-10' }, cls: { value: 0.3, status: 'good', day: '2026-12-10' } } });
    const c = vitalCards(a);
    expect(c[0].latest).toMatchObject({ status: 'needs-work', word: 'Needs work', icon: 'circle-alert' });
    expect(c[1].latest).toMatchObject({ status: 'poor', word: 'Poor', icon: 'circle-x' });
    expect(c[2].latest).toMatchObject({ status: 'poor', word: 'Poor', icon: 'circle-x' });
  });
  it('the three statuses have three different icons', () => {
    const icons = [2400, 3000, 5000].map((v) => vitalCards(answer({ latest: { lcp: { value: v, day: '2026-12-10' }, inp: null, cls: null } }))[0].latest?.icon);
    expect(new Set(icons).size).toBe(3);
  });
  it('the median is labelled as the middle of the daily values, never as a 75th percentile of the range', () => {
    const c = vitalCards(answer())[0];
    // the card says "Typical day"; what it is lives in the definitions of the card's "i"
    expect(c.medianLabel).toBe('Typical day');
    expect(c.medianLabel).not.toMatch(/^75/);
    expect(TYPICAL_DEFINITION).toMatch(/middle of the daily 75th percentiles/i);
    expect(TYPICAL_DEFINITION).toMatch(/not the 75th percentile of the whole range/i);
    expect(LATEST_DEFINITION).toMatch(/daily 75th percentile/i);
  });
  it('the median shown is the server\'s median, the latest is the server\'s latest (not swapped)', () => {
    const c = vitalCards(answer())[0];
    expect(c.latest?.text).toBe('2.40 s');
    expect(c.median?.text).toBe('2.35 s');
  });
  it('no vitals: a null latest and median stay null (no zero, no "Good")', () => {
    const c = vitalCards(answer({ latest: NO_VITALS, median: NO_VITALS }));
    for (const x of c) {
      expect(x.latest).toBeNull();
      expect(x.median).toBeNull();
    }
  });
  it('a malformed value is treated as no data', () => {
    const c = vitalCards(answer({ latest: { lcp: { value: 'fast', day: '2026-12-10' }, inp: { value: -5, day: '2026-12-10' }, cls: { value: null, day: '2026-12-10' } } }));
    expect(c.map((x) => x.latest)).toEqual([null, null, null]);
  });
  it('each card says where good and poor start', () => {
    const c = vitalCards(answer());
    expect(c[0].rule).toBe('Good: 2.5 s or less. Poor: over 4 s.');
    expect(c[1].rule).toBe('Good: 200 ms or less. Poor: over 500 ms.');
    expect(c[2].rule).toBe('Good: 0.1 or less. Poor: over 0.25.');
  });
});

describe('daily charts: one per vital, gap and no-vitals days are breaks', () => {
  it('LCP is drawn in seconds, INP in ms, CLS as a score; one series each', () => {
    const a = withGap();
    const l = vitalChart(a, 'lcp');
    expect(l.series).toHaveLength(1);
    expect(l.series[0].points[0]).toBe(2.4);
    expect(vitalChart(a, 'inp').series[0].points[0]).toBe(180);
    expect(vitalChart(a, 'cls').series[0].points[0]).toBe(0.08);
  });
  it('a gap day is null, never 0', () => {
    for (const m of ['lcp', 'inp', 'cls'] as const) {
      const c = vitalChart(withGap(), m);
      expect(c.series[0].points[2]).toBeNull();
      expect(c.table.rows[2].s0).toBeNull();
    }
  });
  it('a real CLS of 0 stays 0 (a good score), a null stays null', () => {
    const a = answer({ days: DAYS.map((d, i) => day(d, { cls: i === 1 ? 0 : i === 2 ? null : 0.05 })) });
    const pts = vitalChart(a, 'cls').series[0].points;
    expect(pts[1]).toBe(0);
    expect(pts[2]).toBeNull();
  });
  it('a day with visits but no vitals is a break in the chart and keeps its visits in the table', () => {
    const a = answer({ days: DAYS.map((d, i) => day(d, i === 3 ? NO_VITALS : {})) });
    expect(vitalChart(a, 'lcp').series[0].points[3]).toBeNull();
    expect(speedTable(a).rows[3].visits).toBe(80);
  });
  it('no days at all: no chart', () => {
    expect(vitalChart(answer({ days: [] }), 'lcp').days).toEqual([]);
  });
});

describe('Cloudflare visits: their own block, summed only within the source and only for days that have them', () => {
  it('sums the days, says how many days are covered', () => {
    const v = cfVisits(answer());
    expect(v).toMatchObject({ visits: 560, pageviews: 1050, covered: 7, total: 7, coverage: '7 of 7 days' });
  });
  it('a gap day is left out and said: "6 of 7 days, one day has no data"', () => {
    const v = cfVisits(withGap());
    expect(v).toMatchObject({ visits: 480, pageviews: 900, covered: 6, total: 7, coverage: '6 of 7 days, one day has no data' });
  });
  it('two or more missing days: plural', () => {
    const a = answer({ days: DAYS.map((d, i) => (i < 2 ? gapDay(d) : day(d))) });
    expect(cfVisits(a).coverage).toBe('5 of 7 days, 2 days have no data');
  });
  it('one day of one: "1 of 1 day"', () => {
    expect(cfVisits(answer({ days: [day('2026-12-10')] })).coverage).toBe('1 of 1 day');
  });
  it('a day with no events recorded (null visits) is not 0 and not added', () => {
    const a = answer({ days: DAYS.map((d, i) => day(d, i === 0 ? { visits: null, pageviews: null } : {})) });
    expect(cfVisits(a)).toMatchObject({ visits: 480, covered: 6 });
  });
  it('no day with visits at all: no number (null), not 0', () => {
    const a = answer({ days: DAYS.map((d) => gapDay(d)), gaps: DAYS });
    const v = cfVisits(a);
    expect(v.visits).toBeNull();
    expect(v.pageviews).toBeNull();
    expect(v.covered).toBe(0);
  });
  it('is worked out from the days of this one answer', () => {
    expect(cfVisits(answer({ totals: { visits: 99999, pageviews: 99999 } })).visits).toBe(560);
  });
  it('the table has the day, the three vitals in ms/score, visits and page views; a gap is null', () => {
    const t = speedTable(withGap());
    expect(t.columns.map((c) => c.label)).toEqual(['Day', 'LCP (ms)', 'INP (ms)', 'CLS', 'Visits', 'Page views']);
    expect(t.rows[0]).toMatchObject({ day: '2026-12-04', lcp: 2400, inp: 180, cls: 0.08, visits: 80, pageviews: 150 });
    expect(t.rows[2]).toMatchObject({ day: '2026-12-06', lcp: null, inp: null, cls: null, visits: null, pageviews: null });
  });
});

describe('notes: the server\'s own sentences are shown, nothing hidden', () => {
  it('lists every note text as it came, in order', () => {
    const n = speedNotes(answer(), 'week');
    expect(n.notes.map((x) => x.text)).toEqual(NOTES.map((x) => x.text));
    expect(n.notes.map((x) => x.id)).toEqual(['p75', 'sampled']);
  });
  it('the four server ids (p75, today, sampled, no-events) all come through', () => {
    const four = [{ id: 'p75', text: 'A.' }, { id: 'today', text: 'B.' }, { id: 'sampled', text: 'C.' }, { id: 'no-events', text: 'D.' }];
    expect(speedNotes(answer({ notes: four }), 'week').notes.map((x) => x.id)).toEqual(['p75', 'today', 'sampled', 'no-events']);
  });
  it('malformed notes are dropped, direction marks are removed', () => {
    const n = speedNotes(answer({ notes: [{ id: 'p75', text: 'Fine.' }, { id: 7, text: 'bad' }, { id: 'x' }, 'str', { id: 'sampled', text: `a${String.fromCharCode(0x202e)}b` }] }), 'week');
    expect(n.notes.map((x) => x.text)).toEqual(['Fine.', 'ab']);
  });
  it('asked "today": the answer is for yesterday and it says so, even if the server note were missing', () => {
    const a = answer({ asked: 'today', range: { from: '2026-12-10', to: '2026-12-10' }, notes: NOTES });
    const n = speedNotes(a, 'today');
    expect(n.notes.some((x) => x.id === 'today' && /yesterday/i.test(x.text))).toBe(true);
    expect(n.rangeLabel).toMatch(/Yesterday/);
    expect(n.rangeLabel).not.toBe('Today');
  });
  it('the server\'s own today note is not repeated', () => {
    const a = answer({ asked: 'today', notes: [{ id: 'p75', text: 'A.' }, { id: 'today', text: 'Server today sentence.' }] });
    expect(speedNotes(a, 'today').notes.filter((x) => x.id === 'today')).toEqual([{ id: 'today', text: 'Server today sentence.' }]);
  });
  it('a shortened range is said in words and the label follows the real range', () => {
    const a = answer({ asked: 'year', range: { from: '2026-11-11', to: '2026-12-10' }, clamped: { from: '2026-11-11', to: '2026-12-10', reason: 'rows_budget', asked: 'year' } });
    const n = speedNotes(a, 'year');
    expect(n.clamp).toBe('Showing the last 30 days; the server shortened the last 365 days to stay within its read limit.');
    expect(n.rangeLabel).toBe('Last 30 days');
  });
  it('no clamp: no clamp sentence and the asked range label', () => {
    const n = speedNotes(answer(), 'week');
    expect(n.clamp).toBeNull();
    expect(n.rangeLabel).toBe('Last 7 days');
  });
  it('the real days in words, UTC; gap days counted', () => {
    const n = speedNotes(withGap(), 'week');
    expect(n.range).toBe('4 December 2026 to 10 December 2026');
    expect(n.gap).toBe('1 day has no figures yet and is left out.');
    expect(SPEED_DAYS_FOOTER).toBe('Days: UTC, as Cloudflare counts them');
  });
  it('the source is named exactly', () => {
    expect(SPEED_SOURCE).toBe('Cloudflare Web Analytics (sampled)');
  });
});

describe('failing: the server\'s fixed sentence, plainly; older numbers are labelled with their last-saved day', () => {
  const failing = (over: Record<string, unknown> = {}) => answer({ state: 'failing', lastError: 'Cloudflare refused the token for Web Analytics', ...over });
  it('has the sentence', () => {
    expect(speedFailure(failing())).toBe('Cloudflare refused the token for Web Analytics');
  });
  it('falls back to a plain sentence when the server gave none, and cleans control characters', () => {
    expect(speedFailure(failing({ lastError: null }))).toMatch(/could not be read/);
    expect(speedFailure(failing({ lastError: `a${String.fromCharCode(0x202e)}b\n` }))).toBe('ab');
  });
  it('lastSaved is the newest day that has any figure', () => {
    expect(speedNotes(failing(), 'week').lastSaved).toBe('10 December 2026');
    const a = failing({ days: DAYS.map((d, i) => (i > 4 ? gapDay(d) : day(d))) });
    expect(speedNotes(a, 'week').lastSaved).toBe('8 December 2026');
  });
  it('failing with nothing saved has no lastSaved', () => {
    expect(speedNotes(failing({ since: null, days: [], latest: NO_VITALS }), 'week').lastSaved).toBeNull();
  });
});

describe('the fixed sentences', () => {
  it('not connected says what is missing and that the owner sets it up, with no digit', () => {
    expect(SPEED_NOT_CONNECTED.body).toMatch(/owner connects/i);
    expect(SPEED_NOT_CONNECTED.body).toMatch(/site tag/);
    expect(SPEED_NOT_CONNECTED.title + SPEED_NOT_CONNECTED.body).not.toMatch(/\d/);
  });
  it('empty has no digit and is not "0"', () => {
    expect(SPEED_EMPTY).toBe('Connected. No day has been saved yet; the first one arrives within a day or two.');
  });
});

describe('the Overview card (kept apart from the counter)', () => {
  type Figures = Extract<ReturnType<typeof cloudflareCard>, { kind: 'figures' }>;
  it('not connected: one quiet line, no number', () => {
    const m = cloudflareCard(loaded({ connected: false, source: 'cloudflare-web-analytics', tz: 'UTC' }), 'week');
    expect(m.kind).toBe('quiet');
    expect(JSON.stringify(m)).not.toMatch(/\d/);
  });
  it('empty: one quiet line, no number, no zero', () => {
    const m = cloudflareCard(loaded(answer({ state: 'empty', since: null, days: [], totals: null })), 'week');
    expect(m).toMatchObject({ kind: 'quiet', text: SPEED_EMPTY });
  });
  it('failing with nothing saved: the sentence, no figure', () => {
    const m = cloudflareCard(loaded(answer({ state: 'failing', lastError: 'Cloudflare could not be reached for Web Analytics', since: null, days: [], totals: null })), 'week');
    expect(m.kind).toBe('quiet');
    expect((m as { text: string }).text).toContain('Cloudflare could not be reached for Web Analytics');
  });
  it('failing with older numbers: the sentence AND the numbers, labelled with the last-saved day', () => {
    const m = cloudflareCard(loaded(answer({ state: 'failing', lastError: 'Cloudflare could not be reached for Web Analytics' })), 'week');
    expect(m.kind).toBe('figures');
    const f = m as Figures;
    expect(f.failure).toContain('could not be reached');
    expect(f.lastSaved).toBe('10 December 2026');
  });
  it('ok: visits and page views of the source, the coverage in words, the source named', () => {
    const f = cloudflareCard(loaded(withGap()), 'week') as Figures;
    expect(f.kind).toBe('figures');
    expect(f.visits).toBe('480');
    expect(f.pageviews).toBe('900');
    expect(f.coverage).toBe('6 of 7 days, one day has no data');
    expect(f.source).toBe('Cloudflare Web Analytics (sampled)');
    expect(f.rangeLabel).toBe('Last 7 days');
    expect(f.failure).toBeNull();
    expect(f.lastSaved).toBeNull();
  });
  it('every day without visits: a quiet "no data" line, not 0', () => {
    const m = cloudflareCard(loaded(answer({ days: DAYS.map((d) => gapDay(d)) })), 'week');
    expect(m.kind).toBe('quiet');
    expect(JSON.stringify(m)).not.toMatch(/"0"/);
  });
  it('a failure or a refusal is its own card with a Retry only for a failure', () => {
    expect(cloudflareCard({ state: 'failed' }, 'week')).toMatchObject({ kind: 'fail', retry: true });
    expect(cloudflareCard({ state: 'refused' }, 'week')).toMatchObject({ kind: 'fail', retry: false });
    expect(cloudflareCard(null, 'week').kind).toBe('loading');
  });
  it('the sampled note and the shortened-range sentence come along', () => {
    const a = answer({ asked: 'year', range: { from: '2026-11-11', to: '2026-12-10' }, clamped: { from: '2026-11-11', to: '2026-12-10', reason: 'rows_budget', asked: 'year' } });
    const f = cloudflareCard(loaded(a), 'year') as Figures;
    expect(f.clamp).toContain('shortened the last 365 days');
    expect(f.rangeLabel).toBe('Last 30 days');
    expect(f.notes.map((n) => n.id)).toContain('sampled');
  });
  it('asked "today": the card says it is yesterday', () => {
    const f = cloudflareCard(loaded(answer({ asked: 'today', range: { from: '2026-12-10', to: '2026-12-10' }, days: [day('2026-12-10')], notes: [{ id: 'p75', text: 'A.' }] })), 'today') as Figures;
    expect(f.rangeLabel).toMatch(/Yesterday/);
    expect(f.notes.some((n) => n.id === 'today')).toBe(true);
  });
});

describe('the controller: late answers are dropped', () => {
  const deferred = () => {
    let resolve!: (v: unknown) => void;
    const p = new Promise((r) => (resolve = r));
    return { p, resolve };
  };
  it('asks stats.speed once with the range', async () => {
    const calls: unknown[] = [];
    const ctl = createSpeedController({ call: async (r, a) => { calls.push([r, a]); return { ok: true as const, data: answer() }; }, user: () => 1 });
    const seen: unknown[] = [];
    await ctl.load('month', (s) => seen.push(JSON.parse(JSON.stringify(s))));
    expect(calls).toEqual([['stats.speed', { range: 'month' }]]);
    expect((seen[seen.length - 1] as { loading: boolean }).loading).toBe(false);
    expect((seen[seen.length - 1] as { speed: { state: string } }).speed.state).toBe('ok');
  });
  it('the answer of an earlier range never lands after a newer one', async () => {
    const slow = deferred();
    let n = 0;
    const ctl = createSpeedController({
      call: async () => { const mine = ++n; if (mine === 1) await slow.p; return { ok: true as const, data: answer({ marker: mine }) }; },
      user: () => 1,
    });
    const out: { speed: { data?: Record<string, unknown> } | null }[] = [];
    const first = ctl.load('week', (s) => out.push(s as never));
    await ctl.load('month', (s) => out.push(s as never));
    slow.resolve(null);
    await first;
    expect(out[out.length - 1].speed?.data?.marker).toBe(2);
  });
  it('the person changing drops the answer', async () => {
    let user = 1;
    const slow = deferred();
    const ctl = createSpeedController({ call: async () => { await slow.p; return { ok: true as const, data: answer() }; }, user: () => user });
    const seen: { loading: boolean }[] = [];
    const run = ctl.load('week', (s) => seen.push(s as never));
    user = 2;
    slow.resolve(null);
    await run;
    expect(seen.filter((s) => !s.loading)).toHaveLength(0);
  });
  it('a refusal is a refusal, a failure is a failure', async () => {
    const r = createSpeedController({ call: async () => ({ ok: false as const, status: 403, error: 'stats_forbidden' }), user: () => 1 });
    let last: { speed: { state: string } | null } = { speed: null };
    await r.load('week', (s) => (last = s as never));
    expect(last.speed?.state).toBe('refused');
    const f = createSpeedController({ call: async () => ({ ok: false as const, status: 503, error: 'x' }), user: () => 1 });
    await f.load('week', (s) => (last = s as never));
    expect(last.speed?.state).toBe('failed');
  });
});

describe('C3 fix round 1: text and word agree, one wording for a missing number, the 75th percentile on the card', () => {
  const lcpCard = (v: number) => vitalCards(answer({ latest: { lcp: { value: v, day: '2026-12-10' } }, median: {} })).find((c) => c.id === 'lcp')!;
  it('LCP 2504 ms: the text is 2,504 ms (never "2.50 s" beside "Needs work")', () => {
    const r = lcpCard(2504).latest!;
    expect(r.text).toBe('2,504 ms');
    expect(r.word).toBe('Needs work');
  });
  it('LCP 2500 ms is Good and says 2,500 ms; 2501 is Needs work', () => {
    expect(lcpCard(2500).latest).toMatchObject({ text: '2,500 ms', word: 'Good' });
    expect(lcpCard(2501).latest).toMatchObject({ text: '2,501 ms', word: 'Needs work' });
  });
  it('the cards say what the number is: a 75th percentile (in the definitions their "i" shows)', () => {
    const c = vitalCards(answer())[0];
    expect(c.latestLabel).toBe('Latest day');
    expect(c.medianLabel).toBe('Typical day');
    expect(LATEST_DEFINITION).toContain('daily 75th percentile');
    expect(TYPICAL_DEFINITION).toContain('the middle of the daily 75th percentiles in this range');
    expect(TYPICAL_DEFINITION).toContain('not the 75th percentile of the whole range');
  });
  it('one wording, "No data", for a missing page view count: Overview card, table, panel', () => {
    expect(NO_DATA).toBe('No data');
    const a = answer({ days: DAYS.map((d) => day(d, { pageviews: null })) });
    const f = cloudflareCard(loaded(a), 'week') as Extract<ReturnType<typeof cloudflareCard>, { kind: 'figures' }>;
    expect(f.pageviews).toBe('No data');
    expect(f.visits).toBe('560');
    expect(speedTable(a).rows[0].pageviews).toBeNull();
  });
});

// ---------- the Cloudflare history chart of the Overview (Earlier visits) ----------

describe('Cloudflare history chart: the saved days of the range as a line with breaks, never zeros', () => {
  type Figures = Extract<ReturnType<typeof cloudflareCard>, { kind: 'figures' }>;
  const GAP_NOTE = 'A break in the line is a day Cloudflare recorded no events for. It is not zero.';
  const SAMPLED_NOTE = 'Sampled: Cloudflare counts a share of the page loads and scales it up.';
  it('the wording of the group and the chart', () => {
    expect(CF_GROUP_TITLE).toBe('Earlier visits (Cloudflare, sampled)');
    expect(CF_HISTORY_TITLE).toBe('Visits per day, counted by Cloudflare');
    expect(CF_COUNTER_NEW).toBe('The site\'s own counter started recently. Its numbers fill in above as visitors arrive; this is Cloudflare\'s count of the days before.');
  });
  it('one point per saved day, in order, named as sampled Cloudflare visits, with the source and the UTC footer', () => {
    const h = cloudflareHistory(answer())!;
    expect(h.days).toEqual(DAYS);
    expect(h.series).toHaveLength(1);
    expect(h.series[0].name).toBe('Visits (sampled)');
    expect(h.series[0].points).toEqual([80, 80, 80, 80, 80, 80, 80]);
    expect(h.title).toBe('Visits per day, counted by Cloudflare');
    expect(h.source).toBe('Cloudflare Web Analytics (sampled)');
    expect(h.footer).toBe(SPEED_DAYS_FOOTER);
    expect(h.withVisits).toBe(7);
    expect(h.withoutVisits).toBe(0);
  });
  it('a day not saved (a gap) is a break (null), never 0, and the table says "No data" there', () => {
    const h = cloudflareHistory(withGap())!;
    expect(h.series[0].points).toEqual([80, 80, null, 80, 80, 80, 80]);
    expect(h.series[0].points).not.toContain(0);
    expect(h.withVisits).toBe(6);
    expect(h.withoutVisits).toBe(1);
    expect(h.table.columns.map((c) => c.label)).toEqual(['Day', 'Visits (sampled)']);
    expect(h.table.rows).toHaveLength(7);
    expect(h.table.rows[2]).toEqual({ day: '6 December 2026', s0: null });
    expect(h.table.rows[0]).toEqual({ day: '4 December 2026', s0: 80 });
  });
  it('a day with no events recorded (saved, visits null) is a break too, and the note says it is not zero', () => {
    const a = answer({ days: DAYS.map((d, i) => day(d, i === 1 || i === 4 ? { visits: null, pageviews: null } : {})) });
    const h = cloudflareHistory(a)!;
    expect(h.series[0].points).toEqual([80, null, 80, 80, null, 80, 80]);
    expect(h.note).toContain(GAP_NOTE);
  });
  it('a real quiet day (visits 0) stays a real 0 on the line: only a missing figure is a break', () => {
    const a = answer({ days: DAYS.map((d, i) => day(d, i === 3 ? { visits: 0, pageviews: 0 } : {})) });
    expect(cloudflareHistory(a)!.series[0].points[3]).toBe(0);
    expect(cloudflareHistory(a)!.withoutVisits).toBe(0);
  });
  it('the note names the sampling when a day is sampled, and the breaks when there are any, and is absent when neither applies', () => {
    expect(cloudflareHistory(answer())!.note).toBe(SAMPLED_NOTE);
    expect(cloudflareHistory(withGap())!.note).toBe(`${SAMPLED_NOTE} ${GAP_NOTE}`);
    const full = answer({ days: DAYS.map((d) => day(d, { sampled: false })) });
    expect(cloudflareHistory(full)!.note).toBeNull();
    const gapOnly = answer({ days: DAYS.map((d, i) => (i === 0 ? gapDay(d) : day(d, { sampled: false }))) });
    expect(cloudflareHistory(gapOnly)!.note).toBe(GAP_NOTE);
  });
  it('no line to draw: fewer than two days (Today shows yesterday) or no day with visits is null, never an empty or zero chart', () => {
    expect(cloudflareHistory(answer({ days: [day('2026-12-10')] }))).toBeNull();
    expect(cloudflareHistory(answer({ days: [] }))).toBeNull();
    expect(cloudflareHistory(answer({ days: DAYS.map((d) => gapDay(d)) }))).toBeNull();
    expect(cloudflareHistory(answer({ days: DAYS.map((d) => day(d, { visits: null, pageviews: null })) }))).toBeNull();
    expect(cloudflareHistory(null)).toBeNull();
    expect(cloudflareHistory({})).toBeNull();
  });
  it('bad rows are not drawn: a bad day is left out, a negative or a non-number is a break', () => {
    const a = answer({ days: [day('2026-12-04'), { ...day('2026-12-05'), visits: -3 }, { ...day('2026-12-06'), visits: '9' }, { ...day('not-a-day'), visits: 9 }, day('2026-12-07')] });
    const h = cloudflareHistory(a)!;
    expect(h.days).toEqual(['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07']);
    expect(h.series[0].points).toEqual([80, null, null, 80]);
  });
  it('the card carries the chart: it follows the days of the answer the range asked for (week, month, a shortened year)', () => {
    const month = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 10, 11 + i)).toISOString().slice(0, 10)); // 11 Nov to 10 Dec
    const m = cloudflareCard(loaded(answer({ asked: 'month', range: { from: month[0], to: month[29] }, days: month.map((d) => day(d, { visits: 20 })) })), 'month') as Figures;
    expect(m.chart!.days).toEqual(month);
    expect(m.chart!.series[0].points.every((p) => p === 20)).toBe(true);
    const w = cloudflareCard(loaded(withGap()), 'week') as Figures;
    expect(w.chart!.days).toEqual(DAYS);
    expect(w.chart!.series[0].points[2]).toBeNull();
    // a year asked, the server shortened it: the chart shows the days it really answered, and the card says so
    const y = cloudflareCard(loaded(answer({ asked: 'year', range: { from: '2026-12-04', to: '2026-12-10' }, clamped: { from: '2026-12-04', to: '2026-12-10', reason: 'rows_budget', asked: 'year' } })), 'year') as Figures;
    expect(y.clamp).toContain('shortened');
    expect(y.chart!.days).toEqual(DAYS);
  });
  it('the card for Today (one day) has no chart; not connected, empty and failing-with-nothing have no chart at all', () => {
    const t = cloudflareCard(loaded(answer({ asked: 'today', range: { from: '2026-12-10', to: '2026-12-10' }, days: [day('2026-12-10')] })), 'today') as Figures;
    expect(t.kind).toBe('figures');
    expect(t.chart).toBeNull();
    for (const m of [
      cloudflareCard(loaded({ connected: false, source: 'cloudflare-web-analytics', tz: 'UTC' }), 'week'),
      cloudflareCard(loaded(answer({ state: 'empty', since: null, days: [], totals: null })), 'week'),
      cloudflareCard(loaded(answer({ state: 'failing', lastError: 'Cloudflare could not be reached for Web Analytics', since: null, days: [], totals: null })), 'week'),
    ]) expect('chart' in m).toBe(false);
  });
  it('a failing sync with older days still draws them (the card labels them with the last saved day)', () => {
    const f = cloudflareCard(loaded(answer({ state: 'failing', lastError: 'Cloudflare could not be reached for Web Analytics' })), 'week') as Figures;
    expect(f.failure).not.toBeNull();
    expect(f.chart!.days).toEqual(DAYS);
  });
  it('the sentences are plain: no apology, plea, exclamation mark or the word code', () => {
    const text = [CF_GROUP_TITLE, CF_HISTORY_TITLE, CF_COUNTER_NEW, cloudflareHistory(withGap())!.note ?? ''].join(' ');
    expect(text).not.toMatch(/\bsorry\b|\bplease\b|\w!|\bcodes?\b/i);
  });
});

describe('page views from phones and tablets', () => {
  type Figures = Extract<ReturnType<typeof cloudflareCard>, { kind: 'figures' }>;
  it('shown with how many days they cover', () => {
    const f = cloudflareCard(loaded(answer({ phones: { pageviews: 1805, days: 2, series: [] } })), 'week') as Figures;
    expect(f.phones).toEqual({ value: '1,805', coverage: '2 of 7 days, 5 days have no data' });
  });
  it('left out when Cloudflare gave no split, and with an older server', () => {
    expect((cloudflareCard(loaded(answer({ phones: null })), 'week') as Figures).phones).toBeNull();
    expect((cloudflareCard(loaded(answer({})), 'week') as Figures).phones).toBeNull();
  });
});
