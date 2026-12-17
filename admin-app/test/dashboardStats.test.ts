// B7: the Dashboard's site figures. Cards show only for a source that exists (stats.quality says the counter is
// connected), carry the source, never a percent, never an invented zero, and a late answer never replaces a newer one.
import { describe, it, expect } from 'vitest';
import { render } from 'svelte/server';
import { dashboardCards, counterConnected, createDashboardStats, type StatsSet } from '../src/renderer/lib/dashboardStats';
import { loadedOf } from '../src/renderer/lib/stats';
import { OPT_OUT_URL, OPT_OUT_LINE } from '../src/renderer/lib/optOut';
import { allowExternal, externalHosts } from '../src/main/window';
import StatCard from '../src/renderer/ui/StatCard.svelte';

const ok = (data: Record<string, unknown>) => ({ state: 'ok' as const, data });
const quality = (connected: boolean) => ok({ sources: [{ id: 'counter', connected, lastSync: null, lastError: null }, { id: 'engage', connected: true, lastSync: null, lastError: null }] });
const days7 = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
const week = (over: Record<string, unknown> = {}) => ok({
  source: 'counter', range: { from: '2026-12-07', to: '2026-12-13' }, estimated: [], gaps: [], states: [], partial: false,
  cards: { views: 700, viewsEst: 0, avgDailyVisitors: 41, visitorsAtLeast: false },
  series: days7.map((day, i) => ({ day, views: 100 + i, viewsEst: 0 })),
  visitorsSeries: days7.map((day, i) => ({ day, dailyVisitors: 30 + i, atLeast: false })),
  today: { views: 106, viewsEst: 0, until: '14:05' }, previous: null, complete: null, ...over,
});
const today = (over: Record<string, unknown> = {}) => ok({
  source: 'counter', range: { from: '2026-12-13', to: '2026-12-13' }, estimated: [], gaps: [], states: [], partial: false,
  cards: { views: 106, viewsEst: 0, avgDailyVisitors: 20, visitorsAtLeast: false },
  series: [{ day: '2026-12-13', views: 106, viewsEst: 0 }], today: { views: 106, viewsEst: 0, until: '14:05' }, ...over,
});
const posts = (over: Record<string, unknown> = {}) => ok({
  source: 'counter', range: { from: '2026-12-07', to: '2026-12-13' }, estimated: [], gaps: [], states: [], partial: false,
  rows: [{ slug: 'a', views: 30, viewsEst: 0 }, { slug: 'b', views: 12, viewsEst: 0 }], truncated: false, ...over,
});
const set = (over: Partial<StatsSet> = {}): StatsSet => ({ quality: quality(true), today: today(), week: week(), posts: null, ...over });

describe('which cards show', () => {
  it('owner and admin: none until the counter is connected', () => {
    expect(dashboardCards('owner', set({ quality: quality(false) })).cards).toEqual([]);
    expect(dashboardCards('admin', set({ quality: null })).cards).toEqual([]);
    expect(dashboardCards('owner', set({ quality: { state: 'failed' } })).cards).toEqual([]);
    expect(dashboardCards('owner', set({ quality: { state: 'refused' } })).cards).toEqual([]);
  });
  it('owner and admin: two cards with the source, once the counter is connected', () => {
    for (const role of ['owner', 'admin']) {
      const c = dashboardCards(role, set()).cards;
      expect(c.map((x) => x.label)).toEqual(['Views today (so far)', 'Average daily visitors (7 days)']);
      expect(c.every((x) => x.source === 'our counter')).toBe(true);
    }
    expect(counterConnected(quality(true))).toBe(true);
    expect(counterConnected(quality(false))).toBe(false);
    expect(counterConnected(null)).toBe(false);
  });
  it('a publisher sees only the card for their own posts, and nothing site-wide', () => {
    const c = dashboardCards('publisher', set({ quality: null, today: null, week: null, posts: posts() })).cards;
    expect(c.map((x) => x.label)).toEqual(['Views of my posts (7 days)']);
    expect(c[0].value).toBe('42');
    expect(c[0].source).toBe('our counter');
    expect(dashboardCards('publisher', set({ posts: posts() })).cards.map((x) => x.label)).toEqual(['Views of my posts (7 days)']);
  });
  it('an unknown role gets nothing', () => {
    expect(dashboardCards('ghost', set()).cards).toEqual([]);
  });
});

describe('what a card says', () => {
  it('Views today says so far and until when on the card, and in its tooltip that it is not compared with a full day; no percent', () => {
    const c = dashboardCards('owner', set()).cards[0];
    expect(c.value).toBe('106');
    expect(c.notes.join(' ')).toContain('so far, until 14:05');
    expect(c.notes.join(' ')).not.toContain('Dar es Salaam');
    expect(c.explain).toContain('not compared with a full day');
    expect(c.explain).toContain('Dar es Salaam time');
    expect(JSON.stringify(c)).not.toMatch(/%|vs previous/);
  });
  it('has a sparkline of the week with today dotted, and a text alternative that is not colour alone', () => {
    const c = dashboardCards('owner', set()).cards[0];
    expect(c.spark?.points).toHaveLength(7);
    expect(c.spark?.partial.at(-1)).toBe(true);
    expect(c.sparkText).toContain('Views per day');
    expect(c.sparkText).toContain('Mon 7 Dec 100');
    expect(c.sparkText).toContain('Sun 13 Dec 106 so far');
  });
  it('a gap day in the sparkline is a gap and said so, never 0', () => {
    const w = week({ gaps: ['2026-12-09'], series: days7.filter((d) => d !== '2026-12-09').map((day, i) => ({ day, views: 100 + i, viewsEst: 0 })) });
    const c = dashboardCards('owner', set({ week: w })).cards[0];
    expect(c.spark?.points[2]).toBeNull();
    expect(c.sparkText).toContain('Wed 9 Dec no figures yet');
  });
  it('Average daily visitors says at least, includes today so far, and has no percent', () => {
    const c = dashboardCards('owner', set()).cards[1];
    expect(c.value).toBe('at least 41');
    expect(c.explain).toContain('today so far is included');
    expect(c.spark?.points).toHaveLength(7);
    expect(JSON.stringify(c)).not.toMatch(/%|vs previous/);
  });
  it('estimated hours are named apart, never added', () => {
    const est = [{ day: '2026-12-12', hours: [14, 15], rate: 4 }];
    const c = dashboardCards('owner', set({ today: today({ estimated: [{ day: '2026-12-13', hours: [9], rate: 2 }], cards: { views: 50, viewsEst: 20 } }), week: week({ estimated: est }) })).cards;
    expect(c[0].notes.join(' ')).toContain('Plus about 20 views');
    expect(c[1].notes.join(' ')).toContain('Not in this figure');
  });
  it('a card whose answer failed shows no figure and no invented zero; refusal has no retry', () => {
    const f = dashboardCards('owner', set({ today: { state: 'failed' }, week: { state: 'failed' } })).cards;
    expect(f[0].value).toBe('Could not load this.');
    expect(f[0].retry).toBe(true);
    expect(f[1].value).toBe('Could not load this.');
    expect(f[0].spark).toBeNull();
    const r = dashboardCards('owner', set({ today: { state: 'refused' }, week: { state: 'refused' } })).cards;
    expect(r[0].value).toBe('Your role cannot see these figures.');
    expect(r[0].retry).toBe(false);
  });
  it('the sparkline is left out (no figure) when only the week failed, but the number stays', () => {
    const c = dashboardCards('owner', set({ week: { state: 'failed' } })).cards;
    expect(c[0].value).toBe('106');
    expect(c[0].spark).toBeNull();
  });
  it('nothing collected says Not collected yet, not 0', () => {
    const t = today({ series: [], cards: { views: null } });
    expect(dashboardCards('owner', set({ today: t })).cards[0].value).toBe('Not collected yet.');
  });
  it('a card still loading shows no figure at all', () => {
    const c = dashboardCards('owner', set({ today: null, week: null })).cards;
    expect(c.map((x) => x.value)).toEqual(['', '']);
    expect(c.every((x) => x.loading)).toBe(true);
  });
  it('the own-posts card adds counted views only; a cut list says at least; gaps and estimated are named', () => {
    const p = posts({ truncated: true, gaps: ['2026-12-09'], estimated: [{ day: '2026-12-10', hours: [8], rate: 2 }], rows: [{ slug: 'a', views: 30, viewsEst: 7 }] });
    const c = dashboardCards('publisher', set({ posts: p })).cards[0];
    expect(c.value).toBe('at least 30');
    expect(c.notes.join(' ')).toContain('The list is cut at 200 posts, so only those are counted.');
    expect(c.notes.join(' ')).toContain('1 day has no figures yet');
    expect(c.notes.join(' ')).toContain('Plus about 7 views');
  });
  it('a list that is not cut has no such note', () => {
    expect(dashboardCards('publisher', set({ posts: posts() })).cards[0].notes.join(' ')).not.toContain('cut at 200');
  });
  it('the own-posts card with no figures at all for the range says Not collected yet', () => {
    const p = posts({ rows: [], gaps: days7 });
    expect(dashboardCards('publisher', set({ posts: p })).cards[0].value).toBe('Not collected yet.');
    expect(dashboardCards('publisher', set({ posts: { state: 'failed' } })).cards[0].value).toBe('Could not load this.');
  });
});

describe('the StatCard', () => {
  it('shows the figure and its notes, keeps the source in the tooltip and for a screen reader (no Source line), and a text alternative for the week', () => {
    const out = (render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string })(StatCard, {
      props: { label: 'Views today (so far)', value: '106', source: 'Counted by our counter', notes: ['Counted so far, until 14:05.'], sparkText: 'Views per day: Mon 7 Dec 100.', title: 'Dar es Salaam time.' },
    }).body;
    expect(out).toContain('Counted so far, until 14:05.');
    expect(out).toContain('Views per day: Mon 7 Dec 100.');
    expect(out).toContain('title="Dar es Salaam time."');
    expect(out).toContain('Counted by our counter');
    expect(out).not.toContain('Source:');
    expect(out).not.toContain('<svg');
  });
});

describe('loading (stale answers, order)', () => {
  const deferred = () => {
    let res!: (v: unknown) => void;
    const p = new Promise((r) => (res = r));
    return { p, res };
  };
  it('owner: asks quality first and the figures only when the counter is connected', async () => {
    const calls: string[] = [];
    const ctl = createDashboardStats({
      user: () => 1,
      call: async (route, args) => {
        calls.push(`${route}:${JSON.stringify(args)}`);
        if (route === 'stats.quality') return { ok: true, data: quality(false).data };
        return { ok: true, data: {} };
      },
    });
    let last: StatsSet | null = null;
    await ctl.load('owner', (s) => (last = s));
    expect(calls).toEqual(['stats.quality:{"range":"week"}']);
    expect(dashboardCards('owner', last!).cards).toEqual([]);
  });
  it('owner connected: today and week, in the asked ranges; a publisher asks posts only', async () => {
    const calls: string[] = [];
    const call = async (route: string, args: unknown) => {
      calls.push(`${route}:${JSON.stringify(args)}`);
      return { ok: true as const, data: route === 'stats.quality' ? quality(true).data : {} };
    };
    await createDashboardStats({ user: () => 1, call }).load('admin', () => {});
    expect(calls.sort()).toEqual(['stats.overview:{"range":"today"}', 'stats.overview:{"range":"week"}', 'stats.quality:{"range":"week"}']);
    calls.length = 0;
    await createDashboardStats({ user: () => 2, call }).load('publisher', () => {});
    expect(calls).toEqual(['stats.posts:{"range":"week","sort":"best"}']);
  });
  it('a late answer from an earlier load never replaces a newer one', async () => {
    const first = deferred();
    let n = 0;
    const ctl = createDashboardStats({
      user: () => 1,
      call: async (route) => {
        if (route === 'stats.quality') {
          n += 1;
          const mine = n;
          if (mine === 1) await first.p;
          return { ok: true, data: quality(mine === 1).data };
        }
        return { ok: true, data: {} };
      },
    });
    const seen: StatsSet[] = [];
    const a = ctl.load('owner', (s) => seen.push(s));
    await ctl.load('owner', (s) => seen.push(s)); // the newer load finishes first: counter NOT connected
    const afterNewer = seen.length;
    first.res(undefined);
    await a;
    expect(seen.length).toBe(afterNewer); // the old answer was dropped
    expect(counterConnected(seen.at(-1)!.quality)).toBe(false);
  });
  it('a different person signing in drops the answer', async () => {
    let user = 1;
    const ctl = createDashboardStats({ user: () => user, call: async () => { user = 2; return { ok: true, data: quality(true).data }; } });
    const seen: StatsSet[] = [];
    await ctl.load('owner', (s) => seen.push(s));
    expect(seen.filter((s) => s.quality?.state === 'ok')).toHaveLength(0);
  });
  it('a failed quality call is kept as failed (no cards, no figure)', async () => {
    const ctl = createDashboardStats({ user: () => 1, call: async () => ({ ok: false as const, status: 503, error: 'x' }) });
    let last: StatsSet | null = null;
    await ctl.load('owner', (s) => (last = s));
    expect(loadedOf({ ok: false, status: 503, error: 'x' }).state).toBe('failed');
    expect(last!.quality).toEqual({ state: 'failed' });
    expect(dashboardCards('owner', last!).cards).toEqual([]);
  });
});

describe("Don't count my visits", () => {
  it('opens exactly the privacy page section, through the allow-list for the system browser', () => {
    expect(OPT_OUT_URL).toBe('https://mayobebros.com/privacy-policy/#stats-off');
    expect(allowExternal(OPT_OUT_URL, 10, externalHosts())).toBe('https://mayobebros.com/privacy-policy/#stats-off');
    expect(OPT_OUT_LINE).toBe('Do this once in every browser you use to read the site.');
  });
});
