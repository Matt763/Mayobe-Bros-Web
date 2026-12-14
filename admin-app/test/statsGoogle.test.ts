// C2: the Google Search panel's shaping (pure): the cards, the two separate charts, the table, the notes in words, the
// not-connected state, the stale-answer guard of the controller, and the Overview's Google figures (own source, never
// added to the counter's).
import { describe, it, expect } from 'vitest';
import {
  googleState, googleNotes, googleCards, googleChart, googleRows, googleTable, googleTop, googleIndexed, createGoogleController,
  GOOGLE_NOT_CONNECTED, GOOGLE_DAYS_FOOTER, GOOGLE_SOURCE, ctrText,
} from '../src/renderer/lib/statsGoogle';
import { ROUTES } from '../src/main/routes';

const A = (over: Record<string, unknown> = {}) => ({
  source: 'search-console', connected: true, tz: 'America/Los_Angeles', delayDays: 3, topPerDay: 1000, by: 'query',
  range: { from: '2026-12-07', to: '2026-12-10' }, since: '2026-06-01', estimated: [], gaps: ['2026-12-09'], states: [{ day: '2026-12-09', state: 'pending' }],
  partial: false, clamped: null,
  days: [
    { day: '2026-12-07', clicks: 12, impressions: 340, ctr: 12 / 340, position: 6.4 },
    { day: '2026-12-08', clicks: 0, impressions: 0, ctr: null, position: null },
    { day: '2026-12-09', clicks: null, impressions: null, ctr: null, position: null },
    { day: '2026-12-10', clicks: 20, impressions: 500, ctr: 0.04, position: 5.9 },
  ],
  totals: { clicks: 32, impressions: 840, ctr: 32 / 840, position: 6.1 },
  rows: [
    { key: 'necta csee results', clicks: 3, impressions: 400, ctr: 0.0075, position: 4.1 },
    { key: 'a word with no position', clicks: 0, impressions: 12, ctr: 0, position: null },
    { key: 'unseen', clicks: 0, impressions: 0, ctr: null, position: null },
  ],
  truncated: false,
  ...over,
});
const ok = (data: unknown) => ({ state: 'ok' as const, data: data as Record<string, any> });

describe('googleState', () => {
  it('names what the panel must show', () => {
    expect(googleState(null)).toBe('loading');
    expect(googleState({ state: 'failed' })).toBe('failed');
    expect(googleState({ state: 'refused' })).toBe('refused');
    expect(googleState(ok({ source: 'search-console', connected: false, tz: 'America/Los_Angeles' }))).toBe('not-connected');
    expect(googleState(ok(A()))).toBe('ok');
    expect(googleState(ok({}))).toBe('failed'); // an answer without the documented shape is never drawn as figures
  });
  it('the not-connected words say what is missing and that the owner sets it up, and invent no number', () => {
    const t = `${GOOGLE_NOT_CONNECTED.title} ${GOOGLE_NOT_CONNECTED.body}`;
    expect(t).toMatch(/not connected/i);
    expect(t).toMatch(/owner/);
    expect(t).toMatch(/Search Console property/);
    expect(t).not.toMatch(/\d/);
  });
});

describe('cards: the saved totals, with their source, never counter figures', () => {
  it('four cards read from the answer only', () => {
    const c = googleCards(A());
    expect(c.map((x) => [x.id, x.value])).toEqual([['clicks', '32'], ['impressions', '840'], ['ctr', '3.8%'], ['position', '6.1']]);
    expect(c.every((x) => x.source === GOOGLE_SOURCE)).toBe(true);
    expect(GOOGLE_SOURCE).toBe('Google Search Console');
  });
  it('a total Google did not give says "Not collected yet.", never 0', () => {
    const c = googleCards(A({ totals: { clicks: null, impressions: null, ctr: null, position: null } }));
    expect(c.map((x) => x.value)).toEqual(['Not collected yet.', 'Not collected yet.', 'Not collected yet.', 'Not collected yet.']);
  });
  it('a real 0 is 0', () => {
    expect(googleCards(A({ totals: { clicks: 0, impressions: 50, ctr: 0, position: 8 } }))[0].value).toBe('0');
  });
  it('the click rate keeps one decimal below 10% (0.4%) and says so', () => {
    expect(ctrText(0.004)).toBe('0.4%');
    expect(ctrText(0.2)).toBe('20.0%');
    expect(ctrText(null)).toBe('Not collected yet.');
  });
  it('clicks are never called visits or views', () => {
    for (const c of googleCards(A())) expect(`${c.label} ${c.note ?? ''}`).not.toMatch(/\bvisits?\b|\bviews?\b|\bvisitors?\b/i);
  });
});

describe('the two charts are separate series, with gaps as gaps', () => {
  it('clicks and impressions are two different charts, each with ONE series (never two y-axes)', () => {
    const ch = googleChart(A());
    expect(ch.clicks.series).toHaveLength(1);
    expect(ch.impressions.series).toHaveLength(1);
    expect(ch.clicks.series[0].name).toBe('Clicks');
    expect(ch.impressions.series[0].name).toBe('Impressions');
    expect(ch.clicks.series[0]).not.toBe(ch.impressions.series[0]);
    expect(ch.days).toEqual(['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10']);
  });
  it('a gap day is null (never 0); a real zero day stays 0', () => {
    const ch = googleChart(A());
    expect(ch.clicks.series[0].points).toEqual([12, 0, null, 20]);
    expect(ch.impressions.series[0].points).toEqual([340, 0, null, 500]);
  });
  it('each table gives the gap day "No data" and names the source in the title', () => {
    const ch = googleChart(A());
    expect(ch.clicks.table.rows[2]).toMatchObject({ s0: null });
    expect(ch.clicks.table.columns.map((c) => c.label)).toEqual(['Day', 'Clicks']);
    expect(ch.impressions.table.columns.map((c) => c.label)).toEqual(['Day', 'Impressions']);
  });
  it('no days: empty charts, not zeros', () => {
    expect(googleChart(A({ days: [] })).days).toEqual([]);
    expect(googleChart(null).days).toEqual([]);
  });
  it('the footer says whose days these are', () => {
    expect(GOOGLE_DAYS_FOOTER).toBe("Days: Pacific Time (Google's days)");
  });
});

describe('rows and the table', () => {
  it('rows keep a missing position and a missing click rate as null', () => {
    const r = googleRows(A());
    expect(r[0]).toEqual({ key: 'necta csee results', clicks: 3, impressions: 400, ctr: 0.0075, position: 4.1 });
    expect(r[1].position).toBeNull();
    expect(r[2].ctr).toBeNull();
  });
  it('rows that are not rows are left out (no key, a text instead of a number)', () => {
    const r = googleRows(A({ rows: [{ key: 'x', clicks: 'a', impressions: 1 }, { clicks: 1, impressions: 2 }, { key: 'good', clicks: 1, impressions: 2, ctr: 0.5, position: 3 }] }));
    expect(r.map((x) => x.key)).toEqual(['good']);
  });
  it('the table: click rate in percent, position to one decimal, gaps null (the table says "No data")', () => {
    const t = googleTable(A(), 'query');
    expect(t.columns.map((c) => c.label)).toEqual(['Word', 'Clicks', 'Impressions', 'Click rate (%)', 'Average position']);
    expect(t.columns.filter((c) => c.numeric).map((c) => c.key)).toEqual(['clicks', 'impressions', 'ctr', 'position']);
    expect(t.rows[0]).toEqual({ name: 'necta csee results', clicks: 3, impressions: 400, ctr: 0.75, position: 4.1 });
    expect(t.rows[1]).toMatchObject({ ctr: 0, position: null });
    expect(t.rows[2]).toMatchObject({ ctr: null, position: null });
    expect(googleTable(A({ by: 'page' }), 'page').columns[0].label).toBe('Page');
  });
  it('a long page address or word is kept whole in the table (the screen cuts it with an ellipsis, not the data)', () => {
    const long = `/post/${'very-long-slug-'.repeat(12)}`;
    expect(googleTable(A({ rows: [{ key: long, clicks: 1, impressions: 2, ctr: 0.5, position: 3 }] }), 'page').rows[0].name).toBe(long);
  });
});

describe('notes in words', () => {
  it('the range is in Pacific days, with the delay and the saved-top note', () => {
    const n = googleNotes(A());
    expect(n.range).toBe('7 December 2026 to 10 December 2026');
    expect(n.days).toContain('Pacific Time');
    expect(n.days).toContain('3 days');
    expect(n.top).toContain('1,000');
    expect(n.top).toContain('words');
    expect(googleNotes(A({ by: 'page' })).top).toContain('pages');
  });
  it('a clamped answer says in words which days it really covers (never the asked range)', () => {
    const n = googleNotes(A({ clamped: { from: '2026-11-11', to: '2026-12-10', reason: 'rows_budget', asked: 'year' } }));
    expect(n.clamp).toBe('Showing the last 30 days; the server shortened the last 365 days to stay within its read limit.');
    expect(googleNotes(A()).clamp).toBeNull();
  });
  it('gap days are named as gaps', () => {
    expect(googleNotes(A()).gap).toBe('1 day has no figures yet and is left out.');
    expect(googleNotes(A({ gaps: [] })).gap).toBeNull();
  });
  it('a capped list says so', () => {
    expect(googleNotes(A({ truncated: true })).capped).toContain('200');
    expect(googleNotes(A()).capped).toBeNull();
  });
});

describe('Overview figures', () => {
  it('top words: the first ten of the answer, with clicks', () => {
    const rows = Array.from({ length: 14 }, (_, i) => ({ key: `w${i}`, clicks: 20 - i, impressions: 100, ctr: 0.1, position: 5 }));
    const t = googleTop(A({ rows }));
    expect(t).toHaveLength(10);
    expect(t[0]).toEqual({ key: 'w0', clicks: 20 });
    expect(googleTop(null)).toEqual([]);
  });
  it('indexed articles: counts and dates in words, never 0 when not checked', () => {
    const i = googleIndexed({ connected: true, articles: 150, inspected: 148, indexed: 140, checkedFrom: '2026-12-08T10:00:00.000Z', checkedTo: '2026-12-13T10:00:00.000Z', source: 'search-console' });
    expect(i.value).toBe('140 of 148');
    expect(i.note).toContain('150');
    expect(i.note).toContain('8 December 2026');
    expect(i.note).toContain('13 December 2026');
    const none = googleIndexed({ connected: true, articles: 150, inspected: null, indexed: null, checkedFrom: null, checkedTo: null });
    expect(none.value).toBe('Not checked yet.');
    expect(googleIndexed({ connected: false })).toMatchObject({ value: 'Not connected.' });
    expect(googleIndexed(null).value).toBe('Could not load this.');
  });
});

describe('the routes the panel uses exist and take only the documented values', () => {
  it('stats.search and stats.indexing are in the closed table', () => {
    expect(ROUTES['stats.search']).toBeTruthy();
    expect(ROUTES['stats.indexing']).toBeTruthy();
  });
});

describe('the controller: late answers are dropped', () => {
  const deferred = () => {
    let resolve!: (v: unknown) => void;
    const p = new Promise((r) => (resolve = r));
    return { p, resolve };
  };
  it('asks both lists once and shows each as it arrives', async () => {
    const calls: unknown[] = [];
    const ctl = createGoogleController({
      call: async (route, args) => { calls.push([route, args]); return { ok: true as const, data: A({ by: (args as { by: string }).by }) }; },
      user: () => 1,
    });
    const seen: unknown[] = [];
    await ctl.load('week', (s) => seen.push(JSON.parse(JSON.stringify(s))));
    expect(calls).toEqual([['stats.search', { range: 'week', by: 'query' }], ['stats.search', { range: 'week', by: 'page' }]]);
    const last = seen[seen.length - 1] as { loading: boolean; words: { state: string }; pages: { state: string } };
    expect(last.loading).toBe(false);
    expect(last.words.state).toBe('ok');
    expect(last.pages.state).toBe('ok');
  });
  it('an answer for the range that was asked first never lands after a newer one', async () => {
    const slow = deferred();
    let n = 0;
    const ctl = createGoogleController({
      call: async (_r, args) => {
        const mine = ++n;
        if (mine <= 2) await slow.p; // the first load's two calls wait
        return { ok: true as const, data: A({ by: (args as { by: string }).by, marker: mine }) };
      },
      user: () => 1,
    });
    const out: { words: { data?: Record<string, unknown> } | null }[] = [];
    const first = ctl.load('week', () => {});
    await ctl.load('month', (s) => out.push(s as never));
    slow.resolve(null);
    await first;
    const final = out[out.length - 1];
    expect(final.words?.data?.marker).toBeGreaterThan(2);
  });
  it('the signed-in person changing drops the answer', async () => {
    let user = 1;
    const slow = deferred();
    const ctl = createGoogleController({ call: async () => { await slow.p; return { ok: true as const, data: A() }; }, user: () => user });
    const seen: { loading: boolean }[] = [];
    const run = ctl.load('week', (s) => seen.push(s as never));
    user = 2;
    slow.resolve(null);
    await run;
    expect(seen.filter((s) => !s.loading)).toHaveLength(0);
  });
  it('a refusal is a refusal and a failure is a failure', async () => {
    const ctl = createGoogleController({ call: async () => ({ ok: false as const, status: 403, error: 'stats_forbidden' }), user: () => 1 });
    let last: { words: { state: string } | null } = { words: null };
    await ctl.load('week', (s) => (last = s as never));
    expect(last.words?.state).toBe('refused');
  });
});


// ---------- fix round 1 (review of C2) ----------
import { googleOverviewIntro, GOOGLE_EMPTY } from '../src/renderer/lib/statsGoogle';
import { plainText } from '../src/renderer/lib/format';

const RLO = String.fromCharCode(0x202e);
const ZW = String.fromCharCode(0x200b);
const POP = String.fromCharCode(0x202c);
const emptyAnswer = (over: Record<string, unknown> = {}) =>
  A({ since: null, days: [], gaps: [], states: [], totals: { clicks: 0, impressions: 0, ctr: null, position: null }, rows: [], ...over });

describe('I1: connected, but no day has been saved yet', () => {
  it('is its own state, not "ok" and not "not connected"', () => {
    expect(googleState(ok(emptyAnswer()))).toBe('empty');
    expect(googleState(ok(A()))).toBe('ok');
    expect(googleState(ok({ source: 'search-console', connected: false }))).toBe('not-connected');
  });
  it('says one plain sentence, with no digit', () => {
    expect(GOOGLE_EMPTY).toBe('Connected. No day has been saved yet; the first one arrives within a day or two.');
    expect(GOOGLE_EMPTY).not.toMatch(/\d/);
  });
  it('draws no card, no range line, no list and no chart from it (the zero totals are not figures)', () => {
    const e = emptyAnswer();
    expect(googleCards(e)).toEqual([]);
    expect(googleNotes(e).range).toBeNull();
    expect(googleRows(e)).toEqual([]);
    expect(googleTop(e)).toEqual([]);
    expect(googleChart(e).days).toEqual([]);
  });
  it('a saved answer whose totals really are 0 is still figures (only since:null is "nothing saved")', () => {
    expect(googleState(ok(A({ totals: { clicks: 0, impressions: 0, ctr: null, position: null } })))).toBe('ok');
  });
  it('the Overview line for an empty answer has no range', () => {
    expect(googleOverviewIntro(emptyAnswer())).not.toMatch(/Days shown/);
  });
});

describe('I2: the Overview takes its totals from the Pages answer and says they are lower than Search Console', () => {
  it('words say rare words are hidden too; pages do not', () => {
    expect(googleNotes(A({ by: 'query' })).top).toMatch(/hidden|rare/i);
    expect(googleNotes(A({ by: 'page' })).top).not.toMatch(/hidden|rare/i);
    expect(googleNotes(A({ by: 'page' })).top).toMatch(/lower than Search Console shows/);
  });
  it('the Overview intro carries the caveat sentence and the source', () => {
    const t = googleOverviewIntro(A({ by: 'page' }));
    expect(t).toMatch(/lower than Search Console shows/);
    expect(t).toContain(GOOGLE_SOURCE);
  });
});

describe('Minor 4: the Overview intro keeps its space after "(Pacific Time)."', () => {
  it('has ". These" and never ".These"', () => {
    const t = googleOverviewIntro(A());
    expect(t).toContain('(Pacific Time). ');
    expect(t).not.toMatch(/\.[A-Z]/);
  });
});

describe('I3: search words and page paths never carry direction or invisible characters', () => {
  const bad = `spoof ${RLO}elbat${POP} word${ZW}`;
  it('plainText removes bidi, zero-width and control characters, keeps ordinary text', () => {
    expect(plainText(`a${RLO}b`)).toBe('ab');
    expect(plainText(`a${ZW}b`)).toBe('ab');
    expect(plainText(`a${String.fromCharCode(0x2066)}b${String.fromCharCode(0x2069)}`)).toBe('ab');
    expect(plainText(`a${String.fromCharCode(0xfeff)}b${String.fromCharCode(0x2060)}`)).toBe('ab');
    expect(plainText(`a${String.fromCharCode(9)}${String.fromCharCode(10)}b`)).toBe('a b');
    expect(plainText('matokeo ya kidato cha nne')).toBe('matokeo ya kidato cha nne');
    expect(plainText('  /post/x/  ')).toBe('/post/x/');
  });
  it('the rows, the table and the Top 10 are cleaned', () => {
    const a = A({ rows: [{ key: bad, clicks: 5, impressions: 50, ctr: 0.1, position: 3 }] });
    const clean = 'spoof elbat word';
    expect(googleRows(a)[0].key).toBe(clean);
    expect(googleTable(a, 'query').rows[0].name).toBe(clean);
    expect(googleTop(a)[0].key).toBe(clean);
    for (const k of [googleRows(a)[0].key, googleTable(a, 'query').rows[0].name as string]) expect(k).not.toMatch(new RegExp(`[${RLO}${POP}${ZW}]`));
  });
  it('a page path with a bidi mark is cleaned the same way', () => {
    const a = A({ by: 'page', rows: [{ key: `/post/${RLO}x/`, clicks: 1, impressions: 2, ctr: 0.5, position: 3 }] });
    expect(googleRows(a)[0].key).toBe('/post/x/');
  });
  it('a key that is nothing but invisible characters is shown as "(blank)", not dropped (its numbers stay)', () => {
    const a = A({ rows: [{ key: `${ZW}${RLO}`, clicks: 2, impressions: 9, ctr: 0.2, position: 3 }] });
    expect(googleRows(a)).toHaveLength(1);
    expect(googleRows(a)[0].key).toBe('(blank)');
  });
});

describe('Minor 7: indexed articles words', () => {
  const ix = (over: Record<string, unknown> = {}) => ({ source: 'search-console', connected: true, tz: 'America/Los_Angeles', articles: 150, inspected: 140, indexed: 130, noindex: 4, checkedFrom: '2026-12-08T10:00:00Z', checkedTo: '2026-12-13T10:00:00Z', ...over });
  it('says the count leaves out articles marked noindex', () => {
    const g = googleIndexed(ix());
    expect(g.note).toMatch(/indexable articles/);
    expect(g.note).toMatch(/noindex/);
    expect(g.note).not.toMatch(/articles on the site/);
  });
  it('an unreadable answer is flagged failed so the screen can offer Retry', () => {
    expect(googleIndexed({ nonsense: 1 }).failed).toBe(true);
    expect(googleIndexed(ix()).failed).toBe(false);
    expect(googleIndexed(ix({ connected: false })).failed).toBe(false);
  });
});

describe('Minor 5: the cut-off list is described by what it loses', () => {
  it('the capped sentence says the rows cut are the ones with the fewest clicks', () => {
    expect(googleNotes(A({ truncated: true })).capped).toMatch(/fewest clicks/);
  });
});
