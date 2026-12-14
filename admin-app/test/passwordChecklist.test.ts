import { describe, it, expect, vi } from 'vitest';
import { checklistRows, summaryText, diffAnnouncement, createAnnouncer, trackSegments, cascadeSteps, CASCADE_MS, STAGGER_MS } from '../src/renderer/lib/passwordChecklist';

describe('checklist rows', () => {
  it('five rows for a new password; a sixth "Passwords match" row only when a confirm field exists', () => {
    expect(checklistRows('', undefined).map((r) => r.id)).toEqual(['upper', 'lower', 'digit', 'symbol', 'length']);
    expect(checklistRows('', '').map((r) => r.id)).toEqual(['upper', 'lower', 'digit', 'symbol', 'length', 'match']);
  });
  it('each row says how far it is (have of need) and whether it is met', () => {
    const r = checklistRows('Ab1', undefined);
    expect(r.map((x) => [x.id, x.met, x.have, x.need])).toEqual([
      ['upper', false, 1, 2], ['lower', false, 1, 2], ['digit', false, 1, 3], ['symbol', false, 0, 1], ['length', false, 3, 10],
    ]);
    // a count never runs past its need on screen
    expect(checklistRows('ABCDEFG', undefined)[0]).toMatchObject({ met: true, have: 2, need: 2 });
  });
  it('the match row: nothing typed in the confirm field is not a match; equal and non-empty is', () => {
    expect(checklistRows('TesT.Pass123', '').at(-1)).toMatchObject({ id: 'match', met: false, label: 'Passwords match' });
    expect(checklistRows('TesT.Pass123', 'TesT.Pass12').at(-1)!.met).toBe(false);
    expect(checklistRows('TesT.Pass123', 'TesT.Pass123').at(-1)!.met).toBe(true);
    expect(checklistRows('', '').at(-1)!.met).toBe(false);
  });
  it('the track has five segments, as many on as rules met (the match row is not part of it)', () => {
    expect(trackSegments('')).toEqual([false, false, false, false, false]);
    expect(trackSegments('ABcd123')).toEqual([true, true, true, false, false]);
    expect(trackSegments('ABcd123!xy')).toEqual([true, true, true, true, true]);
  });
});

const U = { used: true, confirmUsed: true };
const sum = (pw: string, c?: string, f: object = U) => summaryText(checklistRows(pw, c, f), f);

describe('the summary the button points to', () => {
  it('names what to add, in the checklist order, only after the field was used', () => {
    expect(sum('', undefined)).toBe('Add 2 uppercase letters, 2 lowercase letters, 3 numbers, 1 symbol, 10 characters.');
    expect(sum('ABcd123', undefined)).toBe('Add 1 symbol, 10 characters.');
  });
  it('says nothing at all before any field was used', () => {
    expect(sum('', '', {})).toBe('');
    expect(sum('', undefined, {})).toBe('');
    expect(sum('', '', { blurred: true })).toBe('');
  });
  it('says so when everything is met, and names a mismatch only once the confirm field was used', () => {
    expect(sum('TesT.Pass123', undefined)).toBe('All rules are met.');
    expect(sum('TesT.Pass123', 'x')).toBe('Passwords do not match.');
    expect(sum('TesT.Pass123', 'TesT.Pass123')).toBe('All rules are met.');
    expect(sum('ABcd', 'x')).toBe('Add 3 numbers, 1 symbol, 10 characters. Passwords do not match.');
    expect(sum('TesT.Pass123', '', { used: true })).toBe('All rules are met.');
  });
});

describe('a check is earned, never a default', () => {
  it('untouched: no row is shown met, none is emphasised, the track is empty, whatever the values', () => {
    for (const rows of [checklistRows('', undefined), checklistRows('', ''), checklistRows('TesT.Pass123', 'TesT.Pass123')]) {
      expect(rows.every((r) => !r.shown && !r.emph)).toBe(true);
    }
    expect(trackSegments('TesT.Pass123', false)).toEqual([false, false, false, false, false]);
  });
  it('an empty confirm never matches an empty password, used or not', () => {
    for (const f of [{}, { confirmUsed: true }, { used: true, confirmUsed: true }]) {
      expect(checklistRows('', '', f).at(-1)).toMatchObject({ id: 'match', met: false, shown: false });
    }
  });
  it('typing "A" meets nothing; "AB" earns only the uppercase row; deleting takes it back', () => {
    const shown = (pw: string) => checklistRows(pw, undefined, { used: true }).filter((r) => r.shown).map((r) => r.id);
    expect(shown('A')).toEqual([]);
    expect(shown('AB')).toEqual(['upper']);
    expect(shown('A')).toEqual([]);
  });
  it('an unmet row stays neutral while typing; only after blur does it get the emphasis', () => {
    expect(checklistRows('AB', undefined, { used: true }).some((r) => r.emph)).toBe(false);
    const left = checklistRows('AB', undefined, { used: true, blurred: true });
    expect(left.filter((r) => r.emph).map((r) => r.id)).toEqual(['lower']); // only the FIRST unmet row
    expect(checklistRows('', undefined, { blurred: true }).some((r) => r.emph)).toBe(false);
  });
  it('the match row: shown only while the confirm field is used, non-empty and equal; emphasis only after its blur', () => {
    const m = (pw: string, c: string, f: object) => checklistRows(pw, c, f).at(-1)!;
    expect(m('TesT.Pass123', 'TesT.Pass123', {})).toMatchObject({ met: true, shown: false });
    expect(m('TesT.Pass123', 'TesT.Pass123', { confirmUsed: true })).toMatchObject({ shown: true, emph: false });
    expect(m('TesT.Pass123', 'TesT.Pass12', { confirmUsed: true })).toMatchObject({ shown: false, emph: false });
    expect(m('TesT.Pass123', 'TesT.Pass12', { confirmUsed: true, confirmBlurred: true })).toMatchObject({ shown: false, emph: false }); // a mismatch is said once, by the field's own message
  });
  it('a paste of a strong password earns all five at once; they cascade 30 ms apart, at most 5 steps', () => {
    const rows = checklistRows('ABcd123!xy', 'ABcd123!xy', U);
    expect(rows.every((r) => r.shown)).toBe(true);
    expect(Object.values(cascadeSteps({}, rows))).toEqual([0, 1, 2, 3, 4, 4]);
    expect(CASCADE_MS).toBe(30);
    const before = Object.fromEntries(rows.map((r) => [r.id, r.id !== 'digit']));
    expect(cascadeSteps(before, rows)).toMatchObject({ digit: 0, upper: 0 });
  });
});

describe('what is announced', () => {
  const met = (pw: string, c?: string) => checklistRows(pw, c).map((r) => ({ id: r.id, label: r.label, met: r.met }));
  it('nothing when nothing changed', () => {
    expect(diffAnnouncement(met('AB'), met('AB'))).toBeNull();
  });
  it('one short sentence for the rule that changed', () => {
    expect(diffAnnouncement(met('A'), met('AB'))).toBe('2 uppercase letters: done');
    expect(diffAnnouncement(met('AB'), met('A'))).toBe('2 uppercase letters: not done');
  });
  it('one sentence even when several rules changed at once (a paste): the first that changed', () => {
    expect(diffAnnouncement(met(''), met('ABcd123!xy'))).toBe('All rules are met.');
    expect(diffAnnouncement(met(''), met('ABcd'))).toBe('2 uppercase letters: done');
  });
  it('when the last rule falls, it names that rule, not the whole set', () => {
    expect(diffAnnouncement(met('ABcd123!xy'), met('ABcd123!x'))).toBe('10 characters: not done');
  });
  it('the match row speaks too', () => {
    expect(diffAnnouncement(met('TesT.Pass123', ''), met('TesT.Pass123', 'TesT.Pass123'))).toBe('Passwords match: done');
  });
  it('the stagger of the first draw is at most 40 ms apart', () => {
    expect(STAGGER_MS).toBeLessThanOrEqual(40);
  });
  it('the default pause is 400 ms and nothing is said on mount', () => {
    vi.useFakeTimers();
    try {
      const said: string[] = [];
      const a = createAnnouncer((t) => said.push(t));
      const st = (pw: string, f: object) => checklistRows(pw, '', f).map((r) => ({ id: r.id, label: r.label, met: r.shown }));
      a.update(st('', {}));
      vi.advanceTimersByTime(5000);
      expect(said).toEqual([]);
      a.update(st('AB', { used: true }));
      vi.advanceTimersByTime(399);
      expect(said).toEqual([]);
      vi.advanceTimersByTime(2);
      expect(said).toEqual(['2 uppercase letters: done']);
      a.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the announcer is debounced: typing does not spam', () => {
  it('says one sentence after the typing pauses, none for the first state, none when the state came back', () => {
    vi.useFakeTimers();
    try {
      const said: string[] = [];
      const m = (pw: string) => checklistRows(pw, undefined).map((r) => ({ id: r.id, label: r.label, met: r.met }));
      const a = createAnnouncer((t) => said.push(t), 400);
      a.update(m('')); // the first state: silent, only remembered
      vi.advanceTimersByTime(2000);
      expect(said).toEqual([]);
      for (const pw of ['A', 'AB', 'ABc', 'ABcd', 'ABcd1']) {
        a.update(m(pw));
        vi.advanceTimersByTime(100);
      }
      expect(said).toEqual([]); // still typing
      vi.advanceTimersByTime(400);
      expect(said).toEqual(['2 uppercase letters: done']);
      // typed and deleted again inside the pause: back where it was announced, so nothing new
      a.update(m('ABcd1'));
      vi.advanceTimersByTime(100);
      a.update(m('ABcd'));
      vi.advanceTimersByTime(2000);
      expect(said).toEqual(['2 uppercase letters: done']);
      a.update(m('A'));
      vi.advanceTimersByTime(700);
      expect(said.length).toBe(2);
      expect(said[1]).toBe('2 uppercase letters: not done');
      a.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
