// B5: the Posts tab of Stats and the per-post view: pure shaping (rules, rows, sentences) tested here.
import { describe, it, expect } from 'vitest';
import {
  POST_TABS, POST_REFUSED, NOT_ENOUGH, ageText, changeText, rankRow, emptyText, trendNote, canSeeStats, needsRange,
  firstLastSentence, postSourceRows, postMarks, engageCards, searchCard, postChart, postLoadOf, postFailure, postsRequest, POST_NOT_FOUND,
} from '../src/renderer/lib/statsPosts';

const TODAY = '2026-12-13';

describe('tabs: one rule line each, as the server defines them', () => {
  it('has the five tabs in order, each with a one-line rule', () => {
    expect(POST_TABS.map((t) => t.id)).toEqual(['best', 'weakest', 'rising', 'falling', 'none']);
    expect(POST_TABS.map((t) => t.label)).toEqual(['Best', 'Weakest', 'Rising', 'Falling', 'No readers in 30 days']);
    for (const t of POST_TABS) expect(t.rule.length).toBeGreaterThan(20);
    expect(POST_TABS[0].rule).toMatch(/most views/i);
    expect(POST_TABS[1].rule).toMatch(/older than 30 days/i);
    expect(POST_TABS[2].rule).toMatch(/at least 20 views/i);
    expect(POST_TABS[4].rule).toMatch(/no views in the last 30 days/i);
  });
  it('wording: no Sorry, Please, "!" after a word, "code"', () => {
    const all = [...POST_TABS.map((t) => t.rule + t.label), POST_REFUSED, NOT_ENOUGH].join(' ');
    expect(all).not.toMatch(/sorry|please|\w!|\bcode\b/i);
  });
  it('the refusal sentence is the one the owner asked for', () => {
    expect(POST_REFUSED).toBe("This post's numbers are for its author and the editors.");
  });
});

describe('ageText', () => {
  it('says published today, yesterday, N days ago, months and years', () => {
    expect(ageText(TODAY, TODAY)).toBe('published today');
    expect(ageText('2026-12-12', TODAY)).toBe('published yesterday');
    expect(ageText('2026-12-01', TODAY)).toBe('published 12 days ago');
    expect(ageText('2026-08-13', TODAY)).toBe('published 4 months ago');
    expect(ageText('2024-12-13', TODAY)).toBe('published 2 years ago');
  });
  it('no date is empty; a future date is "not published yet"', () => {
    expect(ageText(null, TODAY)).toBe('');
    expect(ageText('2026-12-20', TODAY)).toBe('not published yet');
  });
});

describe('changeText: the absolute change first, the percent only when the smaller side is 50 or more', () => {
  it('+48 views, from 12 to 60: no percent (smaller side 12)', () => {
    expect(changeText(60, 12)).toEqual({ main: '+48 views, from 12 to 60', pct: null });
  });
  it('a drop, singular and plural', () => {
    expect(changeText(50, 80)).toEqual({ main: '-30 views, from 80 to 50', pct: '-38%' });
    expect(changeText(21, 20).main).toBe('+1 view, from 20 to 21');
  });
  it('percent at exactly 50 on the smaller side, whole numbers', () => {
    expect(changeText(75, 50).pct).toBe('+50%');
    expect(changeText(74, 49).pct).toBeNull();
  });
});

const row = (o: Record<string, unknown> = {}) => ({
  slug: 'a', title: 'Alpha', path: '/post/a/', date: '2026-12-01', author: 'Sam', views: 120, viewsEst: 0, avgDailyVisitors: 3, reads: 5, comments: 0,
  spark: [1, 2, null, 4], sparkEst: [0, 0, null, 2], ...o,
});

describe('rankRow', () => {
  it('shows age, views and a sparkline with estimated days flagged and gaps kept', () => {
    const r = rankRow(row(), 'best', TODAY);
    expect(r.age).toBe('published 12 days ago');
    expect(r.views).toBe('120 counted views');
    expect(r.notEnough).toBe(false);
    expect(r.spark?.points).toEqual([1, 2, null, 4]);
    expect(r.spark?.est).toEqual([false, false, false, true]);
    expect(r.sparkText).toMatch(/last 30 complete days/i);
    expect(r.sparkText).toMatch(/1 day without figures/);
  });
  it('under 20 views: "Not enough data yet", no sparkline; 1 to 4 views say fewer than 5', () => {
    const r = rankRow(row({ views: 4 }), 'best', TODAY);
    expect(r.notEnough).toBe(true);
    expect(r.spark).toBeNull();
    expect(r.views).toBe('fewer than 5 counted views');
    expect(rankRow(row({ views: 19 }), 'weakest', TODAY).notEnough).toBe(true);
    expect(rankRow(row({ views: 20 }), 'weakest', TODAY).notEnough).toBe(false);
  });
  it('estimated views are named apart, never added', () => {
    const r = rankRow(row({ views: 30, viewsEst: 10 }), 'best', TODAY);
    expect(r.views).toBe('30 counted views');
    expect(r.estNote).toBe('Plus about 10 estimated views from a sample, not added to the number.');
  });
  it('rising and falling carry the change and the estimated mark', () => {
    const r = rankRow(row({ complete: { views: 60, viewsEst: 0 }, previous: { views: 12, viewsEst: 0 }, estimated: true }), 'rising', TODAY);
    expect(r.change).toEqual({ main: '+48 views, from 12 to 60', pct: null });
    expect(r.estimatedMark).toBe(true);
    const f = rankRow(row({ complete: { views: 10, viewsEst: 0 }, previous: { views: 70, viewsEst: 0 } }), 'falling', TODAY);
    expect(f.change?.main).toBe('-60 views, from 70 to 10');
    expect(f.change?.pct).toBeNull();
    expect(f.estimatedMark).toBe(false);
  });
  it('the no-readers tab says there were no views, and is not "not enough data"', () => {
    const r = rankRow(row({ views: 0, spark: [0, 0], sparkEst: [0, 0] }), 'none', TODAY);
    expect(r.views).toBe('No views in the last 30 days');
    expect(r.notEnough).toBe(false);
  });
});

describe('emptyText: an empty list says why', () => {
  it('no complete comparison (range today) is explained in words', () => {
    expect(emptyText('rising', { reason: 'no_complete_comparison' }, 'today')).toMatch(/whole day/i);
  });
  it('all time cannot be compared', () => {
    expect(needsRange('rising', 'all')).toBe(true);
    expect(needsRange('falling', 'all')).toBe(true);
    expect(needsRange('best', 'all')).toBe(false);
    expect(emptyText('falling', null, 'all')).toMatch(/Week, Month or Year/);
  });
  it('each tab has its own plain empty line', () => {
    expect(emptyText('best', {}, 'week')).toMatch(/no post has/i);
    expect(emptyText('weakest', {}, 'week')).toMatch(/30 days/);
    expect(emptyText('rising', {}, 'week')).toMatch(/20 views/);
    expect(emptyText('none', {}, 'week')).toMatch(/every post/i);
  });
  it('trendNote names gaps and estimated days in the comparison windows', () => {
    expect(trendNote({ compareWindow: { complete: { gaps: [], estimated: [] }, previous: { gaps: [], estimated: [] } } })).toBeNull();
    expect(trendNote({ compareWindow: { complete: { gaps: ['2026-12-10'], estimated: [] }, previous: { gaps: [], estimated: [] } } })).toMatch(/50 exact views/);
    expect(trendNote({ compareWindow: { complete: { gaps: [], estimated: [{ day: 'x', hours: [1], rate: 4 }] }, previous: { gaps: [], estimated: [] } } })).toMatch(/50 exact views/);
    expect(trendNote(null)).toBeNull();
  });
});

describe('canSeeStats: the Stats row action', () => {
  const live = { author: 'Sam', status: 'live' as const };
  it('owner and admin: every published row', () => {
    expect(canSeeStats('owner', { author: 'Zed', status: 'live' }, 'Sam')).toBe(true);
    expect(canSeeStats('admin', { author: 'Zed', status: 'live+draft' }, 'Sam')).toBe(true);
  });
  it('publisher: only their own rows', () => {
    expect(canSeeStats('publisher', live, 'Sam')).toBe(true);
    expect(canSeeStats('publisher', { author: 'Zed', status: 'live' }, 'Sam')).toBe(false);
    expect(canSeeStats('publisher', { author: null, status: 'live' }, 'Sam')).toBe(false);
    expect(canSeeStats('publisher', live, '')).toBe(false);
  });
  it('a draft has no numbers; nobody signed in sees none', () => {
    expect(canSeeStats('owner', { author: 'Sam', status: 'draft' }, 'Sam')).toBe(false);
    expect(canSeeStats(null, live, 'Sam')).toBe(false);
  });
});

// ---------- the per-post answer ----------
const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => new Date(Date.parse(from + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
function answer(over: Record<string, unknown> = {}) {
  const ds = days('2026-11-20', 24); // 20 Nov .. 13 Dec (today)
  return {
    source: 'counter', range: { from: '2026-11-20', to: TODAY }, estimated: [], gaps: [], states: [], partial: false,
    since: '2026-11-01', post: { slug: 'a', title: 'Alpha', path: '/post/a/', date: '2026-11-20' },
    cards: { views: 500, viewsEst: 0, avgDailyVisitors: 12, visitorsAtLeast: false },
    series: ds.map((d, i) => ({ day: d, views: i < 7 ? 20 : i >= 16 && i < 23 ? 5 : 1, viewsEst: 0 })),
    sources: [{ channel: 'google', views: 300 }, { channel: '', views: 120 }, { channel: 'whatsapp', views: 3 }],
    engage: { reads: 40, comments: 2, reactions: 9 }, search: null,
    sourceOf: { series: 'counter', cards: 'counter', sources: 'counter', engage: 'engage', search: 'search-console' },
    ...over,
  };
}

describe('firstLastSentence', () => {
  it('first 7 days against the last 7 complete days, in words, counted views only', () => {
    expect(firstLastSentence(answer(), TODAY)).toBe('In its first 7 days this post had 140 counted views. In the last 7 complete days it had 35.');
  });
  it('a post under 14 days old does not compare overlapping weeks', () => {
    const a = answer({ post: { slug: 'a', title: 'A', path: '/p', date: '2026-12-05' }, series: days('2026-12-05', 9).map((d) => ({ day: d, views: 3, viewsEst: 0 })), range: { from: '2026-12-05', to: TODAY } });
    expect(firstLastSentence(a, TODAY)).toMatch(/under 14 days old/);
  });
  it('a gap day in either window means no comparison, never a smaller sum', () => {
    const a = answer({ gaps: ['2026-11-22'], series: answer().series.filter((s) => s.day !== '2026-11-22') });
    expect(firstLastSentence(a, TODAY)).toMatch(/no figures yet/);
    expect(firstLastSentence(a, TODAY)).not.toMatch(/counted views\./);
  });
  it('a small count says fewer than 5', () => {
    const a = answer({ series: answer().series.map((s, i) => ({ ...s, views: i === 0 ? 3 : 0 })) });
    expect(firstLastSentence(a, TODAY)).toBe('In its first 7 days this post had fewer than 5 counted views. In the last 7 complete days it had 0.');
  });
  it('a series that does not reach back to the publishing day cannot be compared (clamped range)', () => {
    const a = answer({ series: answer().series.slice(5), range: { from: '2026-11-25', to: TODAY } });
    expect(firstLastSentence(a, TODAY)).toMatch(/no figures yet|does not reach/i);
  });
  it('sampled hours in a window are named apart', () => {
    const a = answer({ estimated: [{ day: '2026-11-21', hours: [14], rate: 4 }] });
    expect(firstLastSentence(a, TODAY)).toMatch(/sampled/i);
  });
});

describe('postSourceRows: top 5, whole-percent shares, counted exact views only', () => {
  it('rows with named channels, share of the counted views, fewer than 5 for tiny counts', () => {
    const r = postSourceRows(answer());
    expect(r.map((x) => x.label)).toEqual(['google', '(direct or not known)', 'whatsapp']);
    expect(r[0].display).toBe('300 (60%)');
    expect(r[1].display).toBe('120 (24%)');
    expect(r[2].display).toBe('fewer than 5');
    expect(r[0].key).not.toBe(r[1].key);
  });
  it('at most 5 rows; no sources is an empty list', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ channel: `c${i}`, views: 10 }));
    expect(postSourceRows(answer({ sources: many }))).toHaveLength(5);
    expect(postSourceRows(answer({ sources: [] }))).toEqual([]);
    expect(postSourceRows(null)).toEqual([]);
  });
});

describe('postMarks: the published day is day 0', () => {
  it('a diamond on the publishing day titled Published, plus outage days', () => {
    const a = answer({ states: [{ day: '2026-11-25', state: 'not_counted' }] });
    const m = postMarks(a, postChart(a, TODAY).days);
    expect(m.publish).toEqual([{ i: 0, day: '2026-11-20', titles: ['Published'] }]);
    expect(m.outage).toHaveLength(1);
  });
  it('no marker when the chart starts after the publishing day', () => {
    const a = answer({ range: { from: '2026-11-25', to: TODAY } });
    expect(postMarks(a, days('2026-11-25', 19)).publish).toEqual([]);
  });
});

describe('postChart', () => {
  it('draws today so far dotted and keeps estimated days', () => {
    const c = postChart(answer({ estimated: [{ day: '2026-11-21', hours: [14], rate: 4 }] }), TODAY);
    expect(c.partialDays).toEqual([TODAY]);
    expect(c.estimatedDays).toEqual(['2026-11-21']);
    expect(c.days[0]).toBe('2026-11-20');
  });
  it('a range that ended before today has no dotted day', () => {
    expect(postChart(answer({ range: { from: '2026-11-20', to: '2026-12-01' } }), TODAY).partialDays).toEqual([]);
  });
});

describe('engageCards and searchCard', () => {
  it('reads and comments from the engage source, each named', () => {
    const c = engageCards(answer());
    expect(c.map((x) => x.label)).toEqual(['Engaged reads', 'Comments']);
    expect(c.map((x) => x.value)).toEqual(['40', '2']);
    expect(c[0].note).toMatch(/UTC/);
  });
  it('a missing engage figure is "Not collected yet.", never 0', () => {
    expect(engageCards(answer({ engage: null })).map((x) => x.value)).toEqual(['Not collected yet.', 'Not collected yet.']);
  });
  it('Search Console shows only when connected, never invented', () => {
    expect(searchCard(answer())).toBeNull();
    expect(searchCard(answer({ search: { clicks: 12, impressions: 900 } }))).toEqual({ clicks: '12', impressions: '900', source: 'Google Search Console' });
    expect(searchCard(answer({ search: { clicks: 'x' } }))).toBeNull();
  });
});

describe('what a request came back as', () => {
  it('another author is a refusal with the approved words and no retry', () => {
    const l = postLoadOf({ ok: false, status: 403, error: 'stats_forbidden' });
    expect(l.state).toBe('refused');
    expect(postFailure(l)).toEqual({ text: POST_REFUSED, retry: false });
  });
  it('404 is "not found", a network failure is retryable, data is no failure', () => {
    expect(postFailure(postLoadOf({ ok: false, status: 404, error: 'not_found' }))).toEqual({ text: POST_NOT_FOUND, retry: false });
    expect(postFailure(postLoadOf({ ok: false, status: 0, error: 'network' }))).toEqual({ text: 'Could not load this.', retry: true });
    expect(postFailure(postLoadOf({ ok: true, data: {} }))).toBeNull();
    expect(postFailure(null)).toBeNull();
  });
  it('Rising and Falling on All time ask nothing', () => {
    expect(postsRequest('rising', 'all')).toBeNull();
    expect(postsRequest('best', 'all')).toEqual({ range: 'all', sort: 'best' });
    expect(postsRequest('falling', 'month')).toEqual({ range: 'month', sort: 'falling' });
  });
});
