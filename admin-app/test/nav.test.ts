import { describe, it, expect } from 'vitest';
import { navFor, BUILT } from '../src/renderer/shell/nav';
import { mayOpen, PAGES, DEFAULT_PAGE, type Page } from '../src/renderer/lib/pages';
import type { Me } from '../src/renderer/lib/forms';

// Ruling (progress.md): navFor lists only pages whose screen exists (BUILT). The full owner order is tested with every
// page counted as built, so the list grows task by task without changing these tests.
const setup = { password: true, totp: true, totpRequired: true, recoveryAcked: true, profile: true };
const person = (role: string): Me => ({ id: 1, email: 'a@x.co', name: 'A', role, setup, profile: null });
const owner = person('owner');
const admin = person('admin');
const publisher = person('publisher');
const ALL = new Set<Page>(PAGES);

const ids = (m: Me, built?: ReadonlySet<Page>) => navFor(m, built).flatMap((s) => s.items.map((i) => i.id));
const labels = (m: Me, built?: ReadonlySet<Page>) => navFor(m, built).flatMap((s) => s.items.map((i) => i.label));

describe('who may open which page', () => {
  it('owner: every page', () => {
    for (const p of PAGES) expect(mayOpen(owner, p), p).toBe(true);
  });
  it('admin: all but Team, Activity and Settings', () => {
    expect(mayOpen(admin, 'team')).toBe(false);
    expect(mayOpen(admin, 'activity')).toBe(false);
    expect(mayOpen(admin, 'settings')).toBe(false);
    expect(mayOpen(admin, 'readiness')).toBe(true);
    expect(mayOpen(admin, 'posts')).toBe(true);
  });
  it('publisher: all but Team, Activity, Settings and AdSense readiness', () => {
    for (const p of ['team', 'activity', 'settings', 'readiness'] as Page[]) expect(mayOpen(publisher, p), p).toBe(false);
    for (const p of ['dashboard', 'posts', 'stats', 'calendar', 'quality', 'account', 'profile'] as Page[]) expect(mayOpen(publisher, p), p).toBe(true);
  });
  it('nobody signed in: nothing; an unknown role: none of the gated pages', () => {
    expect(mayOpen(null, 'posts')).toBe(false);
    expect(mayOpen(person('ghost'), 'team')).toBe(false);
    expect(mayOpen(person('ghost'), 'readiness')).toBe(false);
  });
  it('Posts stays the first screen until the Dashboard screen exists', () => {
    expect(DEFAULT_PAGE).toBe(BUILT.has('dashboard') ? 'dashboard' : 'posts');
  });
});

describe('navFor: the menu', () => {
  it('owner, every screen built: exactly the old panel order', () => {
    expect(labels(owner, ALL)).toEqual(['Dashboard', 'Posts', 'Website', 'Pages', 'Comments', 'Stats', 'Quality', 'AdSense readiness', 'Calendar', 'Team', 'Activity', 'Settings', 'Account & Security', 'Author profile']);
    expect(navFor(owner, ALL).map((s) => s.label)).toEqual(['Main', 'Content', 'Insight', 'Configuration', 'Account']);
  });
  it('publisher: no Team, Activity or readiness, and no empty section', () => {
    const n = navFor(publisher, ALL);
    const got = ids(publisher, ALL);
    for (const p of ['team', 'activity', 'settings', 'readiness']) expect(got).not.toContain(p);
    expect(n.map((s) => s.label)).not.toContain('Configuration');
    for (const s of n) expect(s.items.length).toBeGreaterThan(0);
  });
  it('admin: readiness yes, Configuration gone', () => {
    expect(ids(admin, ALL)).toContain('readiness');
    expect(navFor(admin, ALL).map((s) => s.label)).not.toContain('Configuration');
  });
  it('only screens that exist are listed, in the same order, with no empty section', () => {
    const full = ids(owner, ALL);
    expect(ids(owner)).toEqual(full.filter((p) => BUILT.has(p)));
    for (const s of navFor(owner)) expect(s.items.length).toBeGreaterThan(0);
    expect(ids(publisher)).toEqual(ids(publisher, ALL).filter((p) => BUILT.has(p)));
  });
  it('every item has an icon and every page has an item', () => {
    const items = navFor(owner, ALL).flatMap((s) => s.items);
    expect(items.map((i) => i.id).sort()).toEqual([...PAGES].sort());
    for (const i of items) expect(i.icon).toBeTruthy();
  });
  it('Stats: built, first in Insight for owner, admin and publisher, with the chart-line icon', () => {
    expect(BUILT.has('stats')).toBe(true);
    for (const m of [owner, admin, publisher]) {
      const insight = navFor(m).find((s) => s.label === 'Insight');
      expect(insight?.items[0], m.role).toMatchObject({ id: 'stats', label: 'Stats', icon: 'chart-line' });
    }
  });
});
