import { describe, it, expect } from 'vitest';
import {
  GROUP_ORDER, SITE_SETTINGS_TEXT, CONSTRUCTION_TEXT, MAINTENANCE_FIXED, MAINTENANCE_MAX_PAGES, pageLabel, maintenanceProblems, asSiteSettings,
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
