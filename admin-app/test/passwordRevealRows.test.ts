// The rows, the visible sentence and the announcements of the one-by-one reveal (pure logic; the queue is passwordReveal.test.ts).
import { describe, it, expect } from 'vitest';
import { checklistRows, calmText, moreText, REQUIREMENT_TEXT, OUTLINE_TEXT, diffAnnouncement } from '../src/renderer/lib/passwordChecklist';

describe('rules are revealed one by one', () => {
  it('a row is revealed only as far as the visual says; the match row is the sixth and follows the queue', () => {
    const rows = checklistRows('TesT.Pass123', 'x', { used: true, confirmUsed: true }, { revealed: 2, drawn: [true, false, false, false, false] });
    expect(rows.filter((r) => r.revealed).map((r) => r.id)).toEqual(['upper', 'lower']);
    const v = (n: number) => ({ revealed: n, drawn: [true, true, true, true, true] });
    expect(checklistRows('TesT.Pass123', 'x', { used: true, confirmUsed: true }, v(5)).at(-1)!.revealed).toBe(false);
    expect(checklistRows('TesT.Pass123', 'x', { used: true, confirmUsed: true }, v(6)).at(-1)!.revealed).toBe(true);
    expect(checklistRows('TesT.Pass123', 'TesT.Pass123', { used: true, confirmUsed: true }, v(6)).at(-1)).toMatchObject({ drawn: true, revealed: true });
    expect(checklistRows('TesT.Pass123', 'TesT.Pass12', { used: true, confirmUsed: true }, v(6)).at(-1)).toMatchObject({ drawn: false, revealed: true });
  });
  it('the emphasis tints only the first unmet REVEALED row', () => {
    const rows = checklistRows('ab', undefined, { used: true, blurred: true }, { revealed: 1, drawn: [false] });
    expect(rows.filter((r) => r.emph).map((r) => r.id)).toEqual(['upper']);
    const two = checklistRows('AB', undefined, { used: true, blurred: true }, { revealed: 2, drawn: [true, false] });
    expect(two.filter((r) => r.emph).map((r) => r.id)).toEqual(['lower']);
  });
  it('the visible sentence names only the next unmet revealed rule, never one that has not appeared', () => {
    expect(calmText('', { used: true }, 1)).toBe('');
    expect(calmText('ab', { used: true, blurred: true }, 1)).toBe('Add 2 uppercase letters.');
    expect(calmText('Ab', { used: true, blurred: true }, 1)).toBe('Add 1 more uppercase letter.');
    expect(calmText('AB', { used: true, blurred: true }, 1)).toBe('');
    expect(calmText('AB', { used: true, blurred: true }, 2)).toBe('Add 2 lowercase letters.');
    for (const r of [1, 2, 3]) expect(calmText('', { used: true, blurred: true }, r)).not.toMatch(/symbol|character/);
    expect(moreText('digit', 1, 3)).toBe('Add 2 more numbers.');
    expect(moreText('length', 0, 10)).toBe('Add 10 characters.');
  });
  it('the whole requirement is one sentence with every count; the visible outline has no numbers', () => {
    expect(REQUIREMENT_TEXT).toBe('Password needs at least 10 characters, with 2 uppercase letters, 2 lowercase letters, 3 numbers and 1 symbol.');
    expect(OUTLINE_TEXT.replace('at least 10 characters', '')).not.toMatch(/\d/); // the length is the one count it names
    expect(OUTLINE_TEXT).toBe('Use uppercase and lowercase letters, numbers, a symbol and at least 10 characters.');
  });
  it('announces only revealed rules, and says which comes next when one appears', () => {
    const st = (a: [boolean, boolean][]) => (['upper', 'lower'] as const).map((id, i) => ({ id, label: id === 'upper' ? '2 uppercase letters' : '2 lowercase letters', met: a[i][0], revealed: a[i][1] }));
    expect(diffAnnouncement(st([[false, true], [false, false]]), st([[true, true], [false, true]]))).toBe('2 uppercase letters: done. Next: 2 lowercase letters');
    expect(diffAnnouncement(st([[false, true], [false, false]]), st([[false, true], [true, false]]))).toBeNull();
  });
});
