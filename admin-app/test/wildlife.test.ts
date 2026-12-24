// The "wildlife" kind of website in the app (src/renderer/lib/wildlife.ts): the facts of an article, the address it will have,
// what a publish still needs, and the safe preview of its HTML body. The server checks everything again (cms-worker/src/wildlife.js).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  IUCN_NAMES, text, listOf, faqOf, slugFromTitle, bodyStats, articlePath, missingForPublish, previewHtml, coverShown, PICTURE_ORIGINS, COVER_HOSTS, cleanFacts, splitList, SNIPPETS, labelNameOf, liveKey, olderLiveKeys, insertSnippet,
} from '../src/renderer/lib/wildlife';
import type { Site } from '../src/renderer/lib/posts';

const SITE: Site = {
  headOid: 'a'.repeat(40),
  kind: 'wildlife',
  iucn: ['', 'NE', 'DD', 'LC', 'NT', 'VU', 'EN', 'CR', 'EW', 'EX'],
  categories: [
    { slug: 'animals', name: 'Animals', labels: [{ name: 'Mammals', slug: 'mammals' }, { name: 'IUCN Red List', slug: 'iucn-redlist' }] },
    { slug: 'posts', name: 'Posts', labels: [] },
  ],
  authors: [],
  tags: [],
  assetNames: [],
};
const FULL = {
  title: 'Lion (Panthera leo)', category: 'animals', label: 'Mammals', excerpt: 'The lion lives in prides.', description: 'How lions live and hunt.',
  cover: 'https://upload.wikimedia.org/x/lion.jpg', coverCaption: 'Photo: A. Person, CC BY-SA 4.0',
};

describe('facts', () => {
  it('reads text, lists and questions, whatever is stored', () => {
    expect(text({ title: 'A' }, 'title')).toBe('A');
    expect(text({ title: 4 }, 'title')).toBe('');
    expect(listOf({ tags: ['a', 3, 'b'] }, 'tags')).toEqual(['a', 'b']);
    expect(listOf({}, 'tags')).toEqual([]);
    expect(faqOf({ faq: [{ q: 'Q', a: 'A' }, { q: 1 }, 'x'] })).toEqual([{ q: 'Q', a: 'A' }]);
  });

  it('every Red List status has a name', () => {
    for (const k of SITE.iucn!) expect(IUCN_NAMES[k], k).toBeTruthy();
  });

  it('splits a typed list on commas and new lines, without empty or repeated items', () => {
    expect(splitList('lion,  big cats\nlion, ,savanna')).toEqual(['lion', 'big cats', 'savanna']);
  });

  it('cleanFacts keeps only what the server takes, in its shapes', () => {
    const out = cleanFacts({ title: ' Lion ', date: '2026-01-01', author: 'X', tags: ['a', ''], faq: [{ q: ' Q ', a: 'A', x: 1 }, { q: '', a: '' }], palette: ['#0C4A1A'], iucn: 'VU' });
    expect(out).toEqual({ title: ' Lion ', tags: ['a'], faq: [{ q: ' Q ', a: 'A' }], palette: ['#0C4A1A'], iucn: 'VU' });
  });

  it('labelNameOf finds a label the way the site does (by the slug made from its name)', () => {
    expect(labelNameOf(SITE, 'animals', 'IUCN Redlist')).toBe('IUCN Red List');
    expect(labelNameOf(SITE, 'animals', 'Mammals')).toBe('Mammals');
    expect(labelNameOf(SITE, 'animals', 'Birds')).toBe('');
  });
});

describe('slugFromTitle', () => {
  it('makes lowercase words and hyphens', () => {
    expect(slugFromTitle('Lion (Panthera leo): the King?')).toBe('lion-panthera-leo-the-king');
    expect(slugFromTitle('  Émeu d’Australie  ')).toBe('emeu-d-australie');
    expect(slugFromTitle('---')).toBe('');
    expect(slugFromTitle('a'.repeat(140)).length).toBe(100);
    expect(slugFromTitle(`${'a'.repeat(99)} b`)).toBe('a'.repeat(99));
  });
});

describe('bodyStats', () => {
  it('counts words as the site does: no tags, no tables or figures, nothing after Sources', () => {
    const body = '<h2>Intro</h2><p>One two three.</p><table><tr><td>not counted here</td></tr></table><figure class="inline-figure"><figcaption>nor this</figcaption></figure><h2>Sources</h2><p>a b c d</p>';
    expect(bodyStats(body)).toEqual({ words: 4, minutes: 1 });
    expect(bodyStats('').words).toBe(0);
    expect(bodyStats(`<p>${'word '.repeat(460)}</p>`).minutes).toBe(2);
  });
});

describe('articlePath', () => {
  it('is /category/label/slug/ with the label slug of the site', () => {
    expect(articlePath(SITE, { category: 'animals', label: 'IUCN Red List' }, 'tiger')).toBe('/animals/iucn-redlist/tiger/');
    expect(articlePath(SITE, { category: 'posts' }, 'news')).toBe('/posts/news/');
    expect(articlePath(SITE, {}, 'news')).toBeNull();
    expect(articlePath(SITE, { category: 'animals' }, '')).toBeNull();
  });
});

describe('missingForPublish', () => {
  it('names each thing a published article needs', () => {
    const all = missingForPublish({}, '', 'x', SITE).map((m) => m.field);
    expect(all).toEqual(['title', 'category', 'excerpt', 'description', 'cover', 'coverCaption', 'body']);
    expect(missingForPublish(FULL, '<p>Text</p>', 'lion', SITE)).toEqual([]);
  });

  it('asks for a label when the category has labels, a slug, and an https cover', () => {
    const noLabel = missingForPublish({ ...FULL, label: '' }, '<p>x</p>', 'lion', SITE);
    expect(noLabel.map((m) => m.field)).toEqual(['label']);
    expect(missingForPublish({ ...FULL, category: 'posts', label: '' }, '<p>x</p>', 'lion', SITE)).toEqual([]);
    expect(missingForPublish(FULL, '<p>x</p>', '', SITE).map((m) => m.field)).toEqual(['slug']);
    expect(missingForPublish({ ...FULL, cover: 'http://x.org/a.jpg' }, '<p>x</p>', 'lion', SITE).map((m) => m.field)).toEqual(['cover']);
  });

  it('its words follow the app rules', () => {
    for (const m of missingForPublish({}, '', '', SITE)) expect(m.m).not.toMatch(/sorry|please|!|\bcode\b/i);
  });
});

describe('previewHtml', () => {
  it('keeps what the site\'s articles are made of', () => {
    const body = '<h2>Intro</h2>\n<p>A <strong>big</strong> <em>cat</em>.</p>\n<blockquote class="wu-funfact"><p>Fact</p></blockquote>\n<div class="table-wrap"><table class="wu-table"><thead><tr><th scope="col">A</th></tr></thead><tbody><tr><td colspan="2">1</td></tr></tbody></table></div>';
    expect(previewHtml(body)).toBe(body);
  });

  it('never lets a script, a handler, a style or an unknown tag through', () => {
    const out = previewHtml('<p onclick="x()" style="color:red" class="evil wu-funfact">Hi</p><script>alert(1)</script><iframe src="https://x.org"></iframe><svg onload="x()"></svg>');
    expect(out).not.toMatch(/<script|<iframe|<svg|evil/i);
    expect(out).not.toMatch(/<[a-z][^<>]*\s(?:onclick|onload|style)=/i); // no tag carries them (as text they are harmless)
    expect(out).toContain('<p>Hi</p>');
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('a tag written in an odd way is shown as text, not run', () => {
    const out = previewHtml("<IMG SRC=x onerror=alert(1)><p data-x='1'>a < b</p><a href=javascript:alert(1)>x</a>");
    expect(out).not.toMatch(/<img|<a\b/i);
    expect(out).toContain('&lt;IMG SRC=x onerror=alert(1)&gt;');
    expect(out).toContain('a &lt; b');
  });

  it('a link shows where it goes and is not followed from the preview', () => {
    const out = previewHtml('<p><a href="https://www.iucnredlist.org/" target="_blank" rel="noopener">Red List</a> <a href="javascript:alert(1)">bad</a></p>');
    expect(out).toContain('<a class="pv-link" title="https://www.iucnredlist.org/">Red List</a>');
    expect(out).not.toContain('href');
    expect(out).not.toContain('javascript');
  });

  it('a picture is named, never loaded', () => {
    const out = previewHtml('<figure class="inline-figure"><img src="/media/inline/lion-pride.webp" alt="A pride &amp; cubs" width="800" height="450"><figcaption>Credit</figcaption></figure>');
    expect(out).toBe('<figure class="inline-figure"><span class="pv-pic">Picture: A pride &amp; cubs (lion-pride.webp)</span><figcaption>Credit</figcaption></figure>');
    expect(previewHtml('<img src="https://evil.example/x.png" alt="x">')).not.toMatch(/src|evil/);
  });

  it('with the site named, a picture kept on the site is loaded from it and nothing else is', () => {
    const W = 'https://www.wildlifeuniverse.org';
    expect(previewHtml('<img src="/media/inline/lion-pride.webp" alt="A pride &amp; cubs" width="800" height="450">', W))
      .toBe('<img class="pv-img" src="https://www.wildlifeuniverse.org/media/inline/lion-pride.webp" alt="A pride &amp; cubs" loading="lazy" decoding="async">');
    for (const src of ['https://evil.example/x.png', '//evil.example/x.png', '/media/inline/../x.png', '/media/inline/a.png?x=1', 'data:image/png;base64,AA']) {
      expect(previewHtml(`<img src="${src}" alt="x">`, W), src).not.toMatch(/<img|evil|data:/);
    }
    // a website the app does not show pictures of: named, as before
    expect(previewHtml('<img src="/media/inline/a.webp" alt="x">', 'https://evil.example')).not.toMatch(/<img|evil/);
  });

  it('a cover is shown only from where covers are kept, and the window policy names the same places', () => {
    expect(coverShown('https://upload.wikimedia.org/wikipedia/commons/a/ab/Lion.jpg')).toBe('https://upload.wikimedia.org/wikipedia/commons/a/ab/Lion.jpg');
    expect(coverShown('https://live.staticflickr.com/1/2_b.jpg')).not.toBeNull();
    for (const bad of ['', 'http://upload.wikimedia.org/a.jpg', 'https://evil.example/a.jpg', 'https://upload.wikimedia.org.evil.example/a.jpg',
      'https://user@upload.wikimedia.org/a.jpg', 'https://upload.wikimedia.org:8443/a.jpg', 'https://upload.wikimedia.org/a b.jpg', 'https://upload.wikimedia.org/a".jpg']) {
      expect(coverShown(bad), bad).toBeNull();
    }
    const html = readFileSync(fileURLToPath(new URL('../src/renderer/index.html', import.meta.url)), 'utf8');
    const img = /img-src ([^;]+);/.exec(html)![1].split(' ');
    for (const o of PICTURE_ORIGINS) expect(img).toContain(o);
    for (const h of COVER_HOSTS) expect(img).toContain(`https://${h}`);
    // and nothing more than those, the first website and the app's own files
    expect(img.filter((x) => x.startsWith('https://')).sort()).toEqual([...new Set(['https://mayobebros.com', ...COVER_HOSTS.map((h) => `https://${h}`), ...PICTURE_ORIGINS])].sort());
  });

  it('quotes inside an attribute cannot break out', () => {
    const out = previewHtml('<a href="https://x.org/?a=1&quot;onmouseover=&quot;x" title="t">l</a><abbr title="a &lt;b&gt;">x</abbr>');
    expect(out).not.toMatch(/onmouseover="|<b>/);
    expect(out).toContain('<abbr title="a &lt;b&gt;">x</abbr>');
  });

  it('comments are shown as text', () => {
    expect(previewHtml('<!-- note --><p>x</p>')).toBe('&lt;!-- note --&gt;<p>x</p>');
  });
});

describe('SNIPPETS', () => {
  it('every block the toolbar inserts is something the preview keeps whole', () => {
    expect(SNIPPETS.length).toBeGreaterThan(5);
    for (const s of SNIPPETS) {
      const html = s.html.replace(/\|/g, '');
      const out = previewHtml(html);
      expect(out.replace(/<a class="pv-link" title="[^"]*">/g, '<a>').replace(/<span class="pv-pic">[^<]*<\/span>/g, '<img>'), s.id).not.toContain('&lt;');
      expect(s.label).not.toMatch(/sorry|please|!|\bcode\b/i);
    }
    expect(new Set(SNIPPETS.map((s) => s.id)).size).toBe(SNIPPETS.length);
  });
});

describe('the copy of a published post kept on this computer', () => {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  it('is kept under the version of the post it was written on', () => {
    expect(liveKey('lion', A)).toBe('live-lion@aaaaaaaaaaaa');
    expect(liveKey('lion', A)).not.toBe(liveKey('lion', B));
    expect(liveKey('lion', null)).toBe('live-lion@none');
  });
  it('a copy written on another version is found, and only of this post on this site', () => {
    const P = 'mb-admin-draft@wildlife:';
    const keys = [`${P}live-lion@aaaaaaaaaaaa`, `${P}live-lion@bbbbbbbbbbbb`, `${P}live-lion-cub@aaaaaaaaaaaa`, `mb-admin-draft-live-lion@aaaaaaaaaaaa`, `${P}new`];
    expect(olderLiveKeys(keys, P, 'lion', B)).toEqual([`${P}live-lion@aaaaaaaaaaaa`]);
    expect(olderLiveKeys(keys, P, 'lion', 'c'.repeat(40))).toEqual([`${P}live-lion@aaaaaaaaaaaa`, `${P}live-lion@bbbbbbbbbbbb`]);
    expect(olderLiveKeys([`${P}live-lion@aaaaaaaaaaaa`], P, 'lion', A)).toEqual([]);
  });
});

describe('insertSnippet', () => {
  it('puts the block at the cursor and the selected words inside it', () => {
    expect(insertSnippet('ab', 1, 1, '<p>|</p>')).toEqual({ body: 'a<p></p>b', cursor: 4 });
    expect(insertSnippet('one two', 4, 7, '<strong>|</strong>')).toEqual({ body: 'one <strong>two</strong>', cursor: 15 });
    expect(insertSnippet('x', 9, 3, '<br>')).toEqual({ body: 'x<br>', cursor: 5 });
  });
});
