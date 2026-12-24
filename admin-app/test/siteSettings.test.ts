import { describe, it, expect } from 'vitest';
import {
  GROUP_ORDER, SITE_SETTINGS_TEXT, CONSTRUCTION_TEXT, MAINTENANCE_FIXED, MAINTENANCE_MAX_PAGES, pageLabel, maintenanceProblems, asSiteSettings, coverPage, coverStatus, confirmCover,
  type Options,
} from '../src/renderer/lib/siteSettings';

const options: Options = {
  posts: [{ slug: 'first-post', title: 'First post about Kiswahili' }],
  categories: [{ slug: 'educational', name: 'Education' }],
  commentsApi: true,
};
const ok = { enabled: true, scope: 'site', pages: [], title: 'We are making the site better', message: 'Mayobe Bros is being updated. Back soon.', eta: '' };

describe('website settings: under construction', () => {
  it('has a tab and a title for every group, with Under construction before the switches', () => {
    expect(GROUP_ORDER).toEqual(['details', 'contact', 'home', 'construction', 'switches']);
    for (const g of GROUP_ORDER) {
      expect(SITE_SETTINGS_TEXT.tabs[g]).toBeTruthy();
      expect(SITE_SETTINGS_TEXT.titleOf(g)).toBeTruthy();
    }
    expect(SITE_SETTINGS_TEXT.tabs.construction).toBe('Under construction');
  });

  it('reads the construction group from the settings answer', () => {
    const rev = 'a'.repeat(16);
    const s = asSiteSettings({ groups: { construction: { label: 'Under construction', values: { maintenance: ok }, rev, stepUp: false } }, options });
    expect(s?.groups.construction?.values.maintenance).toEqual(ok);
  });

  it('names a covered page: a fixed page, a whole category, an article, and an unknown entry as it is', () => {
    expect(pageLabel('/', options)).toBe('Home page');
    expect(pageLabel('/category/educational/*', options)).toBe('Category: Education');
    expect(pageLabel('post:first-post', options)).toBe('First post about Kiswahili');
    expect(pageLabel('post:gone-post', options)).toBe('gone-post');
    expect(pageLabel('/category/x/*', options)).toBe('Category: x');
    expect(MAINTENANCE_FIXED.map((f) => f.value)).toContain('/post/*');
  });

  it('applies the server rules to the maintenance values before anything is sent', () => {
    expect(maintenanceProblems(ok)).toEqual({});
    expect(maintenanceProblems({ ...ok, title: 'abc' }).title).toMatch(/at least 4/);
    expect(maintenanceProblems({ ...ok, title: 'x'.repeat(71) }).title).toMatch(/at most 70/);
    expect(maintenanceProblems({ ...ok, message: 'short' }).message).toMatch(/at least 10/);
    expect(maintenanceProblems({ ...ok, message: 'a <b> tag in it, long enough' }).message).toMatch(/cannot hold/);
    expect(maintenanceProblems({ ...ok, eta: 'y'.repeat(81) }).eta).toMatch(/at most 80/);
    expect(maintenanceProblems({ ...ok, eta: '' }).eta).toBeUndefined();
    // some pages, but none chosen: only a problem while the page is on
    expect(maintenanceProblems({ ...ok, scope: 'pages', pages: [] }).pages).toMatch(/at least one page/);
    expect(maintenanceProblems({ ...ok, enabled: false, scope: 'pages', pages: [] }).pages).toBeUndefined();
    expect(maintenanceProblems({ ...ok, scope: 'pages', pages: Array.from({ length: MAINTENANCE_MAX_PAGES + 1 }, (_, i) => `post:p-${i}`) }).pages).toMatch(/at most 30/);
  });

  // the owner's report of 24 Dec 2026: /advertise/ was ticked and saved while the switch was off, so the live page stayed open
  it('ticking a page turns the switch on; taking the last page away turns it off', () => {
    const off = { enabled: false, scope: 'pages' as const, pages: [] as string[] };
    expect(coverPage(off, '/advertise/', true)).toEqual({ enabled: true, pages: ['/advertise/'] });
    const two = { enabled: true, scope: 'pages' as const, pages: ['/advertise/', '/about/'] };
    expect(coverPage(two, '/advertise/', false)).toEqual({ enabled: true, pages: ['/about/'] });
    expect(coverPage({ ...two, pages: ['/about/'] }, '/about/', false)).toEqual({ enabled: false, pages: [] });
    // never twice, never past the limit, and a refused tick changes nothing
    expect(coverPage(two, '/about/', true)).toEqual({ enabled: true, pages: two.pages });
    const full = Array.from({ length: MAINTENANCE_MAX_PAGES }, (_, i) => `post:p-${i}`);
    expect(coverPage({ ...off, pages: full }, '/about/', true)).toEqual({ enabled: false, pages: full });
    // pages left in the list while the switch is off: taking one away never turns it on
    expect(coverPage({ ...off, pages: ['/about/', '/'] }, '/', false)).toEqual({ enabled: false, pages: ['/about/'] });
  });

  it('says what visitors see now, never that an unsaved choice is live', () => {
    const some = { enabled: true, scope: 'pages' as const, pages: ['/advertise/'] };
    expect(coverStatus(some, false, true)).toEqual({ state: 'Under construction: not live yet', note: 'Press “Save and publish” to show it.' });
    expect(coverStatus(some, true, false)).toEqual({ state: CONSTRUCTION_TEXT.statusOn, note: 'Visitors see it on 1 page. Everything else stays open.' });
    expect(coverStatus({ ...some, pages: ['/', '/about/'] }, true, false).note).toBe('Visitors see it on 2 pages. Everything else stays open.');
    expect(coverStatus(some, true, true)).toEqual({ state: CONSTRUCTION_TEXT.statusOn, note: 'Your changes are not live yet. Press “Save and publish”.' });
    expect(coverStatus({ ...some, scope: 'site' }, true, false).note).toBe(CONSTRUCTION_TEXT.statusOnNote);
    expect(coverStatus({ ...some, enabled: false }, true, true)).toEqual({ state: 'Under construction: still live', note: 'Press “Save and publish” to open the pages again.' });
    expect(coverStatus({ ...some, enabled: false }, false, false)).toEqual({ state: CONSTRUCTION_TEXT.statusOff, note: CONSTRUCTION_TEXT.statusOffNote });
  });

  it('the question before it goes live names the pages, five at most', () => {
    expect(confirmCover({ scope: 'pages', pages: ['/', 'post:first-post'] }, options)).toContain('these pages show the under-construction page: Home page, First post about Kiswahili.');
    expect(confirmCover({ scope: 'pages', pages: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, options)).toContain('a, b, c, d, e and 2 more.');
    expect(confirmCover({ scope: 'pages', pages: ['/'] }, options)).toMatch(/last 10 minutes/);
    expect(confirmCover({ scope: 'site', pages: ['/'] }, options)).toBe(CONSTRUCTION_TEXT.confirmSite);
  });

  it('counts characters the way the server does (spaces collapsed, ends trimmed)', () => {
    expect(maintenanceProblems({ ...ok, title: '  a  b  ' }).title).toMatch(/at least 4/);
    expect(maintenanceProblems({ ...ok, title: 'ab  cd' }).title).toBeUndefined();
  });

  it('keeps the wording rules: no Sorry, Please, exclamation marks or the word code', () => {
    for (const v of Object.values(CONSTRUCTION_TEXT)) {
      expect(v).not.toMatch(/Sorry|Please|!|\bcode\b/i);
    }
  });
});
