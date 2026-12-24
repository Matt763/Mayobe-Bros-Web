// The editor's quality panel runs the build's own checks (scripts/lib/validate.mjs checkPost, scripts/lib/lint.mjs
// lintPost) plus the writing guide's extras. For a real post its warnings must include every warning the build prints.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseFrontMatter } from '@site/frontmatter.mjs';
import { runChecks, locate, REQUIRED_SECTIONS, type CheckSite } from '../src/renderer/lib/checks';
import { withPublishDates } from '../src/renderer/lib/posts';

const ROOT = fileURLToPath(new URL('../site/', import.meta.url));
const categories = JSON.parse(readFileSync(`${ROOT}content/categories.json`, 'utf8'));
const assetNames = readdirSync(`${ROOT}assets/posts`);
const post = (slug: string) => parseFrontMatter(readFileSync(`${ROOT}content/posts/${slug}.md`, 'utf8')) as { data: Record<string, unknown>; body: string };
const site = (slug: string, extra: Partial<CheckSite> = {}): CheckSite => ({ slug, categories, assetNames, media: [], otherSlugs: [], ...extra });

// What `node scripts/build.mjs --check` (writes nothing) prints for these posts: "  ! content/posts/<file>: <message>".
const SLUGS = ['a-level-biology-topics-tanzania', 'tanzania-clean-cooking-strategy-lpg-charcoal', 'how-to-find-an-internship-in-tanzania-real-or-fake'];
// (warnings go to stderr, the summary to stdout)
const run = spawnSync(process.execPath, ['scripts/build.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' });
const buildOut = `${run.stdout}\n${run.stderr}`;
const buildWarnings = (slug: string) =>
  buildOut.split('\n').map((l) => /^ {2}! content\/posts\/([^:]+)\.md: (.*)$/.exec(l)).filter((m): m is RegExpExecArray => !!m && m[1] === slug).map((m) => m[2]);

describe('runChecks: the build\'s warnings for real posts', () => {
  for (const slug of SLUGS) {
    it(slug, () => {
      const { data, body } = post(slug);
      const r = runChecks(data, body, site(slug));
      expect(r.errors).toEqual([]);
      for (const w of buildWarnings(slug)) expect(r.warnings).toContain(w);
    });
  }
  it('the build printed warnings for at least one of them (the comparison is not empty)', () => {
    expect(SLUGS.flatMap(buildWarnings).length).toBeGreaterThan(0);
  });
});

describe('runChecks: errors and the writing guide', () => {
  const body = '## Intro\n\nShort text with a [source](https://example.org).\n';

  it('a new, unfinished draft: missing title, date and category are errors; a short body is a warning', () => {
    const r = runChecks({}, body, site('new-post'));
    expect(r.errors).toEqual(expect.arrayContaining(['missing "title"', 'missing "date" (YYYY-MM-DD)', 'missing "category"']));
    expect(r.warnings.some((w) => /^only \d+ words/.test(w))).toBe(true);
  });

  it('the three required sections, excerpt 120-160 characters, 3 to 5 tags', () => {
    const r = runChecks({ title: 'T', date: '2026-12-01', category: 'educational', excerpt: 'Too short.', tags: ['one'] }, body, site('t'));
    for (const s of REQUIRED_SECTIONS) expect(r.warnings).toContain(`no "${s}" section`);
    expect(r.warnings).toContain('excerpt is 10 characters; aim for 120 to 160');
    expect(r.warnings).toContain('1 tag; use 3 to 5');
    const ok = runChecks(
      { title: 'T', date: '2026-12-01', category: 'educational', excerpt: 'x'.repeat(140), tags: ['a', 'b', 'c'] },
      `${body}\n## Common questions\n\nQ\n\n## What to do next\n\nA\n\n## Sources and further reading\n\n- [x](https://example.org)\n`,
      site('t'),
    );
    expect(ok.warnings.filter((w) => /section|excerpt is|tag/.test(w))).toEqual([]);
  });

  it('a draft picture counts as existing; an unknown one is the build\'s error', () => {
    const data = { title: 'T', date: '2026-12-01', category: 'educational', image: 'assets/posts/brand-new.webp' };
    expect(runChecks(data, body, site('t')).errors).toContain('image file not found: assets/posts/brand-new.webp');
    expect(runChecks(data, body, site('t', { media: ['brand-new.webp'] })).errors).toEqual([]);
  });

  it('a slug used by another post is the build\'s error; a bad slug too', () => {
    const data = { title: 'T', date: '2026-12-01', category: 'educational' };
    expect(runChecks(data, body, site('taken', { otherSlugs: ['taken'] })).errors).toContain('slug "taken" is already used by taken.md');
    expect(runChecks(data, body, site('Bad Slug')).errors).toContain('slug "Bad Slug" must be lowercase letters, numbers and hyphens');
  });

  it('an unknown label in the category is an error', () => {
    const r = runChecks({ title: 'T', date: '2026-12-01', category: 'educational', label: 'nope' }, body, site('t'));
    expect(r.errors.some((e) => e.startsWith('unknown label "nope"'))).toBe(true);
  });
});

describe('runChecks on what the server will write: the dates are never a problem (owner, 2026-12-24)', () => {
  const body = '## Intro\n\nShort text with a [source](https://example.org).\n';
  const about = (r: { errors: string[]; warnings: string[] }) => [...r.errors, ...r.warnings].filter((m) => /\bdate\b|updated/.test(m));
  it('an old, missing, odd or far date of a draft raises nothing, for a new post and for one on the site', () => {
    const bad = [{}, { date: '2020-01-01' }, { date: 'soon', updated: 'later' }, { date: '2099-01-01', updated: '2099-01-01' }];
    for (const d of bad) {
      for (const onSite of [null, { date: '2026-04-13' }, { date: null }]) {
        const r = runChecks(withPublishDates({ title: 'T', category: 'educational', ...d }, onSite), body, site('t'));
        expect(about(r), JSON.stringify([d, onSite])).toEqual([]);
        expect(r.errors).toEqual([]);
      }
    }
  });
});

describe('locate: which field or line a message belongs to', () => {
  const body = 'Intro.\n\n## Part\n\n![x](assets/posts/a.webp)\n\nThis is a game-changer here.\n';
  it('front matter messages name their field', () => {
    expect(locate('missing "title"', body)).toEqual({ field: 'title' });
    expect(locate('missing "category"', body)).toEqual({ field: 'category' });
    expect(locate('unknown label "x" in category "y". Known: a', body)).toEqual({ field: 'label' });
    expect(locate('excerpt is 10 characters; aim for 120 to 160', body)).toEqual({ field: 'excerpt' });
    expect(locate('1 tag; use 3 to 5', body)).toEqual({ field: 'tags' });
    expect(locate('missing "imageAlt" for the featured image', body)).toEqual({ field: 'imageAlt' });
    expect(locate('slug "taken" is already used by taken.md', body)).toEqual({ field: 'slug' });
    expect(locate('image file not found: assets/posts/x.webp', body)).toEqual({ field: 'image' });
  });
  it('body messages give the line when it can be found', () => {
    expect(locate('image with missing/short alt text: assets/posts/a.webp', body)).toEqual({ field: 'body', line: 5 });
    expect(locate('AI-sounding phrases found: game-changer', body)).toEqual({ field: 'body', line: 7 });
    expect(locate('no "Common questions" section', body)).toEqual({ field: 'body' });
  });
});
