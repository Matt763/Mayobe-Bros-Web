// B6: the pure shaping of Pages, Traffic sources, Audience, Engagement, Site search and 404 pages, the request plan and
// the loading controller (stubbed bridge), and the rendered pieces (server-side render).
import { describe, it, expect, vi } from 'vitest';
import { render } from 'svelte/server';
import {
  channelLabel, dimLabel, sectionLabel, vsPrevious, vsNote, dimView, tanzaniaSentence, placesState, PLACES_NOTE, engagementGroups, termRows, TERM_NOTES,
  notFoundRows, siteLink, PANEL_PLAN, createPanelController, type PanelState, panelFailure,
} from '../src/renderer/lib/statsPanels';
import DimBlock from '../src/renderer/screens/stats/DimBlock.svelte';
import EngagementView from '../src/renderer/screens/stats/EngagementView.svelte';
import SearchTermsView from '../src/renderer/screens/stats/SearchTermsView.svelte';
import NotFoundView from '../src/renderer/screens/stats/NotFoundView.svelte';

const ssr = render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
const html = (c: unknown, props: Record<string, unknown>) => ssr(c, { props }).body;
const text = (h: string) => h.replace(/<!--.*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');

const win = (from: string, to: string, over: Record<string, unknown> = {}) => ({ range: { from, to }, estimated: [], gaps: [], states: [], partial: false, ...over });
const WINS = { complete: win('2026-12-06', '2026-12-12'), previous: win('2026-11-29', '2026-12-05') };
const row = (key: string, views: number, over: Record<string, unknown> = {}) => ({ key, views, viewsEst: 0, avgDailyVisitors: 1, complete: { views: 100, viewsEst: 0 }, previous: { views: 80, viewsEst: 0 }, ...over });
const dim = (rows: unknown[], over: Record<string, unknown> = {}) => ({ source: 'counter', range: { from: '2026-12-06', to: '2026-12-13' }, estimated: [], gaps: [], ...WINS, rows, truncated: false, ...over });

describe('labels', () => {
  it('channelLabel names the channels; unknown ones are shown as given', () => {
    expect(channelLabel('oldblog')).toBe('Old blog');
    expect(channelLabel('whatsapp')).toBe('WhatsApp');
    expect(channelLabel('search')).toBe('Search engines');
    expect(channelLabel('youtube')).toBe('YouTube');
    expect(channelLabel('mystery-app')).toBe('mystery-app');
    expect(channelLabel('(other)')).toBe('(other channels)');
  });
  it('sections and devices read as words', () => {
    expect(sectionLabel('home')).toBe('Home page');
    expect(sectionLabel('post/educational')).toBe('Posts: educational');
    expect(dimLabel('screen', 'phone')).toBe('Phone');
    expect(dimLabel('country', 'TZ')).toBe('Tanzania');
    expect(dimLabel('country', '(other)')).toBe('(other countries)');
  });
});

describe('vsPrevious: complete against previous, only when honest', () => {
  const r = (c: number | null, p: number | null) => row('x', 500, { complete: { views: c, viewsEst: 40 }, previous: { views: p, viewsEst: 0 } });
  it('shows the absolute change first, then the percent from views only (viewsEst never added)', () => {
    const v = vsPrevious(r(150, 100), dim([]), 'week');
    expect(v.show).toBe(true);
    expect(v.text).toBe('Up 50 views (+50%), from 100 to 150');
  });
  it('down and no change', () => {
    expect(vsPrevious(r(60, 120), dim([]), 'week').text).toBe('Down 60 views (-50%), from 120 to 60');
    expect(vsPrevious(r(80, 80), dim([]), 'week').text).toBe('No change, 80 views in both periods');
  });
  it('shows nothing, with the first failing reason, when a side is under 50, null, or the windows are not clean', () => {
    expect(vsPrevious(r(49, 100), dim([]), 'week')).toMatchObject({ show: false, text: '' });
    expect(vsPrevious(r(49, 100), dim([]), 'week').reason).toMatch(/Fewer than 50 views/);
    expect(vsPrevious(r(null, 100), dim([]), 'week').reason).toMatch(/no counted views/);
    const gap = dim([], { complete: win('2026-12-06', '2026-12-12', { gaps: ['2026-12-08'] }) });
    expect(vsPrevious(r(150, 100), gap, 'week')).toMatchObject({ show: false });
    expect(vsPrevious(r(150, 100), gap, 'week').reason).toMatch(/no figures yet/);
    const est = dim([], { previous: win('2026-11-29', '2026-12-05', { estimated: [{ day: '2026-12-01', hours: [14], rate: 4 }] }) });
    expect(vsPrevious(r(150, 100), est, 'week').reason).toMatch(/estimated/);
    expect(vsPrevious(r(150, 100), dim([], { complete: null, previous: null }), 'all').reason).toMatch(/no earlier period/);
  });
  it('vsNote names both periods and the floors, or says All time has no earlier period', () => {
    expect(vsNote(dim([]), 'week')).toMatch(/last 7 complete days vs the 7 days before/);
    expect(vsNote(dim([]), 'week')).toMatch(/50 or more views/);
    expect(vsNote(dim([], { complete: null, previous: null }), 'all')).toMatch(/no earlier period/);
    expect(vsNote(dim([], { complete: win('2026-12-06', '2026-12-12', { gaps: ['2026-12-08'] }) }), 'week')).toMatch(/Not shown: .*no figures yet/);
  });
});

describe('dimView: bars with named rows, whole-percent shares, the table with the vs column', () => {
  const rows = [row('search', 450), row('whatsapp', 300), row('direct', 200), row('oldblog', 3), row('(other)', 47)];
  const v = dimView(dim(rows), 'channel', 'week');
  it('labels, shares and "fewer than 5"', () => {
    expect(v.bars.map((b) => b.label)).toEqual(['Search engines', 'WhatsApp', 'Direct', 'Old blog', '(other channels)']);
    expect(v.bars[0].display).toBe('450 (45%)');
    expect(v.bars[3].display).toBe('fewer than 5');
    expect(v.bars[0].value).toBe(450);
  });
  it('states how rounding is handled, and says "add up to 100" only when they do', () => {
    expect(v.shareNote).toMatch(/whole percents/);
    const exact = dimView(dim([row('a', 50), row('b', 50)]), 'channel', 'week');
    expect(exact.shareNote).toMatch(/add up to 100/);
    const off = dimView(dim([row('a', 10), row('b', 10), row('c', 10)]), 'channel', 'week');
    expect(off.shareNote).toMatch(/may not add up to 100/);
  });
  it('the table has a vs previous column that is empty (not a number) when nothing may be said', () => {
    expect(v.table.columns.map((c) => c.key)).toEqual(['name', 'views', 'share', 'est', 'vs']);
    expect(v.table.rows[0].vs).toBe('Up 20 views (+25%), from 80 to 100');
    const low = dimView(dim([row('a', 500, { complete: { views: 10, viewsEst: 0 } })]), 'channel', 'week');
    expect(low.table.rows[0].vs).toBe('');
    expect(low.bars[0].title).toMatch(/Fewer than 50 views/);
  });
  it('estimated views stay apart: not in the bar, a note and a column', () => {
    const e = dimView(dim([row('a', 100, { viewsEst: 30 })]), 'channel', 'week');
    expect(e.bars[0].value).toBe(100);
    expect(e.estNote).toMatch(/about 30 views estimated/);
    expect(e.table.rows[0].est).toBe(30);
  });
  it('an unknown channel with markup stays text', () => {
    const x = dimView(dim([row('<img src=x onerror=alert(1)>', 60)]), 'channel', 'week');
    expect(x.bars[0].label).toBe('<img src=x onerror=alert(1)>');
    const h = html(DimBlock, { title: 'Channels', loaded: { state: 'ok', data: dim([row('<img src=x>', 60)]) }, dim: 'channel', range: 'week' });
    expect(h).not.toContain('<img src=x>');
    expect(h).toContain('&lt;img src=x>');
  });
});

describe('Audience: the Tanzania sentence, places only when Tanzania leads', () => {
  const c = (rows: [string, number][]) => dim(rows.map(([k, v]) => row(k, v)));
  it('N% of views came from Tanzania', () => {
    expect(tanzaniaSentence(c([['TZ', 820], ['KE', 70], ['US', 110]]))).toBe('82% of views came from Tanzania.');
    expect(tanzaniaSentence(c([['KE', 70]]))).toBe('No views came from Tanzania in this range.');
    expect(tanzaniaSentence(c([['TZ', 3], ['KE', 997]]))).toBe('Fewer than 5 views came from Tanzania.');
    expect(tanzaniaSentence(c([['TZ', 6], ['KE', 9994]]))).toBe('Less than 1% of views came from Tanzania.');
    expect(tanzaniaSentence(c([]))).toBeNull();
  });
  it('regions and cities show only when Tanzania has the most views, with the network-location note', () => {
    expect(placesState(c([['TZ', 820], ['KE', 70]])).show).toBe(true);
    expect(placesState(c([['KE', 820], ['TZ', 70]])).show).toBe(false);
    expect(placesState(c([['KE', 820], ['TZ', 70]])).line).toMatch(/only when Tanzania/);
    expect(PLACES_NOTE).toBe("From the network's location, often the operator's city.");
  });
});

describe('Engagement: two separate groups, never summed', () => {
  const ans = {
    source: 'counter', range: { from: '2026-12-06', to: '2026-12-13' }, estimated: [], gaps: [], readsDay: 'utc',
    counter: { pdf_open: 120, results_centre: 40, results_cand: 3, search: 90, search_none: 12 }, counterEst: { pdf_open: 8, results_centre: 0, results_cand: 0, search: 0, search_none: 0 },
    engage: { reads: 500, comments: 7, reactions: 30, signups: 4, unsubscribes: 1 }, engageGaps: [],
    complete: { ...win('2026-12-06', '2026-12-12'), counter: { pdf_open: 100, results_centre: 20, results_cand: 0, search: 80, search_none: 10 }, counterEst: {}, engage: { reads: 400, comments: 5, gaps: [] } },
    previous: { ...win('2026-11-29', '2026-12-05'), counter: { pdf_open: 80, results_centre: 20, results_cand: 0, search: 80, search_none: 10 }, counterEst: {}, engage: { reads: 300, comments: 5, gaps: [] } },
  };
  const g = engagementGroups(ans, 'week', '2026-12-13');
  it('counter events and engage figures are two groups with their own source', () => {
    expect(g.counter.source).toBe('our counter');
    expect(g.engage.source).toBe('reads count');
    expect(g.counter.cards.map((c) => c.label)).toEqual(['PDF opens', 'Results centre opens', 'Candidate number lookups', 'Site searches', 'Searches with no results']);
    expect(g.engage.cards.map((c) => c.label)).toContain('Engaged reads');
    expect(g.counter.cards[2].value).toBe('fewer than 5');
    expect(g.counter.cards[0].note).toMatch(/about 8 .*estimated/);
  });
  it('chips follow the floors: 100 vs 80 of counter shows, 20 vs 20 does not; reads 400 vs 300 shows', () => {
    expect(g.counter.cards[0].vs.show).toBe(true);
    expect(g.counter.cards[1].vs.show).toBe(false);
    expect(g.counter.cards[1].vs.reason).toMatch(/Fewer than 50/);
    expect(g.engage.cards[0].vs.show).toBe(true);
    expect(g.engage.cards[0].vs.text).toMatch(/^Up 100 reads/);
  });
  it('the rendered view has no total row and no element that adds counter and engage numbers', () => {
    const h = html(EngagementView, { loaded: { state: 'ok', data: ans }, range: 'week', today: '2026-12-13' });
    const t = text(h);
    expect(t).toContain('Source: our counter');
    expect(t).toContain('Source: reads count');
    expect(t).not.toMatch(/\btotal\b/i);
    const sum = 120 + 40 + 3 + 90 + 12 + 500 + 7 + 30 + 4 + 1;
    expect(t.replace(/,/g, '')).not.toContain(String(sum));
    expect(t.replace(/,/g, '')).not.toContain(String(120 + 500));
  });
  it('a gap in the engage days names the gap and stays out of the chip', () => {
    const gappy = { ...ans, engageGaps: ['2026-12-10'], complete: { ...ans.complete, engage: { reads: 400, comments: 5, gaps: ['2026-12-08'] } } };
    const e = engagementGroups(gappy, 'week', '2026-12-13');
    expect(e.engage.cards[0].vs.show).toBe(false);
    expect(e.engage.note).toMatch(/1 day has no figures yet/);
  });
});

describe('Site search: terms, marks in words, literal placeholders', () => {
  const ans = {
    source: 'counter', range: { from: '2026-12-06', to: '2026-12-13' }, estimated: [], gaps: [], truncated: false,
    rows: [
      { term: 'necta results', n: 40, nEst: 0, none: false },
      { term: 'necta results', n: 3, nEst: 0, none: true },
      { term: '(number or address removed)', n: 20, nEst: 0, none: false },
      { term: '(rare terms)', n: 11, nEst: 0, none: true },
    ],
  };
  it('rows say "no results" as a word and use fewer than 5', () => {
    const r = termRows(ans);
    expect(r[1].mark).toBe('No results');
    expect(r[0].mark).toBe('Results found');
    expect(r[1].count).toBe('fewer than 5');
    expect(r[1].label).toBe('necta results (no results)');
  });
  it('the literal placeholders appear with their explanation', () => {
    const h = html(SearchTermsView, { loaded: { state: 'ok', data: ans }, range: 'week' });
    const t = text(h);
    expect(t).toContain('(number or address removed)');
    expect(t).toContain('(rare terms)');
    expect(t).toContain(TERM_NOTES.rare);
    expect(t).toContain(TERM_NOTES.removed);
    expect(t).toContain('necta results (no results)');
    expect(t).toContain('Source: our counter');
    expect(html(SearchTermsView, { loaded: { state: 'ok', data: { ...ans, rows: [ans.rows[0]] } }, range: 'week' })).not.toContain(TERM_NOTES.rare);
  });
});

describe('404 pages: first and last seen, a link only for a path on the site', () => {
  it('siteLink opens only https://mayobebros.com paths', () => {
    expect(siteLink('/old-page/')).toBe('https://mayobebros.com/old-page/');
    expect(siteLink('/post/a?x=1')).toBe('https://mayobebros.com/post/a?x=1');
    for (const bad of ['//evil.com/x', 'https://evil.com/', 'javascript:alert(1)', '(other paths)', '', 'old-page', '/a b', '/a\nb', '/\\evil.com']) expect(siteLink(bad), bad).toBeNull();
    expect(siteLink(`/${'a'.repeat(600)}`)).toBeNull();
  });
  const ans = {
    source: 'counter', range: { from: '2026-12-06', to: '2026-12-13' }, estimated: [], gaps: [], seenWithin: 'range', truncated: false,
    rows: [{ path: '/old-page/', n: 40, nEst: 0, firstSeen: '2026-12-07', lastSeen: '2026-12-12' }, { path: '(other paths)', n: 9, nEst: 0, firstSeen: null, lastSeen: null }],
  };
  it('rows carry the days and the link', () => {
    const r = notFoundRows(ans);
    expect(r[0]).toMatchObject({ href: 'https://mayobebros.com/old-page/', count: '40' });
    expect(r[0].first).toBe('7 December 2026');
    expect(r[1].href).toBeNull();
    const h = html(NotFoundView, { loaded: { state: 'ok', data: ans }, range: 'week' });
    expect(h).toContain('href="https://mayobebros.com/old-page/"');
    expect(h).toContain('target="_blank"');
    expect(text(h)).toContain('First seen');
    expect(text(h)).toContain('within the range');
  });
});

describe('the request plan', () => {
  it('each panel asks the closed routes only', () => {
    expect(PANEL_PLAN.pages.map((p) => p.name)).toEqual(['section', 'posts']);
    expect(PANEL_PLAN.sources.map((p) => p.name)).toEqual(['channel', 'ref', 'utm_campaign', 'utm_source', 'utm_medium', 'landing']);
    expect(PANEL_PLAN.audience.map((p) => p.name)).toEqual(['country', 'region', 'city', 'screen', 'browser', 'os']);
    expect(PANEL_PLAN.engagement).toHaveLength(1);
    expect(PANEL_PLAN.search[0].route).toBe('stats.searchTerms');
    expect(PANEL_PLAN.notfound[0].route).toBe('stats.notfound');
    expect(PANEL_PLAN.pages[0].args('week')).toEqual({ dim: 'section', range: 'week' });
    expect(PANEL_PLAN.pages[1].args('week')).toEqual({ range: 'week', sort: 'best' });
  });
});

describe('createPanelController: late answers, refusals, failures', () => {
  const answer = (data: unknown) => ({ ok: true as const, data });
  function deferred<T>() {
    let res!: (v: T) => void;
    const p = new Promise<T>((r) => (res = r));
    return { p, res };
  }
  const states = () => {
    const seen: PanelState[] = [];
    return { seen, set: (s: PanelState) => seen.push(JSON.parse(JSON.stringify(s))) };
  };
  it('a slow answer for an older range never overwrites a newer one', async () => {
    const d1 = deferred<ReturnType<typeof answer>>();
    const d2 = deferred<ReturnType<typeof answer>>();
    let n = 0;
    const call = vi.fn(() => (++n === 1 ? d1.p : d2.p));
    const ctl = createPanelController({ call: call as never, user: () => 1 });
    const s = states();
    const first = ctl.load('notfound', 'week', s.set);
    const second = ctl.load('notfound', 'month', s.set);
    d2.res(answer({ rows: [{ path: '/m/' }], tag: 'month' }));
    await second;
    d1.res(answer({ rows: [], tag: 'week' }));
    await first;
    const last = s.seen[s.seen.length - 1];
    expect(last.loading).toBe(false);
    expect((last.parts.main as unknown as { data: { tag: string } }).data.tag).toBe('month');
  });
  it('a 403 gives the refusal and no figure; a failure says so', async () => {
    const call = vi.fn(async () => ({ ok: false as const, status: 403, error: 'stats_forbidden' }));
    const ctl = createPanelController({ call: call as never, user: () => 1 });
    const s = states();
    await ctl.load('engagement', 'week', s.set);
    const last = s.seen[s.seen.length - 1];
    expect(last.parts.main).toEqual({ state: 'refused' });
    expect(panelFailure(last)).toEqual({ text: 'Your role cannot see these figures.', retry: false });
    const bad = vi.fn(async () => ({ ok: false as const, status: 503, error: 'rows_budget' }));
    const ctl2 = createPanelController({ call: bad as never, user: () => 1 });
    const s2 = states();
    await ctl2.load('engagement', 'week', s2.set);
    expect(panelFailure(s2.seen[s2.seen.length - 1])).toEqual({ text: 'Could not load this.', retry: true });
  });
  it('an answer after another person signed in is dropped', async () => {
    let user = 1;
    const d = deferred<ReturnType<typeof answer>>();
    const ctl = createPanelController({ call: (() => d.p) as never, user: () => user });
    const s = states();
    const p = ctl.load('search', 'week', s.set);
    user = 2;
    d.res(answer({ rows: [] }));
    await p;
    expect(s.seen.every((x) => x.loading)).toBe(true);
  });
  it('a panel with several parts fills each part; one failure leaves the others', async () => {
    const call = vi.fn(async (_r: string, a: { dim?: string }) => (a.dim === 'region' ? { ok: false as const, status: 500, error: 'x' } : answer({ rows: [], dim: a.dim })));
    const ctl = createPanelController({ call: call as never, user: () => 1 });
    const s = states();
    await ctl.load('audience', 'month', s.set);
    const last = s.seen[s.seen.length - 1];
    expect(last.loading).toBe(false);
    expect(Object.keys(last.parts)).toEqual(['country', 'region', 'city', 'screen', 'browser', 'os']);
    expect(last.parts.region).toEqual({ state: 'failed' });
    expect((last.parts.country as { state: string }).state).toBe('ok');
    expect(panelFailure(last)).toBeNull(); // some figures exist: the failed part says so itself
  });
});
