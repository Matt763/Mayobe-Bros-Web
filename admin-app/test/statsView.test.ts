import { describe, it, expect } from 'vitest';
import { STATS_VIEW_KEY, STATS_TABS, PANELS, RANGE_CHOICES, tabsFor, readView, writeView, type StatsTab } from '../src/renderer/lib/statsView';
import { STATS_RANGES } from '../src/main/routes';

function mem(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}
const ALL = new Set<StatsTab>(STATS_TABS.map((t) => t.id));

describe('Stats tabs: only panels that exist, only what the server gives this role', () => {
  it('no panel is built yet: no tab for anybody', () => {
    expect(PANELS.size).toBe(0);
    for (const role of ['owner', 'admin', 'publisher']) expect(tabsFor(role)).toEqual([]);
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

describe('the remembered view: one key, mb-admin-stats-view', () => {
  it('defaults to Week and the first tab when nothing is stored', () => {
    expect(STATS_VIEW_KEY).toBe('mb-admin-stats-view');
    expect(readView(mem(), [])).toEqual({ range: 'week', tab: null });
    expect(readView(mem(), tabsFor('owner', ALL))).toEqual({ range: 'week', tab: 'overview' });
  });
  it('reads back what was written', () => {
    const s = mem();
    writeView({ range: 'year', tab: 'posts' }, s);
    expect(JSON.parse(s.m.get(STATS_VIEW_KEY) ?? '')).toEqual({ range: 'year', tab: 'posts' });
    expect(readView(s, tabsFor('owner', ALL))).toEqual({ range: 'year', tab: 'posts' });
    expect([...s.m.keys()]).toEqual([STATS_VIEW_KEY]);
  });
  it('a stored tab this person cannot see falls back to their first tab', () => {
    const s = mem({ [STATS_VIEW_KEY]: JSON.stringify({ range: 'month', tab: 'overview' }) });
    expect(readView(s, tabsFor('publisher', ALL))).toEqual({ range: 'month', tab: 'posts' });
  });
  it('broken or hostile values are ignored', () => {
    for (const v of ['{', 'null', '[]', '"week"', JSON.stringify({ range: 'ip', tab: '../x' }), JSON.stringify({ range: 'since-publish' })]) {
      expect(readView(mem({ [STATS_VIEW_KEY]: v }), tabsFor('owner', ALL)), v).toEqual({ range: 'week', tab: 'overview' });
    }
  });
  it('a storage that throws changes nothing', () => {
    const bad = { getItem: () => { throw new Error('off'); }, setItem: () => { throw new Error('off'); } };
    expect(readView(bad, [])).toEqual({ range: 'week', tab: null });
    expect(() => writeView({ range: 'week', tab: null }, bad)).not.toThrow();
  });
});
