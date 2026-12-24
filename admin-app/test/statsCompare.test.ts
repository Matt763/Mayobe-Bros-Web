// B4b: the pure logic of the Overview and Real time upgrades: comparison chips (the binding rules of the B1b review),
// the previous-period line, Monday weeks, "fewer than 5", the ticks on the time axis, the sentences, and CSV.
import { describe, it, expect } from 'vitest';
import {
  comparisonChip, previousLine, mondayOf, groupWeeks, countText, tickMarks, overviewSentence, weeklySummary,
  minuteColumns, realtimeHeadline, columnSummary, minuteAxisLabel,
} from '../src/renderer/lib/statsCompare';
import { toCsv, csvCell } from '../src/renderer/charts/csv';

const win = (over: Record<string, unknown> = {}) => ({
  range: { from: '2027-02-01', to: '2027-02-07' },
  views: 150, viewsEst: 0, visitorsAvg: 20,
  engaged: { source: 'engage', readsDay: 'utc', reads: 60, gaps: [] },
  series: [], visitorsSeries: [], estimated: [], gaps: [], states: [], partial: false,
  ...over,
});
const prev = (over: Record<string, unknown> = {}) => win({ range: { from: '2027-01-25', to: '2027-01-31' }, views: 100, visitorsAvg: 10, engaged: { source: 'engage', readsDay: 'utc', reads: 50, gaps: [] }, ...over });

describe('comparisonChip: complete days against the days before, and when to say nothing', () => {
  it('shows arrow, word and whole percent with the label of the range', () => {
    const c = comparisonChip('views', win(), prev(), 'week');
    expect(c.show).toBe(true);
    if (!c.show) return;
    expect(c.direction).toBe('up');
    expect(c.percent).toBe(50);
    expect(c.text).toBe('▲ Up 50%');
    expect(c.label).toBe('last 7 complete days vs the 7 days before');
    expect(c.tooltip).toContain('1 Feb');
  });
  it('down and no change; percent comes from views only, viewsEst is never added', () => {
    const d = comparisonChip('views', win({ views: 60, viewsEst: 0 }), prev({ views: 100 }), 'week');
    expect(d.show && d.text).toBe('▼ Down 40%');
    const same = comparisonChip('views', win({ views: 100, viewsEst: 900 }), prev({ views: 100 }), 'week');
    expect(same.show && same.text).toBe('▬ No change');
  });
  it('label per range', () => {
    const m = comparisonChip('views', win({ range: { from: '2027-01-02', to: '2027-01-31' } }), prev({ range: { from: '2026-12-03', to: '2027-01-01' } }), 'month');
    expect(m.label).toBe('last 30 complete days vs the 30 days before');
    const t = comparisonChip('views', win({ range: { from: '2027-02-07', to: '2027-02-07' } }), prev({ range: { from: '2027-02-06', to: '2027-02-06' } }), 'today');
    expect(t.label).toBe('yesterday vs the day before');
  });
  it('no chip for all time (null windows) and says why', () => {
    const c = comparisonChip('views', null, null, 'all');
    expect(c.show).toBe(false);
    if (!c.show) expect(c.reason).toMatch(/earlier period/);
  });
  it('no chip with a gap in either window (not_counted days are gaps too)', () => {
    const a = comparisonChip('views', win({ gaps: ['2027-02-03'] }), prev(), 'week');
    expect(a.show).toBe(false);
    const b = comparisonChip('views', win(), prev({ gaps: ['2027-01-25'], states: [{ day: '2027-01-25', state: 'not_counted' }] }), 'week');
    expect(b.show).toBe(false);
    if (!b.show) expect(b.reason).toMatch(/no figures/);
  });
  it('no chip with estimated hours in either window', () => {
    const e = [{ day: '2027-02-02', hours: [9], rate: 4 }];
    expect(comparisonChip('views', win({ estimated: e }), prev(), 'week').show).toBe(false);
    expect(comparisonChip('views', win(), prev({ estimated: e }), 'week').show).toBe(false);
  });
  it('no chip under 50 views on either side (50 is enough)', () => {
    expect(comparisonChip('views', win({ views: 49 }), prev(), 'week').show).toBe(false);
    expect(comparisonChip('views', win(), prev({ views: 49 }), 'week').show).toBe(false);
    expect(comparisonChip('views', win({ views: 50 }), prev({ views: 50 }), 'week').show).toBe(true);
    expect(comparisonChip('views', win({ views: null }), prev(), 'week').show).toBe(false);
  });
  it('the first failing reason is the one told', () => {
    const c = comparisonChip('views', win({ gaps: ['2027-02-03'], views: 3 }), prev({ estimated: [{ day: 'x', hours: [1], rate: 2 }] }), 'week');
    expect(c.show).toBe(false);
    if (!c.show) expect(c.reason).toMatch(/no figures/);
  });
  it('visitors compare visitorsAvg under the same rules', () => {
    const c = comparisonChip('visitors', win(), prev(), 'week');
    expect(c.show && c.percent).toBe(100);
    expect(comparisonChip('visitors', win({ visitorsAvg: null }), prev(), 'week').show).toBe(false);
    expect(comparisonChip('visitors', win({ gaps: ['2027-02-03'] }), prev(), 'week').show).toBe(false);
  });
  it('engaged reads compare reads with reads, need no engaged gaps, and never say "the same 7 days"', () => {
    const c = comparisonChip('reads', win(), prev(), 'week');
    expect(c.show).toBe(true);
    if (c.show) {
      expect(c.percent).toBe(20);
      expect(c.tooltip).not.toMatch(/same 7 days/);
      expect(c.tooltip).toMatch(/UTC/);
    }
    expect(comparisonChip('reads', win({ engaged: { reads: 60, gaps: ['2027-02-06'] } }), prev(), 'week').show).toBe(false);
    expect(comparisonChip('reads', win({ engaged: { reads: null, gaps: [] } }), prev(), 'week').show).toBe(false);
    // counter gaps do not stop the reads chip: another source
    expect(comparisonChip('reads', win({ gaps: ['2027-02-03'] }), prev(), 'week').show).toBe(true);
  });
  it('a hostile or broken window shows nothing instead of throwing', () => {
    expect(comparisonChip('views', 'x' as never, 5 as never, 'week').show).toBe(false);
  });
});

describe('previousLine: the earlier period drawn on the days of this one', () => {
  const days = ['2027-02-02', '2027-02-03', '2027-02-04', '2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08'];
  const p = {
    range: { from: '2027-01-25', to: '2027-01-31' },
    series: [
      { day: '2027-01-25', views: 5, viewsEst: 0 }, { day: '2027-01-26', views: 6, viewsEst: 0 }, { day: '2027-01-27', views: null, viewsEst: null },
      { day: '2027-01-28', views: 8, viewsEst: 0 }, { day: '2027-01-29', views: 9, viewsEst: 0 }, { day: '2027-01-30', views: 10, viewsEst: 0 }, { day: '2027-01-31', views: 11, viewsEst: 0 },
    ],
  };
  it('each point goes to its day plus 7; before the range starts is dropped; null breaks the line', () => {
    expect(previousLine(p, days)).toEqual([6, null, 8, 9, 10, 11, null]);
  });
  it('the last day (today) has no previous point', () => {
    const line = previousLine(p, days)!;
    expect(line[line.length - 1]).toBeNull();
  });
  it('a one-day range (today) and all time have no previous line', () => {
    const one = { range: { from: '2027-02-05', to: '2027-02-05' }, series: [{ day: '2027-02-05', views: 4, viewsEst: 0 }] };
    expect(previousLine(one, ['2027-02-08'])).toBeNull();
    expect(previousLine(null, days)).toBeNull();
  });
});

describe('Monday weeks', () => {
  it('mondayOf: the Monday on or before a day (Sunday belongs to the week before)', () => {
    expect(mondayOf('2027-02-03')).toBe('2027-02-01'); // Wednesday
    expect(mondayOf('2027-02-01')).toBe('2027-02-01');
    expect(mondayOf('2027-02-07')).toBe('2027-02-01'); // Sunday
    expect(mondayOf('2027-02-08')).toBe('2027-02-08');
  });
  const days: string[] = [];
  for (let d = 3; d <= 21; d++) days.push(`2027-02-${String(d).padStart(2, '0')}`); // Wed 3 Feb to Sun 21 Feb
  const ones = days.map(() => 1);
  it('sums whole weeks and marks the first (cut by the range) as partial', () => {
    const g = groupWeeks(days, [{ name: 'Counted views', points: ones }], { estimatedDays: [], partialDays: [] });
    expect(g.days).toEqual(['2027-02-01', '2027-02-08', '2027-02-15']);
    expect(g.series[0].points).toEqual([5, 7, 7]);
    expect(g.partialDays).toEqual(['2027-02-01']);
  });
  it('a week with a gap day is a gap, never a smaller sum or zero', () => {
    const pts: (number | null)[] = [...ones];
    pts[8] = null; // 11 Feb
    const g = groupWeeks(days, [{ name: 'Counted views', points: pts }], { estimatedDays: [], partialDays: [] });
    expect(g.series[0].points).toEqual([5, null, 7]);
    expect(g.gapWeeks).toBe(1);
  });
  it('estimated days make their week dashed; today so far makes its week partial', () => {
    const g = groupWeeks(days, [{ name: 'Counted views', points: ones }], { estimatedDays: ['2027-02-10'], partialDays: ['2027-02-21'] });
    expect(g.estimatedDays).toEqual(['2027-02-08']);
    expect(g.partialDays).toContain('2027-02-15');
  });
});

describe('small counts', () => {
  it('1 to 4 say "fewer than 5"; 0 and 5 up are numbers', () => {
    expect(countText(1)).toBe('fewer than 5');
    expect(countText(4)).toBe('fewer than 5');
    expect(countText(0)).toBe('0');
    expect(countText(5)).toBe('5');
    expect(countText(12345)).toBe('12,345');
  });
});

describe('ticks on the time axis', () => {
  const days = ['2027-02-01', '2027-02-02', '2027-02-03', '2027-02-04'];
  it('publishing ticks come from live posts inside the range; several on a day share one tick', () => {
    const posts = [
      { slug: 'a', title: 'A', status: 'live', date: '2027-02-02' },
      { slug: 'b', title: 'B', status: 'live+draft', date: '2027-02-02' },
      { slug: 'c', title: 'C', status: 'draft', date: '2027-02-03' },
      { slug: 'd', title: 'D', status: 'live', date: '2027-01-01' },
    ];
    const t = tickMarks(days, posts, [], 'day');
    expect(t.publish).toEqual([{ i: 1, day: '2027-02-02', titles: ['A', 'B'] }]);
    expect(t.outage).toEqual([]);
  });
  it('outage ticks come from the server states with a reason in words', () => {
    const t = tickMarks(days, [], [{ day: '2027-02-03', state: 'failed' }, { day: '2027-02-04', state: 'pending' }, { day: '2026-01-01', state: 'failed' }], 'day');
    expect(t.outage.map((o) => [o.i, o.reason])).toEqual([[2, 'counting failed'], [3, 'not counted yet']]);
  });
  it('in week mode a day belongs to its week', () => {
    const wk = ['2027-02-01', '2027-02-08'];
    const t = tickMarks(wk, [{ slug: 'a', title: 'A', status: 'live', date: '2027-02-10' }], [], 'week');
    expect(t.publish[0].i).toBe(1);
  });
});

describe('sentences', () => {
  const answer = {
    range: { from: '2027-02-02', to: '2027-02-04' },
    cards: { views: 60, viewsEst: 0 },
    series: [{ day: '2027-02-02', views: 10, viewsEst: 0 }, { day: '2027-02-03', views: 40, viewsEst: 0 }, { day: '2027-02-04', views: null, viewsEst: null }],
    gaps: ['2027-02-04'], estimated: [],
  };
  it('one sentence: total, busiest day, gap days', () => {
    const s = overviewSentence(answer, 'week');
    expect(s).toContain('60');
    expect(s).toContain('Wed 3 Feb');
    expect(s).toMatch(/1 day/);
    expect(s.match(/\./g)!.length).toBe(1);
  });
  it('nothing counted says so', () => {
    expect(overviewSentence({ range: answer.range, cards: { views: null }, series: [], gaps: [], estimated: [] }, 'week')).toMatch(/No views/);
  });
  it('weekly summary: five sentences, each with its source; comparison or the reason it is missing', () => {
    const a = { complete: win({ series: [{ day: '2027-02-01', views: 30, viewsEst: 0 }, { day: '2027-02-02', views: 120, viewsEst: 0 }] }), previous: prev(), today: { views: 3, viewsEst: 0, until: '14:05' } };
    const s = weeklySummary(a)!;
    expect(s).toHaveLength(5);
    expect(s[0]).toMatch(/our counter/);
    expect(s[0]).toMatch(/up 50%/i);
    expect(s[1]).toContain('Tue 2 Feb');
    expect(s[3]).toMatch(/reads count/);
    for (const x of s) expect(x.endsWith('.')).toBe(true);
    const gappy = weeklySummary({ complete: win({ gaps: ['2027-02-03'] }), previous: prev() })!;
    expect(gappy[0]).toMatch(/no comparison/i);
    expect(gappy[4]).toMatch(/1 day/);
    expect(weeklySummary({ complete: null, previous: null })).toBeNull();
  });
});

describe('real time columns', () => {
  const minutes = Array.from({ length: 30 }, (_, i) => ({ at: new Date(Date.UTC(2027, 1, 5, 11, i)).toISOString(), views: i === 29 ? 2 : i % 3, viewsEst: 5 }));
  it('30 columns in time order; the last (the current minute) is partial; estimated views are not in the value', () => {
    const c = minuteColumns(minutes);
    expect(c).toHaveLength(30);
    expect(c[0].label).toBe('14:00');
    expect(c[29].partial).toBe(true);
    expect(c.slice(0, 29).every((r) => !r.partial)).toBe(true);
    expect(c[29].value).toBe(2);
  });
  it('headline sums counted views only', () => {
    expect(realtimeHeadline(minutes)).toBe('Views in the last 30 minutes: 30');
    expect(realtimeHeadline([])).toBe('Views in the last 30 minutes: 0');
  });
  it('axis labels: 29 min ago, 15 min ago, now', () => {
    expect(minuteAxisLabel(0, 30)).toBe('29 min ago');
    expect(minuteAxisLabel(14, 30)).toBe('15 min ago');
    expect(minuteAxisLabel(29, 30)).toBe('now');
    expect(minuteAxisLabel(7, 30)).toBeNull();
  });
  it('the summary names the total, the busiest minute and the dotted one', () => {
    const s = columnSummary(minuteColumns(minutes));
    expect(s).toMatch(/30 views/);
    expect(s).toMatch(/current minute/);
  });
});

describe('CSV: escaped, and spreadsheets cannot run a cell', () => {
  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('a\nb')).toBe('"a\nb"');
    expect(csvCell('plain')).toBe('plain');
  });
  it('a text cell that starts with = + - @ (or tab or CR) is made safe with a leading apostrophe', () => {
    for (const bad of ['=SUM(A1)', '+1+1', '-2+3', '@cmd', '\t=1', '\r=1']) expect(csvCell(bad).replace(/^"/, '')).toMatch(/^'/);
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
  });
  it('real numbers are written as numbers, including negative ones; null is an empty cell', () => {
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(1234.5)).toBe('1234.5');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(Number.NaN)).toBe('');
  });
  it('toCsv: a header row, one line per row, CRLF, a byte order mark for Excel', () => {
    const out = toCsv([{ key: 'a', label: 'Name' }, { key: 'b', label: 'Views, counted', numeric: true }], [{ a: '=x', b: 3 }, { a: 'y', b: null }]);
    expect(out).toBe('﻿Name,"Views, counted"\r\n\'=x,3\r\ny,\r\n');
  });
});

describe('days the counter was switched off for some hours', () => {
  const off = [{ day: '2027-02-03', state: 'counter_off', hours: 14 }];
  it('no comparison: those counts are too low', () => {
    const a = comparisonChip('views', win({ states: off }), prev(), 'week');
    expect(a.show).toBe(false);
    expect((a as { reason: string }).reason).toBe('The counter was off for some hours in one of the periods.');
    expect(comparisonChip('visitors', win(), prev({ states: [{ day: '2027-01-25', state: 'counter_off', hours: 3 }] }), 'week').show).toBe(false);
  });
  it('the mark on the chart and the sentence say it, with the hours', () => {
    const t = tickMarks(['2027-02-02', '2027-02-03'], [], off, 'day');
    expect(t.outage).toEqual([{ i: 1, day: '2027-02-03', reason: 'the counter was off for 14 hours, so this day is too low', low: true }]);
    expect(tickMarks(['2027-02-03'], [], [{ day: '2027-02-03', state: 'counter_off', hours: 1 }], 'day').outage[0].reason).toContain('for 1 hour,');
    const s = overviewSentence({ range: { from: '2027-02-02', to: '2027-02-03' }, cards: { views: 42 }, series: [{ day: '2027-02-02', views: 21 }, { day: '2027-02-03', views: 21 }], gaps: [], estimated: [], states: off }, 'week');
    expect(s).toMatch(/1 day too low because the counter was off for some hours\.$/);
  });
});
