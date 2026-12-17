import { describe, it, expect } from 'vitest';
import { related, brokenLinks, searchLive, linkPath, linkMarkdown, liveRows } from '../src/renderer/lib/links';
import type { PostRow } from '../src/renderer/lib/posts';

const O = 'https://mayobebros.com';
const row = (p: Partial<PostRow>): PostRow => {
  const slug = p.slug ?? 's';
  const category = p.category === undefined ? 'educational' : p.category;
  const label = p.label === undefined ? null : p.label;
  return {
    slug, title: 'T', status: 'live', category, label, date: '2026-01-01', author: null, readOnly: false,
    url: `${O}/post/${category}/${label ? `${label}/` : ''}${slug}/`, ...p,
  };
};

const ROWS: PostRow[] = [
  row({ slug: 'same-cat-new', title: 'Exam timetable for parents', category: 'educational', label: 'news', date: '2026-05-01' }),
  row({ slug: 'same-label-old', title: 'Plan a week', category: 'educational', label: 'study-tips', date: '2025-01-01' }),
  row({ slug: 'same-label-new', title: 'Short revision blocks', category: 'educational', label: 'study-tips', date: '2026-02-01' }),
  row({ slug: 'words-only', title: 'Revision for small business owners', category: 'business-ideas', label: null, date: '2026-03-01' }),
  row({ slug: 'unrelated', title: 'Football boots', category: 'video-games', label: null, date: '2026-06-01' }),
  row({ slug: 'a-draft', title: 'Revision draft', status: 'draft', url: null, label: 'study-tips' }),
  row({ slug: 'how-to-revise', title: 'How to revise', label: 'study-tips', date: '2026-04-01' }),
];
const draft = { slug: 'how-to-revise', category: 'educational', label: 'study-tips', title: 'Revision with past papers' };

describe('related', () => {
  it('same label ranks above same category, then shared title words of 4+ letters; ties newest first', () => {
    const r = related(draft, ROWS).map((x) => x.slug);
    expect(r).toEqual(['same-label-new', 'same-label-old', 'same-cat-new', 'words-only']);
  });

  it('the draft itself never appears, nor drafts, nor rows without an address', () => {
    const r = related(draft, ROWS, 50).map((x) => x.slug);
    expect(r).not.toContain('how-to-revise');
    expect(r).not.toContain('a-draft');
    expect(r).not.toContain('unrelated');
  });

  it('a draft with no label or category still finds posts sharing a long title word; short words do not count', () => {
    const r = related({ slug: '', category: null, label: null, title: 'Revision tips' }, ROWS).map((x) => x.slug);
    expect(r).toEqual(['words-only', 'same-label-new']);
    expect(related({ slug: '', category: null, label: null, title: 'For a the' }, ROWS)).toEqual([]);
  });

  it('respects the limit', () => {
    expect(related(draft, ROWS, 2)).toHaveLength(2);
  });
});

describe('searchLive, linkPath, linkMarkdown', () => {
  it('search: live rows only, every word in the title or slug, accents and case ignored, newest first', () => {
    expect(searchLive('REVISION', ROWS).map((r) => r.slug)).toEqual(['words-only', 'same-label-new']);
    expect(searchLive('', ROWS).map((r) => r.slug)[0]).toBe('unrelated');
    expect(searchLive('zzqx', ROWS)).toEqual([]);
    expect(liveRows(ROWS).some((r) => r.status === 'draft')).toBe(false);
  });

  it('the link is root-relative like the site\'s own posts, and brackets in the text are escaped', () => {
    expect(linkPath(ROWS[1])).toBe('/post/educational/study-tips/same-label-old/');
    expect(linkMarkdown('Plan [a] week', '/post/x/')).toBe('[Plan \\[a\\] week](/post/x/)');
  });
});

describe('brokenLinks: every address the site really serves resolves (fix round 1, I-1)', () => {
  const R = [
    row({ slug: 'new-name', title: 'Renamed', category: 'educational', label: 'study-tips', aliases: ['old-name', 'older-name'] }),
    row({ slug: 'no-label', title: 'No label', category: 'business-ideas', label: null, aliases: ['was-here'] }),
  ];
  it('the short form /post/<category>/<slug>/ of a labelled post', () => {
    expect(brokenLinks('[a](/post/educational/new-name/)', R)).toEqual([]);
    expect(brokenLinks(`[a](${O}/post/educational/new-name)`, R)).toEqual([]);
  });
  it('an alias, in both forms the build writes (/post/<cat>/<alias>/ and /post/<cat>/<label>/<alias>/)', () => {
    expect(brokenLinks('[a](/post/educational/old-name/)\n[b](/post/educational/study-tips/older-name/#x)\n[c](/post/business-ideas/was-here/)', R)).toEqual([]);
  });
  it('the all-articles listing /post/ and its pages /post/page/N/', () => {
    expect(brokenLinks('[all](/post/) [p2](/post/page/2/) [p3](https://mayobebros.com/post/page/3)', R)).toEqual([]);
  });
  it('a genuinely missing path is still reported (an alias under another category is not served)', () => {
    expect(brokenLinks('[a](/post/business-ideas/old-name/)\n[b](/post/educational/study-tips/missing/)\n[c](/post/page/x/)', R)).toEqual([
      { line: 1, href: '/post/business-ideas/old-name/' },
      { line: 2, href: '/post/educational/study-tips/missing/' },
      { line: 3, href: '/post/page/x/' },
    ]);
  });
  it('links inside an indented (4-space or tab) block are not read; an indented line inside a list still is', () => {
    const body = ['Text.', '', '    [x](/post/in/indented/block/)', '\t[y](/post/in/tab/block/)', '', '- item', '', '    [z](/post/in/list/item/)'].join('\n');
    expect(brokenLinks(body, R)).toEqual([{ line: 8, href: '/post/in/list/item/' }]);
  });
});

describe('brokenLinks', () => {
  it('finds a /post/x/y/missing/ on line 3 and ignores https://example.com', () => {
    const body = 'Intro with a [good one](/post/educational/study-tips/same-label-old/).\n\nSee [this](/post/x/y/missing/) and [that](https://example.com).';
    expect(brokenLinks(body, ROWS)).toEqual([{ line: 3, href: '/post/x/y/missing/' }]);
  });

  it('absolute site links, a missing trailing slash, a #fragment or a ?query still resolve', () => {
    const body = [
      `[a](${O}/post/educational/study-tips/same-label-old/)`,
      '[b](/post/educational/study-tips/same-label-old)',
      '[c](/post/educational/study-tips/same-label-old/#part)',
      '[d](/post/educational/study-tips/same-label-old/?utm_source=x)',
      `[e](${O}/post/educational/news/same-cat-new "Title")`,
      `[gone](${O}/post/educational/gone/)`,
    ].join('\n');
    expect(brokenLinks(body, ROWS)).toEqual([{ line: 6, href: `${O}/post/educational/gone/` }]);
  });

  it('a link to a draft is broken; links inside fenced blocks and inline code are not read', () => {
    const body = [
      '[d](/post/educational/study-tips/a-draft/)',
      '```',
      '[x](/post/in/a/fence/)',
      '```',
      'Write `[y](/post/in/inline/)` like this.',
      '~~~md',
      '[z](/post/also/fenced/)',
      '~~~',
      '[after](/post/after/fence/)',
    ].join('\n');
    expect(brokenLinks(body, ROWS)).toEqual([
      { line: 1, href: '/post/educational/study-tips/a-draft/' },
      { line: 9, href: '/post/after/fence/' },
    ]);
  });

  it('other paths of the site and pictures are not post links', () => {
    expect(brokenLinks('[a](/about/) ![p](/assets/posts/x.webp) [b](/category/educational/)', ROWS)).toEqual([]);
  });
});
