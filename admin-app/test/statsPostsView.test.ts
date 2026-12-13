// B5: the rendered Posts rows and the per-post view (server-side render of the presentational components).
import { describe, it, expect } from 'vitest';
import { render } from 'svelte/server';
import PostRankList from '../src/renderer/screens/stats/PostRankList.svelte';
import PostStatsView from '../src/renderer/screens/stats/PostStatsView.svelte';

const ssr = render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
const html = (c: unknown, props: Record<string, unknown>) => ssr(c, { props }).body;
const TODAY = '2026-12-13';
const text = (h: string) => h.replace(/<!--.*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const row = (o: Record<string, unknown> = {}) => ({
  slug: 'a', title: 'Alpha', path: '/post/a/', date: '2026-12-01', author: 'Sam', views: 120, viewsEst: 0, avgDailyVisitors: 3, reads: 5, comments: 0,
  spark: [1, 2, 3, 4], sparkEst: [0, 0, 0, 0], ...o,
});

describe('PostRankList', () => {
  it('a row shows title, age, counted views and a sparkline with its text', () => {
    const h = html(PostRankList, { rows: [row()], sort: 'best', today: TODAY });
    const t = text(h);
    expect(t).toContain('Alpha');
    expect(t).toContain('published 12 days ago');
    expect(t).toContain('120 counted views');
    expect(h).toContain('data-testid="rank-spark"');
    expect(h).toContain('data-testid="sparkline"');
    expect(t).toContain('Last 30 complete days: 10 counted views.');
    expect(h).not.toContain('rank-few');
  });
  it('under 20 views says "Not enough data yet" and still draws the sparkline', () => {
    const h = html(PostRankList, { rows: [row({ views: 7 })], sort: 'weakest', today: TODAY });
    expect(text(h)).toContain('Not enough data yet');
    expect(h).toContain('rank-spark');
  });
  it('rising row: the absolute change first, the percent only from 50 on the smaller side', () => {
    const small = html(PostRankList, { rows: [row({ complete: { views: 60, viewsEst: 0 }, previous: { views: 12, viewsEst: 0 } })], sort: 'rising', today: TODAY });
    expect(text(small)).toContain('+48 views, from 12 to 60');
    expect(text(small)).not.toContain('%');
    const big = html(PostRankList, { rows: [row({ complete: { views: 150, viewsEst: 0 }, previous: { views: 100, viewsEst: 0 } })], sort: 'rising', today: TODAY });
    expect(text(big)).toContain('+50 views, from 100 to 150 (+50%)');
  });
  it('a falling row from 100 to 5 shows its drop and its sparkline, never "Not enough data yet"', () => {
    const h = html(PostRankList, { rows: [row({ views: 5, complete: { views: 5, viewsEst: 0 }, previous: { views: 100, viewsEst: 0 } })], sort: 'falling', today: TODAY });
    expect(text(h)).toContain('-95 views, from 100 to 5');
    expect(h).not.toContain('rank-few');
    expect(h).toContain('rank-spark');
  });
  it('an estimated comparison is marked "estimated"', () => {
    const h = html(PostRankList, { rows: [row({ complete: { views: 80, viewsEst: 0 }, previous: { views: 60, viewsEst: 0 }, estimated: true })], sort: 'rising', today: TODAY });
    expect(h).toContain('rank-estimated');
  });
  it('the title is a button only when the viewer may open the numbers', () => {
    expect(html(PostRankList, { rows: [row()], sort: 'best', today: TODAY, onopen: () => {} })).toContain('<button');
    expect(html(PostRankList, { rows: [row()], sort: 'best', today: TODAY })).not.toContain('<button');
  });
  it('an empty list renders no rows', () => {
    expect(html(PostRankList, { rows: [], sort: 'best', today: TODAY })).not.toContain('rank-row');
  });
});

const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => new Date(Date.parse(from + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
function answer(over: Record<string, unknown> = {}) {
  return {
    source: 'counter', range: { from: '2026-11-20', to: TODAY }, estimated: [], gaps: [], states: [], partial: false,
    since: '2026-11-01', post: { slug: 'a', title: 'Alpha', path: '/post/a/', date: '2026-11-20' },
    cards: { views: 500, viewsEst: 0, avgDailyVisitors: 12, visitorsAtLeast: false },
    series: days('2026-11-20', 24).map((d, i) => ({ day: d, views: i < 7 ? 20 : i >= 16 && i < 23 ? 5 : 1, viewsEst: 0 })),
    sources: [{ channel: 'google', views: 300 }, { channel: '', views: 120 }],
    engage: { reads: 40, comments: 2, reactions: 9 }, search: null,
    sourceOf: { series: 'counter', cards: 'counter', sources: 'counter', engage: 'engage', search: 'search-console' },
    ...over,
  };
}

describe('PostStatsView', () => {
  it('shows the post, its source on every number, the first-7 against last-7 sentence and the top sources', () => {
    const h = html(PostStatsView, { answer: answer(), today: TODAY });
    const t = text(h);
    expect(t).toContain('Alpha');
    expect(t).toContain('Published 20 November 2026');
    expect(t).toContain('500');
    expect(t).toContain('In its first 7 days this post had 140 counted views. In the last 7 complete days it had 35.');
    expect(t).toContain('300 (60%)');
    expect(t).toContain('(direct or not known)');
    expect((t.match(/Source:/g) ?? []).length).toBeGreaterThanOrEqual(5);
    expect(t).toContain('Days: Dar es Salaam time (UTC+3)');
  });
  it('engagement is its own cards with its own source, never added to the views', () => {
    const h = html(PostStatsView, { answer: answer(), today: TODAY });
    const engage = h.split('data-testid="post-card-engage"').length - 1;
    expect(engage).toBe(2);
    expect(text(h)).toContain('Source: reads count');
    expect(text(h)).toContain('Counted per UTC day');
  });
  it('the chart has a text alternative (aria-label) and the publishing diamond is named', () => {
    const h = html(PostStatsView, { answer: answer(), today: TODAY });
    expect(h).toMatch(/aria-label="[^"]*Published/);
  });
  it('Search Console card only when connected, with its own source', () => {
    expect(html(PostStatsView, { answer: answer(), today: TODAY })).not.toContain('post-card-search');
    const h = html(PostStatsView, { answer: answer({ search: { clicks: 12, impressions: 900 } }), today: TODAY });
    expect(h).toContain('post-card-search');
    expect(text(h)).toContain('Source: Google Search Console');
  });
  it('a post older than the counter is labelled "since counting began" with the day, and the diamond sentence goes', () => {
    const late = answer({ since: '2026-11-25', series: answer().series.slice(5), range: { from: '2026-11-25', to: TODAY } });
    const t = text(html(PostStatsView, { answer: late, today: TODAY }));
    expect(t).toContain('Views since counting began');
    expect(t).toContain('Counting began on 25 November 2026; views before that day were not counted.');
    expect(t).not.toContain('Views since it was published');
    expect(t).not.toContain('The diamond marks');
    expect(t).not.toContain('no figures yet');
  });
  it('a clamped answer says what range it really shows', () => {
    const h = html(PostStatsView, { answer: answer({ clamped: { from: '2026-11-20', to: TODAY, asked: 'year', reason: 'rows_budget' } }), today: TODAY });
    expect(text(h)).toContain('the server shortened');
  });
  it('wording rules hold on the whole rendered view', () => {
    const t = text(html(PostStatsView, { answer: answer(), today: TODAY }));
    expect(t).not.toMatch(/sorry|please|\w!|\bcode\b/i);
  });
});
