import { describe, it, expect } from 'vitest';
import {
  readAddresses, asPeople, asAdded, tally, summaryOf, csvOf, milestoneOf, momentWords, chunksOf, OUTCOME_TEXT, IMPORT_MAX, SUB_TEXT,
  type Subscriber, type AddResult,
} from '../src/renderer/lib/subscribers';

describe('readAddresses: what a person pasted or a file holds', () => {
  it('finds addresses between spaces, commas, semicolons, lines and angle brackets, and ignores the other words', () => {
    const r = readAddresses('Name,Email\nJane Doe,jane@example.com\n"Omar" <omar@example.org>; pia@example.net\tmailto:kai@example.com');
    expect(r.emails).toEqual(['jane@example.com', 'omar@example.org', 'pia@example.net', 'kai@example.com']);
    expect(r.invalid).toEqual([]);
    expect(r.repeats).toBe(0);
  });

  it('counts a repeat once, whatever its case, and keeps the first spelling', () => {
    const r = readAddresses('Ana@Example.com ana@example.com ANA@EXAMPLE.COM');
    expect(r.emails).toEqual(['Ana@Example.com']);
    expect(r.repeats).toBe(2);
  });

  it('lists what looks like an address but is not one', () => {
    const r = readAddresses('good@example.com bad@ @nowhere a@b two@@example.com dot@example.');
    expect(r.emails).toEqual(['good@example.com']);
    expect(r.invalid).toEqual(['bad@', '@nowhere', 'a@b', 'two@@example.com', 'dot@example.']);
  });

  it('drops a full stop or a colon typed after an address, and refuses one longer than 254 characters', () => {
    expect(readAddresses('Write to sam@example.com. Or to lee@example.com:').emails).toEqual(['sam@example.com', 'lee@example.com']);
    const long = `${'a'.repeat(250)}@example.com`;
    expect(readAddresses(long)).toMatchObject({ emails: [], invalid: [`${'a'.repeat(79)}…`] });
  });

  it('refuses control and invisible characters inside an address', () => {
    expect(readAddresses('zero\u200bwidth@example.com').emails).toEqual([]);
  });

  it(`takes at most ${IMPORT_MAX} addresses and says how many were left out`, () => {
    const text = Array.from({ length: IMPORT_MAX + 7 }, (_, i) => `p${i}@example.com`).join('\n');
    const r = readAddresses(text);
    expect(r.emails.length).toBe(IMPORT_MAX);
    expect(r.over).toBe(7);
  });

  it('nothing typed is nothing found', () => {
    expect(readAddresses('  \n ')).toEqual({ emails: [], invalid: [], repeats: 0, over: 0 });
  });
});

describe('asPeople: the list the server sent, read defensively', () => {
  const row = { id: 3, email: 'a@example.com', status: 'active', source: 'site', at: 1000, confirmedAt: 2000, unsubscribedAt: null };

  it('keeps well-formed rows, the next page and the counts', () => {
    const r = asPeople({ view: 'active', rows: [row], next: 2, counts: { active: 5, pending: 1, unsubscribed: 2 } });
    expect(r).toEqual({ rows: [row], next: 2, counts: { active: 5, pending: 1, unsubscribed: 2 } });
  });

  it('drops a row that is not as agreed and never invents a count', () => {
    const r = asPeople({ rows: [row, { ...row, id: 0 }, { ...row, email: 'nope' }, { ...row, status: 'gone' }, null], next: null, counts: { active: -1 } });
    expect(r?.rows).toEqual([row]);
    expect(r?.counts).toEqual({ active: 0, pending: 0, unsubscribed: 0 });
  });

  it('an unknown source reads as the website form; anything that is not a list is null', () => {
    expect(asPeople({ rows: [{ ...row, source: 'weird' }], next: null, counts: {} })?.rows[0].source).toBe('site');
    expect(asPeople({ rows: 'x' })).toBeNull();
    expect(asPeople(null)).toBeNull();
  });
});

describe('asAdded and tally: what happened to each address', () => {
  it('reads the outcomes and counts them', () => {
    const r = asAdded({ results: [
      { email: 'a@example.com', outcome: 'added', mail: 'sent' },
      { email: 'b@example.com', outcome: 'already', mail: 'none' },
      { email: 'c@example.com', outcome: 'unsubscribed', mail: 'none' },
      { email: 'nope', outcome: 'invalid', mail: 'none' },
      { email: 'd@example.com', outcome: 'confirmed', mail: 'skipped' },
      { email: 'e@example.com', outcome: 'made-up', mail: 'none' },
    ], mailed: 1, notMailed: 1 });
    expect(r?.results.length).toBe(5);
    const t = tally(r!.results);
    expect(t).toEqual({ added: 2, already: 1, unsubscribed: 1, invalid: 1, suppressed: 0, mailed: 1, notMailed: 1 });
  });

  it('an answer without results is null', () => {
    expect(asAdded({})).toBeNull();
    expect(asAdded({ results: {} })).toBeNull();
  });
});

describe('summaryOf: one plain sentence per outcome that happened', () => {
  const t = (over: Partial<ReturnType<typeof tally>>) => ({ added: 0, already: 0, unsubscribed: 0, invalid: 0, suppressed: 0, mailed: 0, notMailed: 0, ...over });

  it('says only what happened, with the right singular and plural', () => {
    expect(summaryOf(t({ added: 1 }))).toEqual(['1 person subscribed.']);
    expect(summaryOf(t({ added: 42, already: 3, unsubscribed: 2, invalid: 1, suppressed: 1 }))).toEqual([
      '42 people subscribed.',
      '3 were already subscribed.',
      '2 had unsubscribed and were left out.',
      '1 cannot receive mail and was left out.',
      '1 is not an email address.',
    ]);
  });

  it('says how many got the message and how many did not', () => {
    expect(summaryOf(t({ added: 5, mailed: 3, notMailed: 2 }))).toEqual([
      '5 people subscribed.',
      '3 got the message. 2 did not: today\'s sending limit was reached.',
    ]);
    expect(summaryOf(t({ added: 2, mailed: 2 }))).toEqual(['2 people subscribed.', 'Both got the message.']);
    expect(summaryOf(t({ added: 1, mailed: 1 }))).toEqual(['1 person subscribed.', 'The message was sent.']);
  });

  it('nothing new is said plainly', () => {
    expect(summaryOf(t({ already: 4 }))).toEqual(['Nobody new: 4 were already subscribed.']);
    expect(summaryOf(t({}))).toEqual(['Nothing was added.']);
  });
});

describe('csvOf: the list as a file', () => {
  const people: Subscriber[] = [
    { id: 2, email: 'b@example.com', status: 'active', source: 'manual', at: Date.UTC(2026, 11, 2, 9, 30), confirmedAt: Date.UTC(2026, 11, 2, 9, 30), unsubscribedAt: null },
    { id: 1, email: '=cmd@example.com', status: 'unsubscribed', source: 'site', at: Date.UTC(2026, 10, 1), confirmedAt: null, unsubscribedAt: Date.UTC(2026, 11, 3) },
  ];

  it('has a header, one line per person and dates as YYYY-MM-DD', () => {
    expect(csvOf(people).split('\r\n')).toEqual([
      'email,status,added,joined,unsubscribed',
      'b@example.com,subscribed,by hand,2026-12-02,',
      "'=cmd@example.com,unsubscribed,website form,2026-11-01,2026-12-03",
      '',
    ]);
  });
});

describe('milestoneOf and momentWords: the moment a new subscriber arrives', () => {
  it('names the milestone a total has just passed, the highest one when several', () => {
    expect(milestoneOf(9, 10)).toBe(10);
    expect(milestoneOf(10, 11)).toBeNull();
    expect(milestoneOf(8, 26)).toBe(25);
    expect(milestoneOf(99, 100)).toBe(100);
    expect(milestoneOf(100, 99)).toBeNull();
  });

  it('one or several, with the total; a milestone has its own line', () => {
    expect(momentWords(1, 12, 11)).toEqual({ title: 'New subscriber', line: '12 people now receive your updates.' });
    expect(momentWords(3, 53, 50)).toEqual({ title: '3 new subscribers', line: '53 people now receive your updates.' });
    expect(momentWords(1, 100, 99)).toEqual({ title: 'New subscriber', line: 'You have reached 100 subscribers.' });
    expect(momentWords(1, 1, 0)).toEqual({ title: 'New subscriber', line: 'Your first subscriber.' });
  });
});

describe('chunksOf: how a list is sent', () => {
  it('5 at a time with the message, 50 without', () => {
    const list = Array.from({ length: 12 }, (_, i) => `p${i}@example.com`);
    expect(chunksOf(list, true).map((c) => c.length)).toEqual([5, 5, 2]);
    expect(chunksOf(list, false).map((c) => c.length)).toEqual([12]);
    expect(chunksOf([], false)).toEqual([]);
  });
});

describe('the words', () => {
  it('every outcome has words, and nothing says "code", "sorry", "please" or shouts', () => {
    for (const k of ['added', 'confirmed', 'already', 'invalid', 'unsubscribed', 'suppressed', 'resubscribed'] as AddResult['outcome'][]) expect(OUTCOME_TEXT[k]).toBeTruthy();
    const all = [...Object.values(OUTCOME_TEXT), ...Object.values(SUB_TEXT)].join(' ');
    expect(all).not.toMatch(/\bcodes?\b|sorry|please|\w!/i);
  });
});
