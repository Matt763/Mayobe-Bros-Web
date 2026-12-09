// Counters (title 0/70, excerpt 120 to 160, search title 60, search description 70 to 160, tags 3 to 5) say where a
// value stands; a screen reader hears it only when that changes (fewer, within, more), never on every keystroke.
import { describe, it, expect } from 'vitest';
import { rangeState, rangeNote } from '../src/renderer/lib/counter';

describe('rangeState', () => {
  it('empty, fewer, within, more', () => {
    expect(rangeState(0, { min: 120, max: 160 })).toBe('empty');
    expect(rangeState(100, { min: 120, max: 160 })).toBe('under');
    expect(rangeState(120, { min: 120, max: 160 })).toBe('ok');
    expect(rangeState(160, { min: 120, max: 160 })).toBe('ok');
    expect(rangeState(161, { min: 120, max: 160 })).toBe('over');
    expect(rangeState(5, { max: 70 })).toBe('ok');
    expect(rangeState(71, { max: 70 })).toBe('over');
  });
  it('a count that must not be empty (tags) is under at zero', () => {
    expect(rangeState(0, { min: 3, max: 5, emptyIsUnder: true })).toBe('under');
  });
});

describe('rangeNote', () => {
  it('says the count and where it stands, in plain words', () => {
    expect(rangeNote('Title', 75, { max: 70 })).toBe('Title: 75 characters, more than 70.');
    expect(rangeNote('Title', 40, { max: 70 })).toBe('Title: 40 characters, within 70.');
    expect(rangeNote('Excerpt', 100, { min: 120, max: 160 })).toBe('Excerpt: 100 characters, fewer than 120.');
    expect(rangeNote('Excerpt', 130, { min: 120, max: 160 })).toBe('Excerpt: 130 characters, within 120 to 160.');
    expect(rangeNote('Tags', 1, { min: 3, max: 5, unit: ['tag', 'tags'], emptyIsUnder: true })).toBe('Tags: 1 tag, fewer than 3.');
    expect(rangeNote('Excerpt', 0, { min: 120, max: 160 })).toBe('Excerpt: empty.');
  });
});
