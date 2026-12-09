import { describe, it, expect, afterEach } from 'vitest';
import { monthGrid, eventsFor, examOn, addDays, addMonths, weekStartOf, weekEndOf, dayOf, monthTitle, isGeneratedSeries, type ExamMarker } from '../src/renderer/lib/calendar';
import EXAMS from '../src/renderer/data/exam-dates.json';
import type { PostRow } from '../src/renderer/lib/posts';
import type { Me } from '../src/renderer/lib/forms';

const me = (role: string, name: string, id = 1): Me => ({ id, email: `${id}@x`, name, role, setup: {} as Me['setup'], profile: { name } as Me['profile'] });
const row = (p: Partial<PostRow>): PostRow => ({ slug: 's', title: 'T', url: null, status: 'live', category: null, label: null, date: null, author: null, readOnly: false, ...p });
const TZ = process.env.TZ;
afterEach(() => {
  if (TZ === undefined) delete process.env.TZ;
  else process.env.TZ = TZ;
});

describe('monthGrid', () => {
  it('February 2026: 42 cells from Monday 26 January, the month marked', () => {
    const g = monthGrid(2026, 1, 1);
    expect(g).toHaveLength(42);
    expect(g[0]).toEqual({ date: '2026-01-26', inMonth: false });
    expect(g[6].date).toBe('2026-02-01');
    expect(g.filter((c) => c.inMonth).map((c) => c.date)).toEqual(Array.from({ length: 28 }, (_, i) => `2026-02-${String(i + 1).padStart(2, '0')}`));
    expect(g[41].date).toBe('2026-03-08');
  });
  it('a month that starts on a Monday starts on its first day; leap February 2028 has 29 days', () => {
    expect(monthGrid(2026, 5, 1)[0]).toEqual({ date: '2026-06-01', inMonth: true });
    expect(monthGrid(2028, 1, 1).filter((c) => c.inMonth)).toHaveLength(29);
  });
  it('the same cells in any time zone (no shift near midnight UTC or across summer time)', () => {
    const base = monthGrid(2026, 2, 1).map((c) => c.date);
    for (const tz of ['Pacific/Kiritimati', 'America/Los_Angeles', 'Europe/London', 'Africa/Dar_es_Salaam']) {
      process.env.TZ = tz;
      expect(monthGrid(2026, 2, 1).map((c) => c.date), tz).toEqual(base);
    }
  });
});

describe('day steps', () => {
  it('adds days and months across month and year ends; a month step keeps the day when it can', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-01-15', -1)).toBe('2025-12-15');
    expect(weekStartOf('2026-02-01')).toBe('2026-01-26');
    expect(weekEndOf('2026-01-26')).toBe('2026-02-01');
  });
  it("dayOf: a post date string is used as it is; a time (ms) is the computer's own day", () => {
    expect(dayOf('2026-03-01')).toBe('2026-03-01');
    process.env.TZ = 'Africa/Dar_es_Salaam'; // UTC+3: 23:30 UTC is already the next day
    expect(dayOf(Date.UTC(2026, 1, 28, 23, 30))).toBe('2026-03-01');
    process.env.TZ = 'America/Los_Angeles';
    expect(dayOf(Date.UTC(2026, 1, 28, 23, 30))).toBe('2026-02-28');
    expect(monthTitle(2026, 1)).toBe('February 2026');
  });
});

describe('exam markers', () => {
  it('a range over the new year (12-20 to 01-10) covers 31 December and 5 January, not 11 January', () => {
    const m: ExamMarker = { name: 'X', from: '12-20', to: '01-10', note: 'n' };
    expect(examOn(m, '2026-12-31')).toBe(true);
    expect(examOn(m, '2027-01-05')).toBe(true);
    expect(examOn(m, '2027-01-11')).toBe(false);
    expect(examOn(m, '2026-12-19')).toBe(false);
  });
  it('the shipped markers: the four seasons, each saying it is approximate', () => {
    const list = EXAMS as ExamMarker[];
    expect(list.map((m) => m.name)).toEqual(['CSEE results', 'HESLB loan window', 'TCU applications', 'PSLE results']);
    for (const m of list) {
      expect(m.note).toBe('Approximate. Check the official date.');
      expect(m.from).toMatch(/^\d{2}-\d{2}$/);
      expect(m.to).toMatch(/^\d{2}-\d{2}$/);
    }
    expect(examOn(list[0], '2027-01-25')).toBe(true);
    expect(examOn(list[1], '2026-07-01')).toBe(true);
  });
});

describe('eventsFor', () => {
  const rows = [
    row({ slug: 'live-a', title: 'Live A', status: 'live', date: '2026-03-01', author: 'Neema' }),
    row({ slug: 'changed-b', title: 'Changed B', status: 'live+draft', date: '2026-03-02', author: 'Baraka', draftId: 'd1', updatedAt: Date.UTC(2026, 2, 3, 12) }),
    row({ slug: 'mine', title: 'My draft', status: 'draft', author: 'Neema', draftId: 'd2', updatedAt: Date.UTC(2026, 2, 4, 12) }),
    row({ slug: 'theirs', title: 'Their draft', status: 'draft', author: 'Baraka', draftId: 'd3', updatedAt: Date.UTC(2026, 2, 4, 12) }),
  ];
  const days = monthGrid(2026, 2, 1).map((c) => c.date);
  it('published posts on their date as written, drafts on their last save, exam markers on every day they cover', () => {
    const ev = eventsFor(rows, me('owner', 'Owner'), [{ name: 'Exam', from: '03-01', to: '03-02', note: 'n' }], days);
    expect(ev.get('2026-03-01')).toEqual([{ kind: 'exam', title: 'Exam', note: 'n' }, { kind: 'published', title: 'Live A', slug: 'live-a' }]);
    expect(ev.get('2026-03-02')?.map((e) => e.kind)).toEqual(['exam', 'published']);
    expect(ev.get('2026-03-03')).toEqual([{ kind: 'draft', title: 'Changed B', slug: 'changed-b' }]);
    expect(ev.get('2026-03-04')?.map((e) => e.title)).toEqual(['My draft', 'Their draft']);
  });
  it('the exam season comes first on a busy day (it would hide behind "+N more")', () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ slug: `p${i}`, title: `P${i}`, status: 'published', date: '2026-11-03' })) as never[];
    const ev = eventsFor(many, me('owner', 'O'), [{ name: 'PSLE', from: '11-01', to: '11-10', note: 'n' }], ['2026-11-03']);
    expect(ev.get('2026-11-03')?.[0].kind).toBe('exam');
    expect(ev.get('2026-11-03')?.length).toBe(6);
  });
  it("a publisher whose name changed still sees their own drafts (the server sends only theirs)", () => {
    const own = [row({ slug: 'mine', title: 'My draft', status: 'draft', author: 'Old Name', draftId: 'd2', updatedAt: Date.UTC(2026, 2, 4, 12) })];
    const ev = eventsFor(own, me('publisher', 'New Name', 3), [], days);
    expect(ev.get('2026-03-04')?.map((e) => e.title)).toEqual(['My draft']);
  });
  it("a publisher's events show only what the server sent (drafts of others never arrive)", () => {
    // the publisher's copy of the list: Baraka's open draft is not sent, his live post comes as plain live
    const pubRows = rows.filter((r) => r.slug !== 'theirs').map((r) => (r.slug === 'changed-b' ? { ...r, status: 'live' as const, draftId: undefined, updatedAt: undefined } : r));
    const ev = eventsFor(pubRows, me('publisher', 'Neema', 3), [], days);
    const drafts = [...ev.values()].flat().filter((e) => e.kind === 'draft');
    expect(drafts.map((e) => e.title)).toEqual(['My draft']);
    // published posts of others stay (they are on the site)
    expect(ev.get('2026-03-02')?.find((e) => e.kind === 'published')).toEqual({ kind: 'published', title: 'Changed B', slug: 'changed-b' });
  });
  it('a post dated near midnight UTC stays on its own day in any time zone', () => {
    for (const tz of ['Pacific/Kiritimati', 'America/Los_Angeles']) {
      process.env.TZ = tz;
      const ev = eventsFor([row({ slug: 'm', title: 'M', date: '2026-03-01' })], me('owner', 'O'), [], days);
      expect([...ev.keys()], tz).toEqual(['2026-03-01']);
    }
  });
  it('without days, no exam marker (they repeat every year)', () => {
    const ev = eventsFor([], me('owner', 'O'), [{ name: 'E', from: '01-01', to: '12-31', note: 'n' }]);
    expect(ev.size).toBe(0);
  });
});

describe('generated series (results and past-papers pages)', () => {
  it('recognised by the server flag or by the slug patterns the site uses (necta-<exam>-results-<year>, necta-<exam>-past-papers-<year>)', () => {
    expect(isGeneratedSeries(row({ slug: 'necta-csee-results-2025' }))).toBe(true);
    expect(isGeneratedSeries(row({ slug: 'necta-acsee-past-papers-1999' }))).toBe(true);
    expect(isGeneratedSeries(row({ slug: 'anything', readOnly: true }))).toBe(true);
    expect(isGeneratedSeries(row({ slug: 'necta-results-explained' }))).toBe(false);
    expect(isGeneratedSeries(row({ slug: 'how-to-read-necta-csee-results-2025-guide' }))).toBe(false);
    expect(isGeneratedSeries(row({ slug: 'jobs-for-pcb-combination' }))).toBe(false);
  });
  it('the calendar lists none of them as chips (they would bury the articles)', () => {
    const ev = eventsFor([
      row({ slug: 'necta-csee-results-2025', title: 'NECTA CSEE RESULTS 2025', date: '2026-11-04', readOnly: true }),
      row({ slug: 'necta-psle-past-papers-2024', title: 'Papers', date: '2026-11-04' }),
      row({ slug: 'a-real-article', title: 'A real article', date: '2026-11-04' }),
    ], me('owner', 'O'), [], ['2026-11-04']);
    expect(ev.get('2026-11-04')?.map((e) => e.title)).toEqual(['A real article']);
  });
});
