// The website switcher, the renderer's side (src/renderer/lib/sites.ts): what the list from main is taken as, which screens a
// site has, how a site is told from another at a glance, and where drafts of each site are kept on this computer.
import { describe, it, expect } from 'vitest';
import { get } from 'svelte/store';
import { asSiteState, siteOf, siteInitials, siteTint, siteServes, draftPrefix, siteKey, pickLanding, chooseSite, loadSites, siteState, forgetSites, ofOneSite, SWITCH_TEXT, type SiteInfo } from '../src/renderer/lib/sites';
import { PAGES } from '../src/renderer/lib/pages';
import { navFor } from '../src/renderer/shell/nav';
import type { Me } from '../src/renderer/lib/forms';

const MAYOBE: SiteInfo = { id: 'mayobe', name: 'Mayobe Bros', origin: 'https://mayobebros.com', kind: 'mayobe', role: 'owner', features: ['posts', 'pages', 'comments', 'stats', 'readiness', 'settings', 'pictures', 'library', 'subscribers', 'ads'] };
const WILD: SiteInfo = { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', role: 'owner', features: ['posts'] };
const owner = { role: 'owner' } as Me;

describe('the list from main', () => {
  it('is taken as it is when it is as agreed', () => {
    expect(asSiteState({ site: 'wildlife', sites: [MAYOBE, WILD], turn: 3 })).toEqual({ site: 'wildlife', sites: [MAYOBE, WILD], turn: 3 });
  });
  it('anything else counts as one site with no list', () => {
    for (const bad of [null, 7, 'x', {}, { site: 'a', sites: 'b' }, { site: 'nope', sites: [MAYOBE] }, { site: 'mayobe', sites: [{ ...MAYOBE, origin: 'javascript:alert(1)' }] }, { site: 'mayobe', sites: [{ ...MAYOBE, name: '' }] }]) {
      expect(asSiteState(bad), JSON.stringify(bad)).toEqual({ site: null, sites: [], turn: -1 });
    }
  });
  it('finds the chosen site', () => {
    expect(siteOf({ site: 'wildlife', sites: [MAYOBE, WILD], turn: 1 })).toEqual(WILD);
    expect(siteOf({ site: null, sites: [], turn: 0 })).toBe(null);
  });
  it('the turn main gave is kept, also when there is no list (an older server); a turn that is not one counts as unknown', () => {
    expect(asSiteState({ site: null, sites: [], turn: 0 })).toEqual({ site: null, sites: [], turn: 0 });
    expect(asSiteState({ site: null, sites: [], turn: 12 }).turn).toBe(12);
    // unknown (-1) is never main's turn: until main says, nothing can be sent to a website's own address
    for (const bad of [undefined, '3', 1.5, -2, NaN, Infinity, null]) {
      expect(asSiteState({ site: 'mayobe', sites: [MAYOBE], turn: bad }).turn, String(bad)).toBe(-1);
    }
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
  it('a server without a list of sites: every screen, as before; subscribers need a server that offers them', () => {
    for (const p of PAGES) expect(siteServes(null, p), p).toBe(p !== 'subscribers' && p !== 'media' && p !== 'library' && p !== 'necta' && p !== 'ads');
  });
  it('account, profile, team, activity and settings belong to the person, not to a site', () => {
    const none: SiteInfo = { ...WILD, features: [] };
    for (const p of ['account', 'profile', 'team', 'activity', 'settings', 'share'] as const) expect(siteServes(none, p), p).toBe(true);
    for (const p of ['dashboard', 'posts', 'calendar', 'quality', 'site', 'pages', 'comments', 'subscribers', 'necta', 'ads', 'stats', 'readiness'] as const) expect(siteServes(none, p), p).toBe(false);
  });
  it('a site that only has posts shows the writing screens and hides the rest', () => {
    expect(PAGES.filter((p) => siteServes(WILD, p))).toEqual(['dashboard', 'posts', 'team', 'activity', 'settings', 'account', 'profile', 'share']);
    expect(PAGES.filter((p) => siteServes(MAYOBE, p))).toEqual(PAGES.filter((p) => p !== 'media')); // Pictures: the library of the other kind of website
  });
  it('Ads: only a website whose server offers it to this person, whatever its kind', () => {
    expect(siteServes(MAYOBE, 'ads')).toBe(true);
    expect(siteServes({ ...MAYOBE, features: MAYOBE.features.filter((f) => f !== 'ads') }, 'ads')).toBe(false);
    expect(siteServes(WILD, 'ads')).toBe(false);
    expect(siteServes({ ...WILD, features: ['posts', 'settings', 'ads'] }, 'ads')).toBe(true);
    expect(siteServes(null, 'ads')).toBe(false);
    // from a website with Ads to one without: the screen that opens is one the new website has
    expect(pickLanding(owner, WILD, 'ads')).toBe('dashboard');
    expect(pickLanding(owner, { ...WILD, features: ['posts', 'ads'] }, 'ads')).toBe('ads');
    expect(pickLanding({ role: 'admin' } as Me, { ...WILD, features: ['posts', 'ads'] }, 'ads')).toBe('dashboard');
  });
  it('the menu follows the site', () => {
    const ids = (s: SiteInfo | null) => navFor(owner, undefined, s).flatMap((x) => x.items.map((i) => i.id));
    expect(ids(WILD)).toEqual(['dashboard', 'share', 'posts', 'team', 'activity', 'settings', 'account', 'profile']);
    expect(ids(null)).toEqual(ids(MAYOBE).filter((p) => p !== 'ads' && p !== 'subscribers' && p !== 'library' && p !== 'necta')); // these need a server that offers them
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
    expect(siteOf({ site: null, sites: [], turn: 0 })).toBeNull();
  });
});

// Two websites, never mixed, on the page's side: every module that keeps something of a website (the post list, the counts
// beside the menu, the quality report, a request waiting for a screen) hands in its "forget it" (ofOneSite). All of them run
// BEFORE the page hears of another website, whichever way the website changes, and when the person signs out.
describe('what belongs to one website is forgotten before another is shown', () => {
  const state = (site: string, turn: number) => ({ site, sites: [MAYOBE, WILD], turn });
  const bridge = (o: { load?: unknown; choose?: unknown }) => ({ site: { load: async () => o.load ?? null, current: async () => null, choose: async () => o.choose ?? null } });

  it('a change by the switcher, a change by the list at start, and a sign-out', async () => {
    forgetSites();
    const order: string[] = [];
    const offA = ofOneSite(() => order.push('forgot A'));
    const offB = ofOneSite(() => order.push('forgot B'));
    const off = siteState.subscribe((st) => order.push(`page:${st.site}@${st.turn}`));
    order.length = 0;

    await loadSites(bridge({ load: state('wildlife', 1) })); // the website remembered from last time, at start
    expect(order).toEqual(['forgot A', 'forgot B', 'page:wildlife@1']);
    order.length = 0;

    expect(await chooseSite(bridge({ choose: state('mayobe', 2) }), 'mayobe')).toBe(true);
    expect(order).toEqual(['forgot A', 'forgot B', 'page:mayobe@2']);
    order.length = 0;

    forgetSites(); // sign-out
    expect(order).toEqual(['forgot A', 'forgot B', 'page:null@-1']);
    off();
    offA();
    offB();
  });

  it('nothing is forgotten when the website did not change', async () => {
    forgetSites();
    await loadSites(bridge({ load: state('mayobe', 1) }));
    let forgot = 0;
    const off = ofOneSite(() => forgot++);
    await loadSites(bridge({ load: state('mayobe', 1) })); // the list asked again: the same website, the same turn
    expect(await chooseSite(bridge({ choose: state('mayobe', 1) }), 'mayobe')).toBe(true);
    expect(forgot).toBe(0);
    off();
    forgetSites();
  });

  it('the same website on another turn (changed and changed back elsewhere) is forgotten too', async () => {
    forgetSites();
    await loadSites(bridge({ load: state('mayobe', 1) }));
    let forgot = 0;
    const off = ofOneSite(() => forgot++);
    await loadSites(bridge({ load: state('mayobe', 3) }));
    expect(forgot).toBe(1);
    off();
    forgetSites();
  });

  it('one module that throws does not stop the others, and a module can take its entry back', async () => {
    forgetSites();
    let ran = 0;
    const offBad = ofOneSite(() => { throw new Error('broken'); });
    const offGood = ofOneSite(() => ran++);
    const offGone = ofOneSite(() => (ran += 100));
    offGone();
    await loadSites(bridge({ load: state('wildlife', 1) }));
    expect(ran).toBe(1);
    expect(get(siteState).site).toBe('wildlife');
    offBad();
    offGood();
    forgetSites();
  });

  it('the server says this person has no website (main says none): the caller is told so, and what was shown of a website is dropped', async () => {
    forgetSites();
    await loadSites(bridge({ load: state('wildlife', 4) }));
    let forgot = 0;
    const off = ofOneSite(() => forgot++);
    expect(await loadSites(bridge({ load: { site: null, sites: [], turn: 5, pending: true, none: true } }))).toBe('none');
    expect(forgot).toBe(1);
    expect(get(siteState).site).toBe(null);
    expect(get(siteState).sites).toEqual([]);
    off();
    forgetSites();
  });

  it('no answer from the server (main says pending): nothing is shown, nothing is forgotten, and the caller is told to ask again', async () => {
    forgetSites();
    await loadSites(bridge({ load: state('wildlife', 4) }));
    let forgot = 0;
    const off = ofOneSite(() => forgot++);
    expect(await loadSites(bridge({ load: { site: 'wildlife', sites: [MAYOBE, WILD], turn: 4, pending: true } }))).toBe(null);
    expect(await loadSites(bridge({ load: { site: null, sites: [], turn: 0, pending: true } }))).toBe(null);
    expect(forgot).toBe(0);
    expect(get(siteState)).toEqual({ site: 'wildlife', sites: [MAYOBE, WILD], turn: 4 });
    off();
    forgetSites();
  });

  it('a list that could not be read leaves the page with no website and an unknown turn', async () => {
    forgetSites();
    await loadSites(bridge({ load: state('wildlife', 4) }));
    const st = await loadSites({ site: { load: async () => { throw new Error('gone'); }, current: async () => null, choose: async () => null } });
    expect(st).toEqual({ site: null, sites: [], turn: -1 });
    forgetSites();
  });
});

describe('the name a website\'s things are kept under on this computer', () => {
  it('nothing for the first website (its keys are the ones from before there were several), the id for any other', () => {
    expect(siteKey(null)).toBe('');
    expect(siteKey('mayobe')).toBe('');
    expect(siteKey('wildlife')).toBe('wildlife');
    expect(draftPrefix('wildlife')).toContain(siteKey('wildlife'));
  });
});
