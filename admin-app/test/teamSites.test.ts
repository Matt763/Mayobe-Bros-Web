// The owner's choice of websites for a person (src/renderer/lib/teamSites.ts).
import { describe, it, expect } from 'vitest';
import { asSitesChoice, choiceFrom, sameChoice, sitesLine, TEAM_SITES_TEXT } from '../src/renderer/lib/teamSites';
import type { SiteInfo } from '../src/renderer/lib/sites';

const S = (id: string, name: string): SiteInfo => ({ id, name, origin: `https://${id}.example`, kind: 'mayobe', role: 'owner', features: [] }) as SiteInfo;
const SITES = [S('mayobe', 'Mayobe Bros'), S('wildlife', 'Wildlife Universe')];

describe('the websites of a person', () => {
  it('the answer of the server is read: a list stays a list, anything else is every website', () => {
    expect(asSitesChoice(['wildlife'])).toEqual(['wildlife']);
    expect(asSitesChoice(['wildlife', 3, null])).toEqual(['wildlife']);
    expect(asSitesChoice('all')).toBe('all');
    expect(asSitesChoice(undefined)).toBe('all');
  });
  it('the form gives all, the ticked ones in the order of the list, or nothing', () => {
    expect(choiceFrom(true, [], SITES)).toBe('all');
    expect(choiceFrom(false, ['wildlife', 'mayobe'], SITES)).toEqual(['mayobe', 'wildlife']);
    expect(choiceFrom(false, ['wildlife', 'gone'], SITES)).toEqual(['wildlife']);
    expect(choiceFrom(false, [], SITES)).toBeNull();
  });
  it('two choices are the same whatever their order; all is not the same as every one ticked', () => {
    expect(sameChoice(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(sameChoice(['a'], ['a', 'b'])).toBe(false);
    expect(sameChoice('all', 'all')).toBe(true);
    expect(sameChoice('all', ['mayobe', 'wildlife'])).toBe(false);
    expect(sameChoice(null, ['a'])).toBe(false);
  });
  it('one line for the list', () => {
    expect(sitesLine('all', SITES)).toBe('All websites');
    expect(sitesLine(['wildlife'], SITES)).toBe('Wildlife Universe');
    expect(sitesLine(['mayobe', 'wildlife'], SITES)).toBe('Mayobe Bros, Wildlife Universe');
    expect(sitesLine(['other'], SITES)).toBe('other');
    expect(sitesLine([], SITES)).toBe(TEAM_SITES_TEXT.none);
  });
});
