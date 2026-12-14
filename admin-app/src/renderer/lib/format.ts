// The ONE place the Stats screens (and the Dashboard cards) turn numbers and times into words.
// Rules: thousands are grouped with a comma (1,234); a percent is a whole number; times are 24-hour (14:05, never
// 2:05 PM); money is `TSh 12,500` with no decimals (Part C); a count of 1 to 4 says "fewer than 5" (a handful of people
// is not a figure to publish) while 0 and 5 up are numbers. Nothing here reads the computer's locale: the same figure
// reads the same on every computer.

import { VITAL_THRESHOLDS, VITAL_EDGE, type VitalMetric } from './vitalLimits';

const NF0 =new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
const NF2 = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
const NFC = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

/** 1,234 for counts; small fractions (axis ticks like 0.2) keep up to 2 digits. */
export function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return '0';
  return Math.abs(v) >= 100 ? NF0.format(v) : NF2.format(v);
}

/** Axis ticks: 9,500 in full, 12K and 1.5M from 10,000 up (they must fit the 42 px left of the plot). */
export function formatTick(v: number): string {
  return Math.abs(v) >= 10_000 ? NFC.format(v) : formatNumber(v);
}

/** A small count says "fewer than 5"; 0 and 5 up are numbers. */
export const FEW = 'fewer than 5';
export function countText(n: number): string {
  return n > 0 && n < 5 ? FEW : formatNumber(n);
}

/** Like countText for a table cell: small counts become the words, the rest stay numbers (so a column still sorts). */
export function countCell(n: number): number | string {
  return n > 0 && n < 5 ? FEW : n;
}

/** `part` of `whole` as a whole percent (42), 0 when there is no whole. */
export function wholePercent(part: number, whole: number): number {
  return whole > 0 && Number.isFinite(part) ? Math.round((part / whole) * 100) : 0;
}

/** 42 as '42%'. */
export function formatPercent(part: number, whole: number): string {
  return `${wholePercent(part, whole)}%`;
}

const ch = (n: number) => String.fromCharCode(n);
const range = (a: number, b: number) => `${ch(a)}-${ch(b)}`;
// direction marks and invisible characters: they can make a word or an address read backwards or look like another one
// (soft hyphen, combining grapheme joiner, Arabic letter mark, Hangul and half-width fillers, Mongolian free variation
// selectors, zero-width and direction marks, word joiner and isolates, the BOM, variation selectors and the tag characters)
const INVISIBLE = new RegExp(
  '[' + [
    '\u00ad', '\u034f', '\u061c', '\u115f', '\u1160', '\u180b-\u180f', '\u200b-\u200f', '\u202a-\u202e', '\u2060-\u2069',
    '\u3164', '\ufe00-\ufe0f', '\ufeff', '\uffa0', '\u{e0000}-\u{e007f}', '\u{e0100}-\u{e01ef}',
  ].join('') + ']',
  'gu',
);
const CONTROL = new RegExp(`[${[range(0, 0x1f), range(0x7f, 0x9f), range(0x2028, 0x2029)].join('')}]`, 'g');

/** Text that came from outside (a Google search word, a page path) made safe to show: direction marks and zero-width
 * characters removed, other control characters (a tab, a line break) turned into a space, spaces collapsed and trimmed. */
export function plainText(s: string): string {
  return String(s ?? '').replace(INVISIBLE, '').replace(CONTROL, ' ').replace(/ {2,}/g, ' ').trim();
}

/** A rate (0.004) as a percent with one decimal ('0.4%'): click rates are small, so a whole percent would hide them. */
export function formatRate(rate: number): string {
  return Number.isFinite(rate) ? `${(rate * 100).toFixed(1)}%` : '';
}

/** True when `value` is within 1% of one of the metric's thresholds, where rounding could put the text on the other side of the word. */
function nearEdge(metric: VitalMetric, value: number): boolean {
  return VITAL_THRESHOLDS[metric].some((t) => Math.abs(value - t) <= t * VITAL_EDGE);
}
const trimmed = (v: number, places: number) => String(Number(v.toFixed(places)));

/**
 * A page speed value in its own unit: LCP "2.40 s", INP "180 ms", CLS "0.082". ONE rule keeps the text and the word
 * together: within 1% of a threshold the value is shown at full precision (LCP in ms as "2,504 ms", INP "200.4 ms",
 * CLS "0.1004"), so "2.50 s" can never sit beside "Needs work" and "Good: 2.5 s or less".
 */
export function formatVital(metric: VitalMetric, value: number): string {
  if (!Number.isFinite(value)) return '';
  const near = nearEdge(metric, value);
  if (metric === 'lcp') return near ? `${Number(trimmed(value, 3)).toLocaleString('en-US', { maximumFractionDigits: 3 })} ms` : `${(value / 1000).toFixed(2)} s`;
  if (metric === 'inp') return near ? `${trimmed(value, 3)} ms` : `${Math.round(value)} ms`;
  return near ? trimmed(value, 6) : value.toFixed(3);
}

/** '3 views' / '1 view' with the number grouped. */
export function plural(n: number, one: string, many: string): string {
  return `${formatNumber(n)} ${n === 1 ? one : many}`;
}

/** 9 as '09:00' (a whole hour on a 24-hour clock). */
export function hourLabel(h: number): string {
  return `${String(h).padStart(2, '0')}:00`;
}

/** An ISO time as 'HH:MM' on a 24-hour clock, `offsetHours` after UTC (3 for Dar es Salaam); '' when it is not a time. */
export function clock24(iso: unknown, offsetHours = 0): string {
  if (typeof iso !== 'string' || !/T/.test(iso)) return '';
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t + offsetHours * 3600e3).toISOString().slice(11, 16) : '';
}

/** Tanzanian shillings with no decimals: 12500 as 'TSh 12,500'; a figure that is not a number is ''. */
export function formatTsh(v: number): string {
  if (!Number.isFinite(v)) return '';
  return `TSh ${NF0.format(Math.round(v))}`;
}
