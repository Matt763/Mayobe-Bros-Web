import { describe, it, expect } from 'vitest';
import { shareText, shareImage, cutExcerpt, trackedUrl, EXCERPT_MAX } from '../src/renderer/lib/share';

const graphemes = (s: string) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].map((g) => g.segment);
const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const URL_ = 'https://mayobebros.com/post/educational/study-tips/how-to-revise/';
const post = (p: Partial<{ title: string; excerpt: string; url: string; slug: string }> = {}) => ({
  title: 'How to revise for Form Four', excerpt: 'A short excerpt.', url: URL_, slug: 'how-to-revise', ...p,
});

describe('cutExcerpt', () => {
  it('a 200-character excerpt is cut at a word boundary to at most 93 characters ending in "..."', () => {
    const long = ('Revision works best in short daily blocks with past papers, rest and a plan that you can keep. ').repeat(3).slice(0, 200);
    expect(long.length).toBe(200);
    const cut = cutExcerpt(long);
    expect(cut.length).toBeLessThanOrEqual(93);
    expect(cut.endsWith('...')).toBe(true);
    const kept = cut.slice(0, -3);
    expect(long.startsWith(kept)).toBe(true);
    // a word boundary: what follows the kept text in the original is a space
    expect(long[kept.length]).toBe(' ');
    expect(kept).toBe(kept.trimEnd());
  });

  it('an excerpt of 90 characters or fewer is left as it is', () => {
    const s = 'x'.repeat(EXCERPT_MAX);
    expect(cutExcerpt(s)).toBe(s);
    expect(cutExcerpt('  Two   spaces  ')).toBe('Two spaces');
  });

  it('never cuts inside an emoji or a Swahili letter with a combining mark', () => {
    // the 90th character falls on a family emoji (several code points) and a letter with a combining mark
    const base = 'Wanafunzi wa kidato cha nne wanaweza kujisomea kila siku kwa ratiba fupi yenye mapumziko';
    const withEmoji = `${base.slice(0, 88)}👨‍👩‍👧‍👦👨‍👩‍👧‍👦 na zaidi kwa wiki nzima ya mitihani`;
    const withMark = `${base.slice(0, 88)}ééé na zaidi kwa wiki nzima ya mitihani`;
    for (const s of [withEmoji, withMark]) {
      const cut = cutExcerpt(s);
      expect(loneSurrogate.test(cut)).toBe(false);
      expect(graphemes(cut).length).toBeLessThanOrEqual(93);
      expect(cut.endsWith('...')).toBe(true);
      // every grapheme of the kept text is a whole grapheme of the original
      const kept = graphemes(cut.slice(0, -3));
      expect(graphemes(s).slice(0, kept.length)).toEqual(kept);
      expect(cut.slice(0, -3).normalize('NFC').endsWith('́')).toBe(false);
    }
    // one long word with no space: cut at 90 whole graphemes
    const word = '😀'.repeat(120);
    const cut = cutExcerpt(word);
    expect(graphemes(cut).length).toBe(93);
    expect(loneSurrogate.test(cut)).toBe(false);
  });
});

describe('shareText', () => {
  it('title, a blank line, the excerpt, a blank line, the url with the exact UTM parameters', () => {
    const t = shareText(post(), 'whatsapp');
    expect(t).toBe(`How to revise for Form Four\n\nA short excerpt.\n\n${URL_}?utm_source=whatsapp&utm_medium=social&utm_campaign=how-to-revise`);
    const f = shareText(post(), 'facebook');
    expect(f.split('\n\n')[2]).toBe(`${URL_}?utm_source=facebook&utm_medium=social&utm_campaign=how-to-revise`);
  });

  it('the url carries exactly utm_source=whatsapp&utm_medium=social&utm_campaign=<slug>', () => {
    const t = shareText(post({ slug: 'jobs-for-pcb-combination' }), 'whatsapp');
    const u = new URL(t.split('\n\n').pop()!);
    expect([...u.searchParams.keys()]).toEqual(['utm_source', 'utm_medium', 'utm_campaign']);
    expect(u.search).toBe('?utm_source=whatsapp&utm_medium=social&utm_campaign=jobs-for-pcb-combination');
  });

  it('Swahili and emoji titles pass through unchanged', () => {
    for (const title of ['Habari za leo: mpango wa wiki ya kujisomea kwa wanafunzi wa kidato cha nne', 'Matokeo 🎓 ya kidato cha sita 2025 ✨', 'Café na chai é']) {
      expect(shareText(post({ title }), 'facebook').split('\n\n')[0]).toBe(title);
    }
  });

  it('a long excerpt is cut in the text; an empty one leaves only the title and the url', () => {
    const t = shareText(post({ excerpt: 'word '.repeat(60) }), 'whatsapp');
    expect(t.split('\n\n')[1].length).toBeLessThanOrEqual(93);
    expect(t.split('\n\n')[1].endsWith('...')).toBe(true);
    expect(shareText(post({ excerpt: '  ' }), 'whatsapp').split('\n\n')).toHaveLength(2);
  });
});

describe('trackedUrl and shareImage', () => {
  it('a url that already has a query gets the parameters after &; a slug that needs it is encoded', () => {
    expect(trackedUrl(`${URL_}?a=1`, 'x-y', 'facebook')).toBe(`${URL_}?a=1&utm_source=facebook&utm_medium=social&utm_campaign=x-y`);
    expect(trackedUrl(URL_, 'a b', 'whatsapp')).toBe(`${URL_}?utm_source=whatsapp&utm_medium=social&utm_campaign=a%20b`);
    expect(trackedUrl(`${URL_}#part`, 'x', 'whatsapp')).toBe(`${URL_}?utm_source=whatsapp&utm_medium=social&utm_campaign=x#part`);
  });

  it('the link-preview picture the build drew', () => {
    expect(shareImage('how-to-revise')).toBe('https://mayobebros.com/assets/share/post-how-to-revise.jpg');
  });
});
