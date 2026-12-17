// The editorial calendar (spec 5.6): a month as 6 weeks of days, and what falls on each day: published posts on their
// date (the post's own YYYY-MM-DD, used as written, never moved by a time zone), open drafts on the day of their last
// save (the computer's own day), and the exam-season markers (data/exam-dates.json, MM-DD ranges that repeat every year).
// A publisher sees only their own drafts (the server already sends no other; this is a second lock). Pure, so it is
// unit tested. Dates are plain strings; the maths runs on UTC days, so summer time and the computer's zone never shift
// a cell.
import type { PostRow } from './posts';
import type { Me } from './forms';

export type ExamMarker = { name: string; from: string; to: string; note: string };
export type CalEvent = { kind: 'published' | 'draft' | 'exam'; title: string; slug?: string; note?: string };
export type Cell = { date: string; inMonth: boolean };

const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');
const fmt = (t: number) => {
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
const parse = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** 42 days (6 weeks, Monday first) that show the month `month0` (0 = January) of `year`. */
export function monthGrid(year: number, month0: number, weekStart: 1 = 1): Cell[] {
  const first = Date.UTC(year, month0, 1);
  const lead = (new Date(first).getUTCDay() - weekStart + 7) % 7;
  const start = first - lead * DAY_MS;
  const out: Cell[] = [];
  for (let i = 0; i < 42; i++) {
    const t = start + i * DAY_MS;
    out.push({ date: fmt(t), inMonth: new Date(t).getUTCMonth() === month0 });
  }
  return out;
}

export const addDays = (date: string, n: number): string => fmt(parse(date) + n * DAY_MS);

/** The same day `n` months on, or the month's last day when it has fewer days. */
export function addMonths(date: string, n: number): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1 + n;
  const d = Number(date.slice(8, 10));
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return fmt(Date.UTC(y, m, Math.min(d, last)));
}

const weekday = (date: string) => (new Date(parse(date)).getUTCDay() + 6) % 7; // 0 = Monday
export const weekStartOf = (date: string): string => addDays(date, -weekday(date));
export const weekEndOf = (date: string): string => addDays(date, 6 - weekday(date));

/** The day a post date or a time falls on: a YYYY-MM-DD string as it is; a time in ms as the computer's own day. */
export function dayOf(v: string | number): string {
  if (typeof v === 'string') return v.slice(0, 10);
  const d = new Date(v);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const monthTitle = (year: number, month0: number): string => `${MONTHS[month0]} ${year}`;

/** "Monday 2 March 2026" for a day's accessible name. */
export function dayName(date: string): string {
  return `${WEEKDAYS[weekday(date)]} ${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
}

/** Whether a marker (MM-DD range, any year; a range may run over the new year) covers this day. */
export function examOn(m: ExamMarker, date: string): boolean {
  const md = date.slice(5, 10);
  return m.from <= m.to ? md >= m.from && md <= m.to : md >= m.from || md <= m.to;
}

// The site's generated series: one results or past-papers page per exam and year, made from their data (about 300
// pages, dated in runs). GET /v1/posts carries no `app` field; the server marks them readOnly from this same slug
// pattern (cms-worker drafts.js APP_SLUG_RE), and the pattern is checked here too so a row is recognised either way.
const SERIES_RE = /^necta-[a-z]+-(?:results|past-papers)-\d{4}$/;
export function isGeneratedSeries(r: Pick<PostRow, 'slug' | 'readOnly'>): boolean {
  return r.readOnly || SERIES_RE.test(r.slug);
}

/** What falls on each day. `days`: the days on screen, for the exam markers (they repeat every year). */
export function eventsFor(rows: PostRow[], _me: Me | null, exam: ExamMarker[], days: string[] = []): Map<string, CalEvent[]> {
  const out = new Map<string, CalEvent[]>();
  const add = (date: string, e: CalEvent) => {
    const list = out.get(date);
    if (!list) out.set(date, [e]);
    else if (e.kind === 'exam') list.unshift(e); // the season first: it would hide behind "+N more" on a busy day
    else list.push(e);
  };
  for (const r of rows) {
    if (isGeneratedSeries(r)) continue; // the results and past-papers series would bury the articles
    if (r.status !== 'draft' && r.date && ISO_DAY.test(r.date)) add(r.date, { kind: 'published', title: r.title || r.slug, slug: r.slug });
  }
  for (const r of rows) {
    if (!r.draftId || typeof r.updatedAt !== 'number') continue;
    // no name check: the server sends a publisher only their own drafts (by author id), owner and admin all
    add(dayOf(r.updatedAt), { kind: 'draft', title: r.title || r.slug, slug: r.slug });
  }
  for (const d of days) {
    for (const m of exam) if (examOn(m, d)) add(d, { kind: 'exam', title: m.name, note: m.note });
  }
  return out;
}
