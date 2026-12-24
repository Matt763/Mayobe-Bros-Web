// "N of M checks passed" counts rules, not messages: lib/checks.ts RULES has one entry per check the build (validate.mjs
// checkPost, lint.mjs lintPost) and the writing guide (runChecks) make. These tests fail when a rule is added to one
// of those files without an entry in RULES, when a message matches no rule or two, and when an entry is never hit.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RULES, CHECK_TOTAL, ruleOf, runChecks, type CheckSite } from '../src/renderer/lib/checks';
import { checksPassed } from '../src/renderer/lib/textstats';

const ROOT = fileURLToPath(new URL('../site/', import.meta.url));
const categories = JSON.parse(readFileSync(`${ROOT}content/categories.json`, 'utf8'));
const site = (slug: string, extra: Partial<CheckSite> = {}): CheckSite => ({ slug, categories, assetNames: [], media: [], otherSlugs: [], ...extra });

const sentences = (n: number) => 'The cat sat on the mat. '.repeat(n);
const ok = { title: 'T', date: '2026-12-01', category: 'educational' };

/** Drafts that between them make every message runChecks can give an ordinary post. */
const BATTERY: { data: Record<string, unknown>; body: string; site: CheckSite }[] = [
  { data: {}, body: 'Plain words.', site: site('new-post') },
  {
    data: {
      draft: 'yes', featured: 'no', title: 'T', date: 'not-a-date', updated: 'later', category: 'nope', excerpt: 'x'.repeat(200),
      image: 'assets/posts/missing.webp', heroImage: 'http://example.org/h.webp', emailImage: 'http://example.org/e.webp', imageFocus: 500,
      tags: ['a', 'b', 'c', 'd', 'e', 'f'],
    },
    body: '## A\n\nWords.',
    site: site('Bad Slug'),
  },
  { data: { ...ok, label: 'nope' }, body: '## A', site: site('taken', { otherSlugs: ['taken'] }) },
  { data: { ...ok }, body: '## A', site: site('con') }, // a name Windows keeps for itself (the app's own check)
  { data: { ...ok, section: ['x'] }, body: '## A', site: site('a') },
  { data: { ...ok, label: 'results', section: ['nope'] }, body: '## A', site: site('b') },
  {
    data: { ...ok, date: '2099-01-01', imageFocus: 500, excerpt: 'Too short.', image: 'assets/img/x.webp', heroImage: 'assets/posts/h.webp', emailImage: 'assets/posts/e.webp' },
    body: [
      '## Part', '',
      'We delve into it — here — and there — and more — again.', '',
      'Studies show 10% and 20% and 30% and 40% and 50% of people.', '',
      'You will get rich fast with this plan.', '',
      'The old version said less.', '',
      'Read [this](https://mayobebros.com/post/x/) too.', '',
      '![](assets/posts/a.webp)', '',
      `![${'A very long description of a picture. '.repeat(5)}](assets/posts/b.webp)`, '',
      'Electrification organisationally internationalisation characteristically institutionalisation communication everywhere and everything continued indefinitely without any interruption whatsoever across the entire region for many many years and months.',
    ].join('\n'),
    site: site('c'),
  },
  { data: ok, body: sentences(700), site: site('d') }, // very long, one long paragraph
  { data: ok, body: `${sentences(30)}\n\n${sentences(30)}\n\n${sentences(30)}`, site: site('e') }, // three long paragraphs, under 900 words
  { data: ok, body: sentences(170), site: site('f') }, // between 900 and 1,200 words
  { data: ok, body: `${'and the cat sat on the mat '.repeat(6)}today.`, site: site('g') }, // one sentence of 43 words
];

const messages = () => BATTERY.flatMap((f) => {
  const r = runChecks(f.data, f.body, f.site);
  return [...r.errors, ...r.warnings];
});

describe('RULES: one entry per check', () => {
  it('every message of the battery matches exactly one rule', () => {
    for (const m of messages()) {
      const hits = RULES.filter((r) => r.match.test(m));
      expect(hits.map((r) => r.id), m).toHaveLength(1);
    }
  });

  it('every counted rule is made by the battery (no entry without a check behind it)', () => {
    const hit = new Set(messages().map((m) => ruleOf(m)));
    for (const r of RULES.filter((x) => x.counted !== false)) expect(hit.has(r.id), r.id).toBe(true);
  });

  it('ids are unique and M is the number of counted rules', () => {
    expect(new Set(RULES.map((r) => r.id)).size).toBe(RULES.length);
    expect(CHECK_TOTAL).toBe(RULES.filter((r) => r.counted !== false).length);
  });

  it('a check added to validate.mjs, lint.mjs or runChecks fails here until RULES is updated', () => {
    const count = (file: string, re: RegExp) => (readFileSync(file, 'utf8').match(re) ?? []).length;
    const validate = `${ROOT}scripts/lib/validate.mjs`;
    // checkPost's fail(...) and warn(...) calls, and parseDate's one errors.push (called for date and updated)
    expect(count(validate, /\b(?:fail|warn)\(`|\b(?:fail|warn)\('/g)).toBe(28);
    expect(count(validate, /errors\.push\(`/g)).toBe(1);
    expect(count(`${ROOT}scripts/lib/lint.mjs`, /\bw\.push\(/g)).toBe(18);
    const checks = readFileSync(fileURLToPath(new URL('../src/renderer/lib/checks.ts', import.meta.url)), 'utf8');
    const run = checks.slice(checks.indexOf('export function runChecks'), checks.indexOf('const FIELD_WORDS'));
    expect((run.match(/\badd\(`/g) ?? []).length).toBe(5);
    expect(RULES.length).toBe(24 + 6 + 18 + 5 + 1); // checkPost ordinary + checkPost app + lintPost + writing guide (its sources check is lintPost's) + the app's reserved-slug check
  });
});

describe('checksPassed: rules failed out of rules counted', () => {
  it('nothing failed: all passed', () => {
    expect(checksPassed({ errors: [], warnings: [] })).toEqual({ passed: CHECK_TOTAL, total: CHECK_TOTAL });
  });
  it('a rule with several messages fails once', () => {
    const r = { errors: ['"draft" must be true or false (found "x"); a post with any other value would be published', '"featured" must be true or false (found "y"); a post with any other value would be published'], warnings: ['image with missing/short alt text: a.webp', 'image with missing/short alt text: b.webp'] };
    expect(checksPassed(r)).toEqual({ passed: CHECK_TOTAL - 2, total: CHECK_TOTAL });
  });
  it('a rule outside the ordinary count, or a message no rule knows, adds a check of its own', () => {
    const r = { errors: ['unknown "app: x" (only "results" and "papers" exist)', 'something new'], warnings: [] };
    expect(checksPassed(r)).toEqual({ passed: CHECK_TOTAL, total: CHECK_TOTAL + 2 });
  });
  it('never below zero', () => {
    expect(checksPassed(messages().length ? { errors: messages(), warnings: [] } : { errors: [], warnings: [] }).passed).toBeGreaterThanOrEqual(0);
  });
});
