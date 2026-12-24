// "On the site now" for a website that counts its readers with its own readers' Worker (the server side is
// site/cms-worker/src/wildlife-live.js). This file reads the answer for the Audience screen. Pure.
import type { Fail } from './cms';
import { formatNumber } from './format';

export interface LivePage { path: string; title: string; readers: number }
export interface LiveDay { day: string; readers: number }
export interface Live { now: number; last30: number; today: number; pages: LivePage[]; days: LiveDay[] }

export const LIVE_TEXT = Object.freeze({
  title: 'On the site now',
  source: 'Counted by the website’s own comments server',
  about: 'A reader is counted once they touch, click, type or scroll on a page. A program that only loads pages is not counted, and neither is a browser opened with #stats-off.',
  pages: 'Pages being read',
  chart: 'Real readers per day',
  chartAbout: 'Days are Dar es Salaam time. Today is not finished and is not in the chart.',
  first: 'The first finished day appears here tomorrow.',
  failed: 'The readers could not be counted.',
  retry: 'Try again',
});

const isObj = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);
const whole = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const clean = (s: string): string => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, 200);

/** The answer, or null when it is not the agreed one. */
export function asLive(data: unknown): Live | null {
  if (!isObj(data) || !whole(data.now) || !whole(data.last30) || !whole(data.today) || !Array.isArray(data.pages) || !Array.isArray(data.days)) return null;
  const pages: LivePage[] = [];
  for (const p of data.pages) {
    if (!isObj(p) || typeof p.path !== 'string' || typeof p.title !== 'string' || !whole(p.readers)) return null;
    pages.push({ path: clean(p.path), title: clean(p.title).trim() || clean(p.path), readers: p.readers });
  }
  const days: LiveDay[] = [];
  for (const d of data.days) {
    if (!isObj(d) || typeof d.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.day) || !whole(d.readers)) return null;
    days.push({ day: d.day, readers: d.readers });
  }
  return { now: data.now, last30: data.last30, today: data.today, pages, days };
}

/** A website or a server that does not count yet: there is nothing to show, and nothing to say. */
export const liveOff = (r: Fail): boolean => r.error === 'live_off' || r.error === 'not_for_this_site' || r.error === 'not_found';

export const liveNoteText = (l: Live): string => `${formatNumber(l.last30)} in the last 30 minutes. ${formatNumber(l.today)} today.`;

/** Every finished day from the first one counted to yesterday; a day without a row had no readers. */
export function readerDays(days: LiveDay[], today: string): LiveDay[] {
  const by = new Map(days.map((d) => [d.day, d.readers]));
  const first = days.map((d) => d.day).sort()[0];
  if (!first) return [];
  const out: LiveDay[] = [];
  for (let t = Date.parse(`${first}T00:00:00Z`); out.length < 400; t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10);
    if (day >= today) break;
    out.push({ day, readers: by.get(day) ?? 0 });
  }
  return out;
}
