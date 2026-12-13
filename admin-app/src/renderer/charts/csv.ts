// CSV of a data table (the download button of every DataTable). Pure.
// A text cell that starts with = + - @ (or a tab or carriage return) could be run as a formula by a spreadsheet, so it
// gets a leading apostrophe (the OWASP guard). Real numbers are written as numbers (a negative number is not text).
// A gap (null) is an EMPTY cell (a spreadsheet then treats it as missing, never as 0, and the column stays numeric). Fields with a comma, a quote
// or a line break are quoted; lines end in CRLF; a byte order mark makes Excel read UTF-8.

export interface CsvColumn {
  key: string;
  label: string;
  numeric?: boolean;
}
type Cell = string | number | null | undefined;

const NEEDS_QUOTES = /[",\r\n]/;
const FORMULA = /^(?:[\t\r]|\s*[=+\-@])/; // also after leading spaces or a line break

export function csvCell(v: Cell): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  let s = String(v);
  if (FORMULA.test(s)) s = `'${s}`;
  return NEEDS_QUOTES.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(columns: CsvColumn[], rows: Record<string, Cell>[]): string {
  const lines = [columns.map((c) => csvCell(c.label)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvCell(r[c.key])).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}

/** 'Views per day' -> 'views-per-day.csv' (letters and digits only, never a path). */
export function csvName(title: string): string {
  const s = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${s || 'table'}.csv`;
}
