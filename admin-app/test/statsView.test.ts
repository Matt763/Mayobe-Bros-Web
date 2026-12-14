import { describe, it, expect } from 'vitest';
import { STATS_VIEW_PREFIX, viewKey, STATS_TABS, PANELS, RANGE_CHOICES, tabsFor, readView, writeView, type StatsTab } from '../src/renderer/lib/statsView';
import { STATS_RANGES } from '../src/main/routes';

function mem(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}
const ALL = new Set<StatsTab>(STATS_TABS.map((t) => t.id));

describe('Stats tabs: only panels that exist, only what the server gives this role', () => {
  it('Overview, Real time, Posts, the six B6 panels, Google Search, Page speed and Data quality are built: owner and admin see them; a publisher sees Posts only (hidden, not disabled)', () => {
    const B6 = ['overview', 'realtime', 'posts', 'pages', 'sources', 'audience', 'engagement', 'google', 'speed', 'search', 'notfound', 'quality'];
    expect([...PANELS]).toEqual(B6);
    for (const role of ['owner', 'admin']) expect(tabsFor(role).map((t) => t.id)).toEqual(B6);
    expect(tabsFor('publisher').map((t) => t.id)).toEqual(['posts']);
  });
  it('a publisher gets the Posts tab only (the server refuses every other stats route)', () => {
    expect(tabsFor('publisher', ALL).map((t) => t.id)).toEqual(['posts']);
  });
  it('owner and admin get every built tab; an unknown role gets none', () => {
    expect(tabsFor('owner', ALL).map((t) => t.id)).toEqual(STATS_TABS.map((t) => t.id));
    expect(tabsFor('admin', ALL).map((t) => t.id)).toEqual(STATS_TABS.map((t) => t.id));
    expect(tabsFor('ghost', ALL)).toEqual([]);
    expect(tabsFor(null, ALL)).toEqual([]);
  });
  it('a built panel the role may not see stays hidden', () => {
    expect(tabsFor('publisher', new Set<StatsTab>(['overview', 'quality']))).toEqual([]);
  });
  it('no Earnings tab (Part C)', () => {
    expect(STATS_TABS.map((t) => t.id as string)).not.toContain('earnings');
  });
  it('the range choices are the server ranges, with words', () => {
    expect(RANGE_CHOICES.map((r) => r.id)).toEqual([...STATS_RANGES]);
    expect(RANGE_CHOICES.map((r) => r.label)).toEqual(['Today', 'Week', 'Month', 'Year', 'All time']);
  });
});

const KEY = viewKey(7);
describe('the remembered view: one key per person, mb-admin-stats-view-<userId>', () => {
  it('defaults to Week and the first tab when nothing is stored', () => {
    expect(STATS_VIEW_PREFIX).toBe('mb-admin-stats-view-');
    expect(KEY).toBe('mb-admin-stats-view-7');
    expect(readView(mem(), [], 7)).toEqual({ range: 'week', tab: null });
    expect(readView(mem(), tabsFor('owner', ALL), 7)).toEqual({ range: 'week', tab: 'overview' });
  });
  it('reads back what was written', () => {
    const s = mem();
    writeView({ range: 'year', tab: 'posts' }, s, 7);
    expect(JSON.parse(s.m.get(KEY) ?? '')).toEqual({ range: 'year', tab: 'posts' });
    expect(readView(s, tabsFor('owner', ALL), 7)).toEqual({ range: 'year', tab: 'posts' });
    expect([...s.m.keys()]).toEqual([KEY]);
  });
  it('each person has their own choice; the old shared key is not read; nobody signed in stores nothing', () => {
    const s = mem({ 'mb-admin-stats-view': JSON.stringify({ range: 'all', tab: 'realtime' }) });
    expect(readView(s, tabsFor('owner', ALL), 7)).toEqual({ range: 'week', tab: 'overview' });
    writeView({ range: 'year', tab: 'overview' }, s, 7);
    writeView({ range: 'today', tab: 'realtime' }, s, 9);
    expect(readView(s, tabsFor('owner', ALL), 7)).toEqual({ range: 'year', tab: 'overview' });
    expect(readView(s, tabsFor('owner', ALL), 9)).toEqual({ range: 'today', tab: 'realtime' });
    writeView({ range: 'month', tab: 'overview' }, s, null);
    writeView({ range: 'month', tab: 'overview' }, s, '../x');
    expect([...s.m.keys()].sort()).toEqual(['mb-admin-stats-view', 'mb-admin-stats-view-7', 'mb-admin-stats-view-9']);
    expect(readView(s, tabsFor('owner', ALL), null)).toEqual({ range: 'week', tab: 'overview' });
  });
  it('a stored tab this person cannot see falls back to their first tab', () => {
    const s = mem({ [KEY]: JSON.stringify({ range: 'month', tab: 'overview' }) });
    expect(readView(s, tabsFor('publisher', ALL), 7)).toEqual({ range: 'month', tab: 'posts' });
  });
  it('broken or hostile values are ignored', () => {
    for (const v of ['{', 'null', '[]', '"week"', JSON.stringify({ range: 'ip', tab: '../x' }), JSON.stringify({ range: 'since-publish' })]) {
      expect(readView(mem({ [KEY]: v }), tabsFor('owner', ALL), 7), v).toEqual({ range: 'week', tab: 'overview' });
    }
  });
  it('a storage that throws changes nothing', () => {
    const bad = { getItem: () => { throw new Error('off'); }, setItem: () => { throw new Error('off'); } };
    expect(readView(bad, [], 7)).toEqual({ range: 'week', tab: null });
    expect(() => writeView({ range: 'week', tab: null }, bad, 7)).not.toThrow();
  });
});
