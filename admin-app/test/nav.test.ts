import type { SiteInfo } from '../src/renderer/lib/sites';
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
    expect(labels(owner, ALL)).toEqual(['Dashboard', 'Share app', 'Posts', 'Website', 'Pages', 'Comments', 'Stats', 'Quality', 'AdSense readiness', 'Calendar', 'Team', 'Activity', 'Settings', 'Account & Security', 'Author profile']);
    expect(navFor(owner, ALL).map((s) => s.label)).toEqual(['Main', 'Content', 'Insight', 'Configuration', 'Account']);
  });
  it('publisher: no Team, Activity or readiness, and no empty section', () => {
    const n = navFor(publisher, ALL);
    const got = ids(publisher, ALL);
    for (const p of ['team', 'activity', 'settings', 'readiness', 'subscribers', 'necta', 'ads']) expect(got).not.toContain(p);
    expect(n.map((s) => s.label)).not.toContain('Configuration');
    for (const s of n) expect(s.items.length).toBeGreaterThan(0);
  });
  it('admin: readiness yes, Configuration gone', () => {
    expect(ids(admin, ALL)).toContain('readiness');
    expect(ids(admin, ALL)).not.toContain('necta');
    expect(ids(admin, ALL)).not.toContain('subscribers'); // readers' addresses are the owner's alone
    expect(navFor(admin, ALL).map((s) => s.label)).not.toContain('Configuration');
  });
  it('only screens that exist are listed, in the same order, with no empty section', () => {
    const full = ids(owner, ALL);
    expect(ids(owner)).toEqual(full.filter((p) => BUILT.has(p)));
    for (const s of navFor(owner)) expect(s.items.length).toBeGreaterThan(0);
    expect(ids(publisher)).toEqual(ids(publisher, ALL).filter((p) => BUILT.has(p)));
  });
  it('every item has an icon and every page has an item', () => {
    // Subscribers needs a website whose server offers it (lib/sites.ts siteServes), so the list is taken on such a website
    const site: SiteInfo = { id: 'mayobe', name: 'Mayobe Bros', origin: 'https://mayobebros.com', kind: 'mayobe', role: 'owner', features: ['posts', 'pages', 'comments', 'stats', 'readiness', 'settings', 'pictures', 'library', 'subscribers', 'ads'] };
    const items = navFor(owner, ALL, site).flatMap((s) => s.items);
    expect(items.find((i) => i.id === 'subscribers')?.label).toBe('Subscribers');
    expect(navFor(admin, ALL, site).flatMap((s) => s.items).map((i) => i.id)).not.toContain('subscribers');
    // Ads: the owner's alone, last in Content, and only where the server offers it
    expect(items.find((i) => i.id === 'ads')).toMatchObject({ label: 'Ads', icon: 'megaphone' });
    expect(navFor(owner, ALL, site).find((s) => s.label === 'Content')?.items.at(-1)?.id).toBe('ads');
    for (const m of [admin, publisher]) expect(navFor(m, ALL, site).flatMap((s) => s.items).map((i) => i.id)).not.toContain('ads');
    expect(navFor(owner, ALL, { ...site, features: site.features.filter((f) => f !== 'ads') }).flatMap((s) => s.items).map((i) => i.id)).not.toContain('ads');
    expect(mayOpen(owner, 'ads')).toBe(true);
    expect(mayOpen(admin, 'ads')).toBe(false);
    expect(mayOpen(publisher, 'ads')).toBe(false);
    // Pictures is the library of a website of the "wildlife" kind: taken from such a website below
    const wild: SiteInfo = { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', role: 'owner', features: ['posts', 'audience', 'comments', 'subscribers', 'settings', 'media'] };
    const wildItems = navFor(owner, ALL, wild).flatMap((s) => s.items);
    expect(wildItems.find((i) => i.id === 'media')).toMatchObject({ label: 'Pictures', icon: 'image' });
    expect([...items, ...wildItems.filter((i) => i.id === 'media')].map((i) => i.id).sort()).toEqual([...PAGES].sort());
    for (const i of [...items, ...wildItems]) expect(i.icon).toBeTruthy();
  });
  it('a "wildlife" website: Website and Pictures for its owner and admins, in Content, and neither for a publisher', () => {
    const wild = (role: SiteInfo['role'], features: string[]): SiteInfo => ({ id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', role, features });
    const full = ['posts', 'audience', 'comments', 'settings', 'media'];
    const content = (m: Me, site: SiteInfo) => navFor(m, ALL, site).find((s) => s.label === 'Content')?.items.map((i) => i.label);
    expect(content(owner, wild('owner', full))).toEqual(['Posts', 'Website', 'Pictures', 'Comments']);
    expect(content(admin, wild('admin', full))).toEqual(['Posts', 'Website', 'Pictures', 'Comments']);
    // the server offers a publisher neither feature; were it to, the app's own rule still hides them
    expect(content(publisher, wild('publisher', ['posts']))).toEqual(['Posts']);
    expect(content(publisher, wild('publisher', full))).toEqual(['Posts']);
    // a website that does not offer the library has no Pictures, and neither has a server without a list of websites
    expect(content(owner, wild('owner', ['posts', 'settings']))).toEqual(['Posts', 'Website']);
    expect(ids(owner, ALL)).not.toContain('media');
  });
  it('the first website: its own Pictures (the library) for every role, and exactly one Pictures on every website', () => {
    const site = (role: SiteInfo['role'], kind: string, features: string[]): SiteInfo => ({ id: kind, name: 'A Site', origin: 'https://mayobebros.com', kind, role, features });
    const first = ['posts', 'pages', 'comments', 'stats', 'readiness', 'settings', 'pictures', 'library', 'subscribers'];
    const pictures = (m: Me, s: SiteInfo | null) => navFor(m, ALL, s).flatMap((x) => x.items).filter((i) => i.label === 'Pictures').map((i) => i.id);
    expect(pictures(owner, site('owner', 'mayobe', first))).toEqual(['library']);
    expect(pictures(admin, site('admin', 'mayobe', first))).toEqual(['library']);
    expect(pictures(publisher, site('publisher', 'mayobe', ['posts', 'stats', 'library']))).toEqual(['library']); // a publisher looks and copies
    expect(pictures(owner, site('owner', 'wildlife', ['posts', 'settings', 'media']))).toEqual(['media']);
    // a website that offered both keeps one; one that offers neither, and a server without a list of websites, has none
    expect(pictures(owner, site('owner', 'wildlife', ['posts', 'media', 'library']))).toEqual(['media']);
    expect(pictures(owner, site('owner', 'mayobe', ['posts', 'settings']))).toEqual([]);
    expect(pictures(owner, null)).toEqual([]);
    const content = navFor(owner, ALL, site('owner', 'mayobe', first)).find((x) => x.label === 'Content')?.items.map((i) => i.label);
    expect(content).toEqual(['Posts', 'Website', 'Pictures', 'Pages', 'Comments', 'Subscribers', 'NECTA Results']);
  });
  it('NECTA Results: the owner only, and only the first website', () => {
    const site = (kind: string, role: SiteInfo['role'] = 'owner'): SiteInfo => ({ id: kind, name: 'A Site', origin: 'https://mayobebros.com', kind, role, features: ['posts', 'subscribers'] });
    const has = (m: Me, s: SiteInfo | null) => navFor(m, undefined, s).flatMap((x) => x.items).some((i) => i.id === 'necta');
    expect(has(owner, site('mayobe'))).toBe(true);
    expect(has(owner, site('wildlife'))).toBe(false);
    expect(has(owner, null)).toBe(false);
    expect(has(admin, site('mayobe', 'admin'))).toBe(false);
    expect(has(publisher, site('mayobe', 'publisher'))).toBe(false);
    expect(mayOpen(admin, 'necta')).toBe(false);
  });
  it('Stats: built, first in Insight for owner, admin and publisher, with the chart-line icon', () => {
    expect(BUILT.has('stats')).toBe(true);
    for (const m of [owner, admin, publisher]) {
      const insight = navFor(m).find((s) => s.label === 'Insight');
      expect(insight?.items[0], m.role).toMatchObject({ id: 'stats', label: 'Stats', icon: 'chart-line' });
    }
  });
});
