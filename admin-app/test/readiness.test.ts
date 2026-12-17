import { describe, it, expect } from 'vitest';
import { readinessLines, readinessSummary, asFacts, asIndexing, READY_IDS, type ReadinessFacts, type IndexingFacts } from '../src/renderer/lib/readiness';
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

const NOW = Date.parse('2026-12-14T09:00:00Z');
const DAY = 86_400_000;
const idx = (over: Partial<IndexingFacts> = {}): IndexingFacts => ({
  connected: true, articles: 150, inspected: 150, indexed: 140,
  checkedFrom: new Date(NOW - 3 * DAY).toISOString(), checkedTo: new Date(NOW - DAY).toISOString(), ...over,
});
const sc = (i: IndexingFacts | null, now = NOW) => by(readinessLines(facts(), [q({})], i, now))['search-console'];

describe('the Indexed articles line (Search Console, C2)', () => {
  it('140 of 150 passes, 120 of 150 fails, and the detail names the counts and the dates', () => {
    const pass = sc(idx());
    expect(pass.state).toBe('pass');
    expect(pass.detail).toContain('140 of 150');
    expect(pass.detail).toContain('93%');
    expect(pass.detail).toContain('11 December 2026');
    expect(pass.detail).toContain('13 December 2026');
    const fail = sc(idx({ indexed: 120 }));
    expect(fail.state).toBe('fail');
    expect(fail.detail).toContain('120 of 150');
    expect(fail.detail).toContain('80%');
  });
  it('the 90% boundary is exact: 135 of 150 passes, 134 of 150 fails', () => {
    expect(sc(idx({ indexed: 135 })).state).toBe('pass');
    expect(sc(idx({ indexed: 134 })).state).toBe('fail');
    expect(sc(idx({ articles: 10, inspected: 10, indexed: 9 })).state).toBe('pass');
    expect(sc(idx({ articles: 10, inspected: 10, indexed: 8 })).state).toBe('fail');
  });
  it('not connected is unknown, and says who sets it up', () => {
    const l = sc(idx({ connected: false, articles: null, inspected: null, indexed: null, checkedFrom: null, checkedTo: null }));
    expect(l.state).toBe('unknown');
    expect(l.detail).toBe('Search Console is not connected. The owner sets it up on the server.');
  });
  it('null counts are unknown, never 0 and never a fail', () => {
    for (const over of [{ inspected: null }, { indexed: null }, { articles: null }, { inspected: 0, indexed: 0 }]) {
      const l = sc(idx(over as Partial<IndexingFacts>));
      expect(l.state, JSON.stringify(over)).toBe('unknown');
      expect(l.detail).toContain('No article has been checked yet');
    }
  });
  it('an oldest inspection over 8 days old is unknown (exactly 8 days still counts)', () => {
    expect(sc(idx({ checkedFrom: new Date(NOW - 8 * DAY).toISOString() })).state).toBe('pass');
    const stale = sc(idx({ checkedFrom: new Date(NOW - 8 * DAY - 1000).toISOString() }));
    expect(stale.state).toBe('unknown');
    expect(stale.detail).toContain('more than 8 days');
    expect(stale.detail).toContain('140 of 150');
    expect(sc(idx({ checkedFrom: 'not a date' })).state).toBe('unknown');
    expect(sc(idx({ checkedFrom: null })).state).toBe('unknown');
  });
  it('most articles must have been checked before the line judges: 40 of 150 checked is unknown', () => {
    const l = sc(idx({ inspected: 40, indexed: 40 }));
    expect(l.state).toBe('unknown');
    expect(l.detail).toContain('40 of 150');
  });
  it('a failed read of the route is unknown', () => {
    expect(sc(null).state).toBe('unknown');
  });
  it('the summary never says Ready while this line fails or is unknown', () => {
    const allOk = [q({ slug: 'a' })];
    for (const i of [null, idx({ indexed: 100 }), idx({ connected: false, articles: null, inspected: null, indexed: null })]) {
      expect(readinessSummary(readinessLines(facts(), allOk, i, NOW))).toContain('Not ready to apply.');
    }
    const ok = readinessLines(facts(), allOk, idx(), NOW);
    expect(ok.every((l) => l.state === 'pass')).toBe(true);
    expect(readinessSummary(ok)).toBe('9 of 9 checks pass. Ready to apply.');
  });
  it('asIndexing reads only the documented shape', () => {
    expect(asIndexing({ connected: true, articles: 150, inspected: 140, indexed: 130, checkedFrom: '2026-12-01T00:00:00.000Z', checkedTo: null, source: 'search-console' }))
      .toEqual({ connected: true, articles: 150, inspected: 140, indexed: 130, checkedFrom: '2026-12-01T00:00:00.000Z', checkedTo: null });
    expect(asIndexing({ connected: false })).toEqual({ connected: false, articles: null, inspected: null, indexed: null, checkedFrom: null, checkedTo: null });
    expect(asIndexing({ connected: true, articles: -1, inspected: 'x', indexed: 1.5 })).toEqual({ connected: true, articles: null, inspected: null, indexed: null, checkedFrom: null, checkedTo: null });
    expect(asIndexing(null)).toBeNull();
    expect(asIndexing([])).toBeNull();
    expect(asIndexing({ articles: 5 })).toBeNull();
  });
});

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

  it('search-console is unknown while Search Console gives nothing', () => {
    for (const f of [facts(), null]) for (const qq of [null, [q({})]]) {
      const l = by(readinessLines(f, qq));
      expect(l['search-console'].state).toBe('unknown');
      expect(l['search-console'].text).toBe('Indexed articles');
      expect(l['search-console'].detail).toBe('Search Console is not connected. The owner sets it up on the server.');
    }
    const failed = by(readinessLines(facts(), null, null))['search-console'];
    expect(failed.state).toBe('unknown');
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


describe('Minor 8: the line names its 90% bar', () => {
  it('pass, fail and "not enough checked" all say 90%', () => {
    expect(sc(idx({ articles: 150, inspected: 150, indexed: 145 })).detail).toMatch(/90%/);
    expect(sc(idx({ articles: 150, inspected: 150, indexed: 100 })).detail).toMatch(/90%/);
    expect(sc(idx({ articles: 150, inspected: 40, indexed: 40 })).detail).toMatch(/90%/);
  });
});
