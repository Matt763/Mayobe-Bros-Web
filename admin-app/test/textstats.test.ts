// The editor's stats strip: words counted like the build's lint (scripts/lib/validate.mjs bodyFacts), sentences,
// paragraphs, reading time.
import { describe, it, expect } from 'vitest';
import { lintable } from '@site/validate.mjs';
import { textStats, readingGrade } from '../src/renderer/lib/textstats';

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

// checksPassed (rules failed out of rules counted): test/checkrules.test.ts
