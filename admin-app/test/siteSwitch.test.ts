// The website switcher, the renderer's side (src/renderer/lib/sites.ts): what the list from main is taken as, which screens a
// site has, how a site is told from another at a glance, and where drafts of each site are kept on this computer.
import { describe, it, expect } from 'vitest';
import { asSiteState, siteOf, siteInitials, siteTint, siteServes, draftPrefix, pickLanding, chooseSite, siteState, forgetSites, SWITCH_TEXT, type SiteInfo } from '../src/renderer/lib/sites';
import { PAGES } from '../src/renderer/lib/pages';
import { navFor } from '../src/renderer/shell/nav';
import type { Me } from '../src/renderer/lib/forms';

const MAYOBE: SiteInfo = { id: 'mayobe', name: 'Mayobe Bros', origin: 'https://mayobebros.com', kind: 'mayobe', role: 'owner', features: ['posts', 'pages', 'comments', 'stats', 'readiness', 'settings', 'pictures'] };
const WILD: SiteInfo = { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', role: 'owner', features: ['posts'] };
const owner = { role: 'owner' } as Me;

describe('the list from main', () => {
  it('is taken as it is when it is as agreed', () => {
    expect(asSiteState({ site: 'wildlife', sites: [MAYOBE, WILD] })).toEqual({ site: 'wildlife', sites: [MAYOBE, WILD] });
  });
  it('anything else counts as one site with no list', () => {
    for (const bad of [null, 7, 'x', {}, { site: 'a', sites: 'b' }, { site: 'nope', sites: [MAYOBE] }, { site: 'mayobe', sites: [{ ...MAYOBE, origin: 'javascript:alert(1)' }] }, { site: 'mayobe', sites: [{ ...MAYOBE, name: '' }] }]) {
      expect(asSiteState(bad), JSON.stringify(bad)).toEqual({ site: null, sites: [] });
    }
  });
  it('finds the chosen site', () => {
    expect(siteOf({ site: 'wildlife', sites: [MAYOBE, WILD] })).toEqual(WILD);
    expect(siteOf({ site: null, sites: [] })).toBe(null);
  });
});

describe('telling sites apart at a glance', () => {
  it('two letters from the name', () => {
    expect(siteInitials('Mayobe Bros')).toBe('MB');
    expect(siteInitials('Wildlife Universe')).toBe('WU');
    expect(siteInitials('wildlife')).toBe('WI');
    expect(siteInitials('  a  ')).toBe('A');
    expect(siteInitials('')).toBe('?');
    expect(siteInitials('Élan vital site')).toBe('ÉV');
  });
  it('a steady tint per site, different for the two sites', () => {
    expect(siteTint('mayobe')).toBe(siteTint('mayobe'));
    expect(siteTint('mayobe')).not.toBe(siteTint('wildlife'));
    for (const id of ['mayobe', 'wildlife', 'a', 'site-3']) expect(siteTint(id)).toMatch(/^[0-9]{1,3}$/);
  });
});

describe('the screens a site has', () => {
  it('a server without a list of sites: every screen, as before', () => {
    for (const p of PAGES) expect(siteServes(null, p), p).toBe(true);
  });
  it('account, profile, team, activity and settings belong to the person, not to a site', () => {
    const none: SiteInfo = { ...WILD, features: [] };
    for (const p of ['account', 'profile', 'team', 'activity', 'settings'] as const) expect(siteServes(none, p), p).toBe(true);
    for (const p of ['dashboard', 'posts', 'calendar', 'quality', 'site', 'pages', 'comments', 'stats', 'readiness'] as const) expect(siteServes(none, p), p).toBe(false);
  });
  it('a site that only has posts shows the writing screens and hides the rest', () => {
    expect(PAGES.filter((p) => siteServes(WILD, p))).toEqual(['dashboard', 'posts', 'team', 'activity', 'settings', 'account', 'profile']);
    expect(PAGES.filter((p) => siteServes(MAYOBE, p))).toEqual([...PAGES]);
  });
  it('the menu follows the site', () => {
    const ids = (s: SiteInfo | null) => navFor(owner, undefined, s).flatMap((x) => x.items.map((i) => i.id));
    expect(ids(WILD)).toEqual(['dashboard', 'posts', 'team', 'activity', 'settings', 'account', 'profile']);
    expect(ids(null)).toEqual(ids(MAYOBE));
  });
  it('the screen shown after a switch: the one that was open when the new site has it, else its first one', () => {
    expect(pickLanding(owner, WILD, 'posts')).toBe('posts');
    expect(pickLanding(owner, WILD, 'stats')).toBe('dashboard');
    expect(pickLanding(owner, { ...WILD, features: [] }, 'stats')).toBe('team');
    expect(pickLanding({ role: 'publisher' } as Me, { ...WILD, features: [] }, 'posts')).toBe('account');
  });
});

describe('drafts kept on this computer', () => {
  it('the first site keeps the keys it always had; every other site has its own', () => {
    expect(draftPrefix(null)).toBe('mb-admin-draft-');
    expect(draftPrefix('mayobe')).toBe('mb-admin-draft-');
    expect(draftPrefix('wildlife')).toBe('mb-admin-draft@wildlife:');
    // one site's keys never start with another's
    expect(draftPrefix('wildlife').startsWith(draftPrefix('mayobe'))).toBe(false);
    expect(draftPrefix('a').startsWith(draftPrefix('a-b'))).toBe(false);
    expect(draftPrefix('a-b').startsWith(draftPrefix('a'))).toBe(false);
  });
});

describe('what the switcher says', () => {
  it('keeps the wording rules', () => {
    const said = Object.values(SWITCH_TEXT).map((v) => (typeof v === 'function' ? v('Wildlife Universe') : v)).join(' ');
    expect(said).not.toMatch(/sorry|please/i);
    expect(said).not.toContain('!');
    expect(said).not.toMatch(/\bcodes?\b/i);
  });
});

describe('choosing a site', () => {
  const bridge = (answer: unknown) => ({ site: { load: async () => null, current: async () => null, choose: async () => answer } });

  it('what belongs to the old site is cleared BEFORE the page hears of the new one', async () => {
    forgetSites();
    const order: string[] = [];
    const off = siteState.subscribe((st) => { if (st.site) order.push(`page:${st.site}`); });
    expect(await chooseSite(bridge({ site: 'wildlife', sites: [MAYOBE, WILD] }), 'wildlife', () => order.push('cleared'))).toBe(true);
    off();
    // the other way round, a screen that opens for the new site and loads at once had its list cleared a moment later
    expect(order).toEqual(['cleared', 'page:wildlife']);
    forgetSites();
  });

  it('a site main refused: nothing is cleared and nothing changes', async () => {
    forgetSites();
    let cleared = 0;
    expect(await chooseSite(bridge({ site: 'mayobe', sites: [MAYOBE, WILD] }), 'wildlife', () => cleared++)).toBe(false);
    expect(await chooseSite({ site: { ...bridge(null).site, choose: async () => { throw new Error('unknown_site'); } } }, 'nope', () => cleared++)).toBe(false);
    expect(cleared).toBe(0);
    expect(siteOf({ site: null, sites: [] })).toBeNull();
  });
});
