// The SEO score of the Wildlife editor (lib/seoScore.ts), as the owner's old Wildlife CMS counted it: the inline
// "Score: n/100" and the ring of seven metrics. Every rule is tested at its edges.
import { describe, it, expect } from 'vitest';
import { inlineScore, seoMetrics, type SeoMetric } from '../src/renderer/lib/seoScore';
import { bodyStats } from '../src/renderer/lib/wildlife';

const chars = (n: number) => 'a'.repeat(n);
const words = (n: number, w = 'lion') => `<p>${Array(n).fill(w).join(' ')}</p>`;
const none = { title: '', description: '', slug: '', cover: '', words: 0 };

describe('inlineScore', () => {
  it('is 0 and red for an empty post', () => {
    expect(inlineScore(none)).toEqual({ score: 0, tone: 'fix' });
  });

  it('title: 20 points from 40 to 70 characters, 8 outside, 0 when empty', () => {
    const s = (n: number) => inlineScore({ ...none, title: chars(n) }).score;
    expect(s(0)).toBe(0);
    expect(s(1)).toBe(8);
    expect(s(39)).toBe(8);
    expect(s(40)).toBe(20);
    expect(s(70)).toBe(20);
    expect(s(71)).toBe(8);
    expect(inlineScore({ ...none, title: '   ' }).score).toBe(0);
  });

  it('description: 20 points from 100 to 170 characters, 8 outside, 0 when empty', () => {
    const s = (n: number) => inlineScore({ ...none, description: chars(n) }).score;
    expect(s(0)).toBe(0);
    expect(s(99)).toBe(8);
    expect(s(100)).toBe(20);
    expect(s(170)).toBe(20);
    expect(s(171)).toBe(8);
  });

  it('slug 10 points, cover 15', () => {
    expect(inlineScore({ ...none, slug: 'african-lion' }).score).toBe(10);
    expect(inlineScore({ ...none, cover: 'https://example.org/a.jpg' }).score).toBe(15);
    expect(inlineScore({ ...none, cover: '  ' }).score).toBe(0);
  });

  it('words: 5 for any, 15 from 100, 35 from 300', () => {
    const s = (n: number) => inlineScore({ ...none, words: n }).score;
    expect(s(0)).toBe(0);
    expect(s(1)).toBe(5);
    expect(s(99)).toBe(5);
    expect(s(100)).toBe(15);
    expect(s(299)).toBe(15);
    expect(s(300)).toBe(35);
  });

  it('adds up to 100', () => {
    expect(inlineScore({ title: chars(55), description: chars(155), slug: 'a', cover: 'https://example.org/a.jpg', words: 1500 })).toEqual({ score: 100, tone: 'good' });
  });

  it('is green from 70, amber from 40, red under', () => {
    // 20 + 20 + 10 + 15 + 5 = 70
    expect(inlineScore({ title: chars(40), description: chars(100), slug: 'a', cover: 'c', words: 1 })).toEqual({ score: 70, tone: 'good' });
    // 20 + 8 + 10 + 15 + 15 = 68
    expect(inlineScore({ title: chars(40), description: chars(99), slug: 'a', cover: 'c', words: 100 })).toEqual({ score: 68, tone: 'ok' });
    // 20 + 20 = 40
    expect(inlineScore({ ...none, title: chars(40), description: chars(100) })).toEqual({ score: 40, tone: 'ok' });
    // 20 + 8 + 10 = 38
    expect(inlineScore({ ...none, title: chars(40), description: chars(5), slug: 'a' })).toEqual({ score: 38, tone: 'fix' });
  });
});

const empty = { title: '', metaTitle: '', description: '', keywords: '', cover: '', body: '' };
const metric = (input: Partial<typeof empty>, id: string): SeoMetric => {
  const m = seoMetrics({ ...empty, ...input }).metrics.find((x) => x.id === id);
  if (!m) throw new Error(`no metric ${id}`);
  return m;
};
const rate = (input: Partial<typeof empty>, id: string) => metric(input, id).rate;

describe('seoMetrics', () => {
  it('gives the seven metrics in order, each with a label, a value and a target', () => {
    const r = seoMetrics(empty);
    expect(r.metrics.map((m) => m.id)).toEqual(['title', 'description', 'words', 'sections', 'images', 'links', 'density']);
    expect(r.metrics.map((m) => m.label)).toEqual(['Title length', 'Meta description', 'Word count', 'H2 sections', 'Images', 'Links', 'Keyword density']);
    for (const m of r.metrics) {
      expect(m.value).not.toBe('');
      expect(m.want).not.toBe('');
    }
  });

  it('an empty post: every metric is Fix, 25, "Needs attention"', () => {
    const r = seoMetrics(empty);
    expect(r.metrics.every((m) => m.rate === 'fix')).toBe(true);
    expect(r.score).toBe(25);
    expect(r.caption).toBe('Needs attention');
  });

  it('title length: Good 50 to 60, OK 30 to 70', () => {
    const r = (n: number) => rate({ title: chars(n) }, 'title');
    expect([29, 30, 49, 50, 60, 61, 70, 71].map(r)).toEqual(['fix', 'ok', 'ok', 'good', 'good', 'ok', 'ok', 'fix']);
    expect(metric({ title: chars(57) }, 'title').value).toBe('57 characters');
    expect(metric({ title: 'a' }, 'title').value).toBe('1 character');
    expect(metric({}, 'title').want).toBe('50 to 60 characters');
  });

  it('the search title is measured when there is one, else the title', () => {
    expect(rate({ title: chars(10), metaTitle: chars(55) }, 'title')).toBe('good');
    expect(rate({ title: chars(55), metaTitle: chars(10) }, 'title')).toBe('fix');
    expect(rate({ title: chars(55), metaTitle: '   ' }, 'title')).toBe('good');
  });

  it('meta description: Good 150 to 160, OK 100 to 170', () => {
    const r = (n: number) => rate({ description: chars(n) }, 'description');
    expect([99, 100, 149, 150, 160, 161, 170, 171].map(r)).toEqual(['fix', 'ok', 'ok', 'good', 'good', 'ok', 'ok', 'fix']);
    expect(metric({ description: chars(155) }, 'description').value).toBe('155 characters');
    expect(metric({}, 'description').want).toBe('150 to 160 characters');
  });

  it('word count: Good from 1500, OK from 600, counted as the editor counts', () => {
    const r = (n: number) => rate({ body: words(n) }, 'words');
    expect([599, 600, 1499, 1500].map(r)).toEqual(['fix', 'ok', 'ok', 'good']);
    expect(metric({ body: words(1507) }, 'words').value).toBe('1,507 words');
    expect(metric({ body: words(1) }, 'words').value).toBe('1 word');
    // tables and the sources are left out, as bodyStats leaves them out
    const body = `${words(600)}<table><tr><td>${Array(50).fill('x').join(' ')}</td></tr></table><h2>Sources</h2>${words(50)}`;
    expect(bodyStats(body).words).toBe(600);
    expect(metric({ body }, 'words').value).toBe('600 words');
  });

  it('H2 sections: Good from 6, OK from 3', () => {
    const r = (n: number) => rate({ body: '<h2>Part</h2>'.repeat(n) + '<h3>not one</h3>' }, 'sections');
    expect([2, 3, 5, 6].map(r)).toEqual(['fix', 'ok', 'ok', 'good']);
    expect(metric({ body: '<h2 id="a">A</h2><H2>B</H2>' }, 'sections').value).toBe('2 sections');
    expect(metric({ body: '<h2>A</h2>' }, 'sections').value).toBe('1 section');
  });

  it('images: the pictures in the text plus the cover; Good from 4, OK from 1', () => {
    const img = '<img src="/media/inline/a.jpg" alt="A">';
    expect(rate({}, 'images')).toBe('fix');
    expect(rate({ cover: 'https://example.org/a.jpg' }, 'images')).toBe('ok');
    expect(rate({ body: img }, 'images')).toBe('ok');
    expect(rate({ body: img.repeat(3) }, 'images')).toBe('ok');
    expect(rate({ body: img.repeat(3), cover: 'https://example.org/a.jpg' }, 'images')).toBe('good');
    expect(rate({ body: img.repeat(4) }, 'images')).toBe('good');
    expect(metric({ body: img.repeat(2), cover: 'c' }, 'images').value).toBe('3 images');
    expect(metric({ cover: 'c' }, 'images').value).toBe('1 image');
  });

  it('links: Good from 5, OK from 2', () => {
    const a = '<a href="https://example.org/">source</a> ';
    const r = (n: number) => rate({ body: a.repeat(n) + '<abbr title="x">x</abbr><article></article>' }, 'links');
    expect([1, 2, 4, 5].map(r)).toEqual(['fix', 'ok', 'ok', 'good']);
    expect(metric({ body: a.repeat(2) }, 'links').value).toBe('2 links');
    expect(metric({ body: a }, 'links').value).toBe('1 link');
  });

  // n words in all, of which `hits` times the keyword
  const withKeyword = (total: number, hits: number, kw = 'lion') => {
    const kwWords = kw.split(' ').length;
    return `<p>${[...Array(hits).fill(kw), ...Array(total - hits * kwWords).fill('grass')].join(' ')}</p>`;
  };

  it('keyword density: with no keyword it is Fix with a note', () => {
    for (const keywords of ['', '   ', ' , lion']) {
      const m = metric({ keywords, body: words(100) }, 'density');
      expect(m.rate).toBe('fix');
      expect(m.value).toBe('Add a keyword first.');
    }
  });

  it('keyword density: Good 0.8 to 2.5 %, OK 0.3 to 4 %', () => {
    const r = (hits: number) => rate({ keywords: 'lion, savanna', body: withKeyword(1000, hits) }, 'density');
    // 2 → 0.2 %, 3 → 0.3 %, 7 → 0.7 %, 8 → 0.8 %, 25 → 2.5 %, 26 → 2.6 %, 40 → 4 %, 41 → 4.1 %
    expect([2, 3, 7, 8, 25, 26, 40, 41].map(r)).toEqual(['fix', 'ok', 'ok', 'good', 'good', 'ok', 'ok', 'fix']);
    expect(metric({ keywords: 'lion', body: withKeyword(1000, 12) }, 'density').value).toBe('1.2 %');
    expect(metric({ keywords: 'lion', body: withKeyword(1000, 0) }, 'density').value).toBe('0 %');
    expect(metric({ keywords: 'lion' }, 'density').want).toBe('0.8 to 2.5 %');
  });

  it('keyword density: only the first keyword, any case, a phrase counts its words', () => {
    expect(metric({ keywords: 'savanna, lion', body: withKeyword(1000, 12) }, 'density').value).toBe('0 %');
    expect(metric({ keywords: 'LION', body: withKeyword(1000, 12) }, 'density').value).toBe('1.2 %');
    expect(metric({ keywords: 'Lion', body: withKeyword(1000, 12).replace(/lion/g, 'LiOn') }, 'density').value).toBe('1.2 %');
    // 10 times a phrase of two words in 1000 words: 2 %
    expect(metric({ keywords: 'African  lion, cats', body: withKeyword(1000, 10, 'african lion') }, 'density').value).toBe('2 %');
    // the phrase is found across a tag and a line end
    expect(metric({ keywords: 'african lion', body: `<p><em>African</em>\nlion ${Array(98).fill('grass').join(' ')}</p>` }, 'density').value).toBe('2 %');
  });

  it('keyword density: a text with no words is 0 %, never a division by nothing', () => {
    const m = metric({ keywords: 'lion', body: '' }, 'density');
    expect(m.value).toBe('0 %');
    expect(m.rate).toBe('fix');
  });

  it('the score is the mean of the seven rates, rounded, with its caption', () => {
    const img = '<img src="/media/inline/a.jpg" alt="A">';
    const a = '<a href="https://example.org/">source</a> ';
    const best = {
      title: chars(55), metaTitle: '', description: chars(155), keywords: 'lion', cover: 'https://example.org/a.jpg',
      body: '<h2>Part</h2>'.repeat(6) + img.repeat(3) + a.repeat(5) + withKeyword(1500, 20),
    };
    const top = seoMetrics(best);
    expect(top.metrics.map((m) => m.rate)).toEqual(Array(7).fill('good'));
    expect(top).toMatchObject({ score: 100, caption: 'Excellent' });
    // six Good and one Fix: (600 + 25) / 7 = 89.3
    expect(seoMetrics({ ...best, keywords: '' })).toMatchObject({ score: 89, caption: 'Excellent' });
    // five Good, one OK, one Fix: 585 / 7 = 83.6
    expect(seoMetrics({ ...best, keywords: '', title: chars(40) })).toMatchObject({ score: 84, caption: 'Solid foundation' });
    // seven OK: 60
    const middle = {
      title: chars(40), metaTitle: '', description: chars(120), keywords: 'lion', cover: '',
      body: '<h2>Part</h2>'.repeat(3) + img + a.repeat(2) + withKeyword(600, 2),
    };
    expect(seoMetrics(middle).metrics.map((m) => m.rate)).toEqual(Array(7).fill('ok'));
    expect(seoMetrics(middle)).toMatchObject({ score: 60, caption: 'Solid foundation' });
    // six OK and one Fix: 385 / 7 = 55
    expect(seoMetrics({ ...middle, keywords: '' })).toMatchObject({ score: 55, caption: 'Needs attention' });
  });

  it('stays quick on a 200 KB text', () => {
    const body = ('<h2>Part</h2><p>' + 'the lion walks over the grass at dawn '.repeat(40) + '</p>').repeat(130);
    expect(body.length).toBeGreaterThan(200_000);
    const t = performance.now();
    seoMetrics({ ...empty, keywords: 'lion', body });
    expect(performance.now() - t).toBeLessThan(250);
  });
});
