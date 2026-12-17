// B4b fix round 1: `clamped` said in words, the All time chip, the screens' wiring proven by behaviour (the same
// functions and small components the Overview uses), CSV gaps, axis labels.
import { describe, it, expect } from 'vitest';
import { render } from 'svelte/server';
import ComparisonChip from '../src/renderer/screens/stats/ComparisonChip.svelte';
import GranSwitch from '../src/renderer/screens/stats/GranSwitch.svelte';
import { clampedNote, effectiveRangeLabel } from '../src/renderer/lib/stats';
import {
  chipFor, chipTip, comparisonChip, canGroupByWeek, weekGapNote, todaySoFarText, overviewSentence, minuteAxisLabel, groupWeeks,
} from '../src/renderer/lib/statsCompare';
import { csvCell, toCsv } from '../src/renderer/charts/csv';

const ssr = render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
const html = (c: unknown, props: Record<string, unknown>) => ssr(c, { props }).body;

const win = (over: Record<string, unknown> = {}) => ({
  range: { from: '2027-02-01', to: '2027-02-07' }, views: 150, viewsEst: 0, visitorsAvg: 20,
  engaged: { reads: 60, gaps: [] }, series: [], estimated: [], gaps: [], ...over,
});
const prev = () => win({ range: { from: '2027-01-25', to: '2027-01-31' }, views: 100, engaged: { reads: 50, gaps: [] } });
const overview = { complete: win(), previous: prev(), today: { views: 3, viewsEst: 0, until: '14:05' } };

describe('clamped is said in words, and the label follows the real range', () => {
  const clamped = { from: '2027-01-10', to: '2027-02-08', reason: 'rows_budget', asked: 'year' };
  it('names what is shown and what was asked', () => {
    expect(clampedNote({ clamped })).toBe('Showing the last 30 days; the server shortened the last 365 days to stay within its read limit.');
    expect(clampedNote({ clamped: { ...clamped, asked: 'all' } })).toMatch(/shortened all time/);
    expect(clampedNote({ clamped: { ...clamped, from: '2027-02-08' } })).toMatch(/^Showing today only;/);
  });
  it('says nothing when the range was not shortened or the answer is broken', () => {
    expect(clampedNote({ clamped: null })).toBeNull();
    expect(clampedNote({})).toBeNull();
    expect(clampedNote(null)).toBeNull();
    expect(clampedNote({ clamped: { from: 'x', to: 'y', asked: 'year' } })).toBeNull();
  });
  it('the range label is the real range, never the asked one', () => {
    expect(effectiveRangeLabel('year', undefined, { clamped })).toBe('Last 30 days');
    expect(effectiveRangeLabel('year', undefined, {})).toBe('Last 365 days');
    expect(effectiveRangeLabel('all', '2025-11-17', {})).toBe('All time, since 17 November 2025');
  });
  it('the sentence above the chart uses the real range', () => {
    const a = { range: { from: '2027-01-10', to: '2027-02-08' }, clamped, cards: { views: 40 }, series: [{ day: '2027-02-08', views: 40, viewsEst: 0 }], gaps: [], estimated: [] };
    const s = overviewSentence(a, 'year');
    expect(s).toMatch(/^Last 30 days: 40/);
    expect(s).not.toMatch(/365/);
  });
});

describe('All time: no chip at all, and a reason never carries a wrong label', () => {
  it('chipFor is null on Today, All time, a failed overview', () => {
    expect(chipFor('views', overview, 'today')).toBeNull();
    expect(chipFor('views', overview, 'all')).toBeNull();
    expect(chipFor('views', null, 'week')).toBeNull();
    expect(chipFor('views', overview, 'week')?.show).toBe(true);
  });
  it('the label of null windows is empty and the tip has no bracket', () => {
    const c = comparisonChip('views', null, null, 'all');
    expect(c.label).toBe('');
    expect(chipTip(c)).toBe('There is no earlier period to compare with.');
    const hidden = comparisonChip('views', win({ gaps: ['2027-02-02'] }), prev(), 'week');
    expect(chipTip(hidden)).toBe('A day in one of the periods has no figures yet. (last 7 complete days vs the 7 days before)');
  });
});

describe('screen wiring by behaviour', () => {
  it('ComparisonChip renders the chip, the reason when there is none, and nothing for null', () => {
    const shown = html(ComparisonChip, { chip: chipFor('views', overview, 'week'), testid: 'chip-views', id: 't1' });
    expect(shown).toContain('▲ Up 50%');
    expect(shown).toContain('last 7 complete days vs the 7 days before');
    const none = html(ComparisonChip, { chip: chipFor('views', { complete: win({ gaps: ['x'] }), previous: prev() }, 'week'), testid: 'chip-views', id: 't2' });
    expect(none).toContain('No comparison');
    expect(none).toContain('has no figures yet');
    expect(html(ComparisonChip, { chip: null, testid: 'chip-views', id: 't3' })).not.toContain('chip-views');
  });
  it('the chip info button is a 44 px target', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/renderer/screens/stats/ComparisonChip.svelte', import.meta.url), 'utf8');
    expect(src).toMatch(/inset:\s*-0\.65rem/);
  });
  it('Day / Week only on Month, Year and All time', () => {
    for (const r of ['month', 'year', 'all'] as const) {
      expect(canGroupByWeek(r)).toBe(true);
      expect(html(GranSwitch, { range: r, value: 'day', onchange: () => {} })).toContain('Week');
    }
    for (const r of ['today', 'week'] as const) {
      expect(canGroupByWeek(r)).toBe(false);
      expect(html(GranSwitch, { range: r, value: 'day', onchange: () => {} })).not.toContain('Week');
    }
    const on = html(GranSwitch, { range: 'month', value: 'week', onchange: () => {} });
    expect(on).toMatch(/aria-pressed="true"[^>]*>Week/);
  });
  it('the week note and "Today so far" are single sentences from the data', () => {
    const g = groupWeeks(['2027-02-01', '2027-02-02'], [{ name: 'c', points: [1, null] }], { estimatedDays: [], partialDays: [] });
    expect(weekGapNote(g)).toBe('1 week is left out because a day in it has no figures yet.');
    expect(weekGapNote(null)).toBeNull();
    expect(todaySoFarText(overview.today)).toBe('Today so far, until 14:05: 3 views, already in this number.');
    expect(todaySoFarText(null)).toBeNull();
  });
});

describe('CSV: a gap is an empty cell, and a leading space cannot hide a formula', () => {
  it('null and NaN are empty', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(Number.NaN)).toBe('');
    expect(toCsv([{ key: 'a', label: 'A' }, { key: 'b', label: 'B', numeric: true }], [{ a: 'x', b: null }])).toBe('﻿A,B\r\nx,\r\n');
  });
  it('whitespace before = + - @ is guarded too', () => {
    expect(csvCell(' =1+1')).toBe("' =1+1");
    expect(csvCell('\n=1')).toMatch(/^"'/);
  });
});

describe('Real time axis labels say the real minutes', () => {
  it('the first of 30 columns is 29 minutes ago, the middle is 15', () => {
    expect(minuteAxisLabel(0, 30)).toBe('29 min ago');
    expect(minuteAxisLabel(14, 30)).toBe('15 min ago');
    expect(minuteAxisLabel(29, 30)).toBe('now');
    expect(minuteAxisLabel(7, 30)).toBeNull();
  });
});
