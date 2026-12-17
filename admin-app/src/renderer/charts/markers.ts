// Exam seasons drawn as labelled bands behind a chart (data/exam-dates.json: month-day ranges, approximate). Each
// season of each year that touches the range, clipped to it, with the JSON's note ("Approximate. Check the official
// date."). Pure.
import EXAM_DATES from '../data/exam-dates.json';

export interface ExamMarker {
  name: string;
  from: string;
  to: string;
  note: string;
}

interface Season {
  name: string;
  from: string;
  to: string;
  note: string;
}

const yearOf = (d: string) => Number(d.slice(0, 4));

export function examMarkers(from: string, to: string, seasons: Season[] = EXAM_DATES as Season[]): ExamMarker[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) return [];
  const out: ExamMarker[] = [];
  for (let y = yearOf(from) - 1; y <= yearOf(to); y++) {
    for (const s of seasons) {
      const start = `${y}-${s.from}`;
      const end = s.to < s.from ? `${y + 1}-${s.to}` : `${y}-${s.to}`; // a season across New Year ends the next year
      if (end < from || start > to) continue;
      out.push({ name: s.name, from: start < from ? from : start, to: end > to ? to : end, note: s.note });
    }
  }
  return out.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
}
