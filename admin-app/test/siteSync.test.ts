import { describe, it, expect } from 'vitest';
import { asSiteSync, siteLine, siteFailure, SITE_TEXT } from '../src/renderer/lib/siteSync';
import { ROUTES } from '../src/main/routes';

const OID = 'a'.repeat(40);

describe('site sync answer', () => {
  it('reads the three shapes and nothing else', () => {
    expect(asSiteSync({ state: 'published', commit: OID, slug: 'mclean-mbaga' })).toEqual({ state: 'published', commit: OID, slug: 'mclean-mbaga' });
    expect(asSiteSync({ state: 'unchanged', slug: 'mclean-mbaga' })).toEqual({ state: 'unchanged', slug: 'mclean-mbaga' });
    expect(asSiteSync({ state: 'waits', why: 'publisher' })).toEqual({ state: 'waits', why: 'publisher' });
    expect(asSiteSync({ state: 'waits', why: 'anything' })).toEqual({ state: 'waits', why: 'no_page_yet' });
    expect(asSiteSync({ state: 'published', commit: 'nope', slug: 'x' })).toBeNull();
    expect(asSiteSync({ state: 'published', commit: OID, slug: '../x' })).toBeNull();
    expect(asSiteSync({ state: 'published', commit: OID })).toBeNull();
    expect(asSiteSync({ state: 'weird' })).toBeNull();
    expect(asSiteSync(null)).toBeNull();
    expect(asSiteSync([])).toBeNull();
  });

  it('says what happened in plain words', () => {
    expect(siteLine({ state: 'unchanged', slug: 'a-b' })).toBe(SITE_TEXT.unchanged);
    expect(siteLine({ state: 'waits', why: 'publisher' })).toBe(SITE_TEXT.waitsPublisher);
    expect(siteLine({ state: 'waits', why: 'no_page_yet' })).toBe(SITE_TEXT.waitsNoPage);
  });

  it('turns refusals into sentences', () => {
    const fail = (status: number, error: string) => ({ ok: false as const, status, error });
    expect(siteFailure(fail(503, 'catalog_unavailable'))).toMatch(/could not be reached/);
    expect(siteFailure(fail(409, 'try_again'))).toMatch(/Try again/);
    expect(siteFailure(fail(422, 'blocked'))).toMatch(/cannot be published from the app/);
    for (const s of Object.values(SITE_TEXT)) expect(s).not.toMatch(/sorry|please|!/i);
  });

  it('the route is a checked POST with no body', () => {
    const def = ROUTES['me.site'];
    expect(def.method).toBe('POST');
    expect(def.path).toBe('/v1/me/site');
    expect(def.auth).toBe(true);
  });
});
