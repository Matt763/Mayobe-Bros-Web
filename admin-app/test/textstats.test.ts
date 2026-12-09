// The editor's stats strip: words counted like the build's lint (scripts/lib/validate.mjs bodyFacts), sentences,
// paragraphs, reading time, and "N of M checks passed" against the build's total.
import { describe, it, expect } from 'vitest';
import { lintable } from '@site/validate.mjs';
import { textStats, readingGrade, checksPassed } from '../src/renderer/lib/textstats';
import { CHECK_TOTAL } from '../src/renderer/lib/checks';

describe('textStats', () => {
  it('an empty text is all zero, read in 1 minute', () => {
    expect(textStats('')).toEqual({ words: 0, sentences: 0, paragraphs: 0, minutes: 1 });
    expect(textStats('   \n\n  ')).toEqual({ words: 0, sentences: 0, paragraphs: 0, minutes: 1 });
    expect(readingGrade('')).toBeNull();
  });

  it('400 words read in 2 minutes; 401 in 3', () => {
    const para = (n: number) => Array.from({ length: n }, () => 'word').join(' ') + '.';
    expect(textStats(para(400)).minutes).toBe(2);
    expect(textStats(para(400)).words).toBe(400);
    expect(textStats(para(401)).minutes).toBe(3);
  });

  it('counts words like the build, sentences and paragraphs', () => {
    const body = '## A heading\n\nOne short line. Two short words!\n\nA [link](https://example.org) here.\n\n- a list item';
    const s = textStats(body);
    expect(s.words).toBe(lintable({}, body).words);
    expect(s.paragraphs).toBe(2);
    expect(s.sentences).toBe(4);
    expect(readingGrade(body)).toEqual(expect.any(Number));
  });
});

describe('checksPassed', () => {
  it("every error and warning is a failed check out of the build's total", () => {
    expect(checksPassed({ errors: [], warnings: [] })).toEqual({ passed: CHECK_TOTAL, total: CHECK_TOTAL });
    expect(
      checksPassed({
        errors: ['missing "title"'],
        warnings: ['only 3 words; aim for 1,200 or more useful words', 'no H2 headings; add sections so readers can scan'],
      }),
    ).toEqual({ passed: CHECK_TOTAL - 3, total: CHECK_TOTAL });
  });

  it('one rule with several pictures counts once; never below zero', () => {
    const alt = ['image with missing/short alt text: a.webp', 'image with missing/short alt text: b.webp'];
    expect(checksPassed({ errors: [], warnings: alt }).passed).toBe(CHECK_TOTAL - 1);
    const many = Array.from({ length: CHECK_TOTAL + 5 }, (_, i) => `rule ${i}`);
    expect(checksPassed({ errors: many, warnings: [] }).passed).toBe(0);
  });
});
