import { describe, it, expect } from 'vitest';
import { readinessLines, readinessSummary, asFacts, READY_IDS, type ReadinessFacts } from '../src/renderer/lib/readiness';
import type { QualityRow } from '../src/renderer/lib/quality';

const SLUGS = ['privacy-policy', 'terms-of-service', 'cookie-policy', 'editorial-policy', 'comment-policy', 'fact-checking-policy', 'ai-use-terms', 'about', 'contact'];
const facts = (over: Partial<ReadinessFacts> = {}): ReadinessFacts => ({
  config: { showEmptyTopics: false, autoAds: false, adsApproved: null },
  policyPages: SLUGS.map((slug) => ({ slug, exists: true, inFooter: true })),
  adsTxt: true,
  authors: [{ name: 'Mclean Mbaga', bio: true, photo: false }],
  ...over,
});
const q = (p: Partial<QualityRow>): QualityRow => ({
  slug: 's', title: 'T', kind: 'live', errors: 0, warnings: 0, byKind: {}, words: 1500, updated: null,
  cover: { image: `assets/posts/${p.slug ?? 's'}.webp`, alt: true, credit: true }, ...p,
});
const by = (lines: ReturnType<typeof readinessLines>) => Object.fromEntries(lines.map((l) => [l.id, l]));

describe('readinessLines', () => {
  it('the ids come in the listed order', () => {
    expect(READY_IDS).toEqual(['empty-topics', 'ads-off', 'policies', 'no-errors', 'warnings', 'covers', 'authors', 'ads-txt', 'search-console']);
    expect(readinessLines(facts(), null).map((l) => l.id)).toEqual(READY_IDS);
    expect(readinessLines(null, [q({})]).map((l) => l.id)).toEqual(READY_IDS);
  });

  it('without a quality report, no-errors, warnings and covers are unknown, never pass', () => {
    const l = by(readinessLines(facts(), null));
    for (const id of ['no-errors', 'warnings', 'covers']) {
      expect(l[id].state, id).toBe('unknown');
      expect(l[id].fix).toBe('quality');
    }
  });

  it('search-console is always unknown', () => {
    for (const f of [facts(), null]) for (const qq of [null, [q({})]]) {
      const l = by(readinessLines(f, qq));
      expect(l['search-console'].state).toBe('unknown');
      expect(l['search-console'].detail).toBe('Needs Search Console, which the app does not connect to yet.');
    }
  });

  it('each fact rule: a fixture that passes and one that fails', () => {
    const ok = by(readinessLines(facts(), [q({ slug: 'a' }), q({ slug: 'b' })]));
    for (const id of READY_IDS.filter((i) => i !== 'search-console')) expect(ok[id].state, id).toBe('pass');

    const bad = by(readinessLines(facts({
      config: { showEmptyTopics: true, autoAds: true, adsApproved: null },
      policyPages: SLUGS.map((slug) => ({ slug, exists: slug !== 'cookie-policy', inFooter: slug !== 'cookie-policy' && slug !== 'about' })),
      adsTxt: false,
      authors: [{ name: 'Mclean Mbaga', bio: false, photo: false }],
    }), [q({ slug: 'a', errors: 2, warnings: 3 }), q({ slug: 'b', warnings: 1, cover: { image: 'assets/posts/x.webp', alt: true, credit: false } }), q({ slug: 'c', cover: { image: 'assets/posts/x.webp', alt: true, credit: true } })]));
    for (const id of READY_IDS.filter((i) => i !== 'search-console')) expect(bad[id].state, id).toBe('fail');
    expect(bad.warnings.detail).toMatch(/^4 warnings/);
    expect(bad['no-errors'].detail).toMatch(/^1 published post has errors/);
    expect(bad.policies.detail).toContain('cookie-policy');
    expect(bad.policies.detail).toContain('about');
    expect(bad.policies.fix).toBe('site');
    expect(bad.policies.href).toBe('https://mayobebros.com/');
    expect(bad['ads-txt'].href).toBe('https://mayobebros.com/ads.txt');
    expect(bad.covers.detail).toMatch(/2 posts/);
    expect(bad.covers.filter).toBe('covers'); // the Fix opens the report showing only the cover problems
  });

  it('ads on after approval passes; drafts never count; a failed post makes the quality lines unknown unless a fail is certain', () => {
    expect(by(readinessLines(facts({ config: { showEmptyTopics: false, autoAds: true, adsApproved: true } }), null))['ads-off'].state).toBe('pass');
    const drafts = by(readinessLines(facts(), [q({ slug: 'a' }), q({ slug: 'd', kind: 'draft', errors: 5, warnings: 5, cover: { image: null, alt: false, credit: false } })]));
    expect(drafts['no-errors'].state).toBe('pass');
    expect(drafts.warnings.state).toBe('pass');
    expect(drafts.covers.state).toBe('pass');
    const failed = by(readinessLines(facts(), [q({ slug: 'a' }), q({ slug: 'b', failed: 'network' })]));
    for (const id of ['no-errors', 'warnings', 'covers']) {
      expect(failed[id].state, id).toBe('unknown');
      expect(failed[id].detail, id).toMatch(/could not be loaded/);
    }
    const sure = by(readinessLines(facts(), [q({ slug: 'a', errors: 1 }), q({ slug: 'b', failed: 'network' })]));
    expect(sure['no-errors'].state).toBe('fail');
  });

  it('the facts could not be read: their lines are unknown, never pass', () => {
    const l = by(readinessLines(null, [q({})]));
    for (const id of ['empty-topics', 'ads-off', 'policies', 'authors', 'ads-txt']) expect(l[id].state, id).toBe('unknown');
  });
});

describe('readinessSummary', () => {
  it('never says Ready while a line fails or is unknown', () => {
    const all = readinessLines(facts(), [q({})]);
    const s = readinessSummary(all);
    expect(s).toBe('8 of 9 checks pass. Not ready to apply.');
    expect(s).not.toMatch(/^Ready/);
    const passing = all.map((l) => ({ ...l, state: 'pass' as const }));
    expect(readinessSummary(passing)).toBe('9 of 9 checks pass. Ready to apply.');
    expect(readinessSummary(readinessLines(null, null))).toBe('0 of 9 checks pass. Not ready to apply.');
  });
});

describe('asFacts', () => {
  it('takes only the documented shape', () => {
    expect(asFacts(facts())).toEqual(facts());
    expect(asFacts({ config: {} })).toBeNull();
    expect(asFacts(null)).toBeNull();
    const extra = asFacts({ ...facts(), more: 1, config: { ...facts().config, adsApproved: 'yes' } });
    expect(extra?.config.adsApproved).toBeNull();
  });
});
