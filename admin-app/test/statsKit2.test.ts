// B4b: the chart kit's new parts (partial style, sparkline, column chart, CSV button, previous line, ticks) and the
// shaping of the overview answer (today so far, previous line, sparklines, small countries).
import { describe, it, expect } from 'vitest';
import { render } from 'svelte/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Sparkline from '../src/renderer/charts/Sparkline.svelte';
import ColumnChart from '../src/renderer/charts/ColumnChart.svelte';
import DataTable from '../src/renderer/charts/DataTable.svelte';
import LineChart from '../src/renderer/charts/LineChart.svelte';
import ChartFrame from '../src/renderer/charts/ChartFrame.svelte';
import { splitPath } from '../src/renderer/charts/scale';
import { sparkGeometry } from '../src/renderer/charts/spark';
import { overviewChart, listRows } from '../src/renderer/lib/stats';
import { minuteColumns } from '../src/renderer/lib/statsCompare';

const ssr = render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
const html = (c: unknown, props: Record<string, unknown>) => ssr(c, { props }).body;
const x = (i: number) => i;
const y = (v: number) => v;

describe('splitPath: the "so far" style is its own, and wins over estimated', () => {
  it('a segment touching a partial day is dotted; estimated stays dashed; the rest solid', () => {
    const p = splitPath([1, 2, 3, 4, 5], [false, false, true, false, false], x, y, [false, false, false, false, true]);
    expect(p.solid).toBe('M0,1L1,2');
    expect(p.dashed).toBe('M1,2L2,3L3,4');
    expect(p.dotted).toBe('M3,4L4,5');
  });
  it('a partial day that is also estimated is dotted, not both', () => {
    const p = splitPath([1, 2, 3], [false, true, true], x, y, [false, false, true]);
    expect(p.dotted).toBe('M1,2L2,3');
    expect(p.dashed).toBe('M0,1L1,2');
  });
  it('without partial flags nothing is dotted (the old calls)', () => {
    expect(splitPath([1, 2], [false, false], x, y).dotted).toBe('');
  });
});

describe('sparkGeometry: gaps blank, end dot on the last number', () => {
  it('a gap breaks the line and the end dot is the last day with a number', () => {
    const g = sparkGeometry([1, null, 3, 4, null], [false, false, false, false, false], [false, false, false, false, false], 100, 30);
    expect(g.count).toBe(3);
    expect(g.solid.match(/M/g)!.length).toBe(1); // one run (3, 4); the lone first day is a dot
    expect(g.dots.map((d) => d.i)).toEqual([0]);
    expect(g.end).not.toBeNull();
    expect(g.end!.x).toBeCloseTo(3 + (3 * 94) / 4, 1);
  });
  it('estimated and partial days are dashed and dotted; all gaps give no end', () => {
    const g = sparkGeometry([1, 2, 3], [false, true, false], [false, false, true], 60, 20);
    expect(g.dashed).not.toBe('');
    expect(g.dotted).not.toBe('');
    expect(sparkGeometry([null, null], [], [], 60, 20).end).toBeNull();
  });
});

describe('Sparkline and ColumnChart', () => {
  it('Sparkline is hidden from screen readers; no numbers, no picture', () => {
    const out = html(Sparkline, { points: [1, 2, 3] });
    expect(out).toContain('aria-hidden="true"');
    expect(html(Sparkline, { points: [null, null] })).not.toContain('<svg');
  });
  it('ColumnChart: 30 columns at most one per counted minute, text alternative, the current minute dotted', () => {
    const minutes = Array.from({ length: 30 }, (_, i) => ({ at: new Date(Date.UTC(2027, 1, 5, 11, i)).toISOString(), views: i + 1, viewsEst: 0 }));
    const out = html(ColumnChart, { rows: minuteColumns(minutes) });
    expect(out).toContain('role="img"');
    expect(out).toContain('aria-label="Column chart of counted views per minute');
    expect((out.match(/<rect /g) ?? []).length).toBe(30);
    expect(out).toMatch(/class="col svelte-\w+ partial"/);
    expect(out).toContain('30 min ago');
    expect(out).toContain('>now<');
    expect(html(ColumnChart, { rows: [] })).toContain('No data for this range.');
  });
});

describe('DataTable: a CSV download on every table', () => {
  it('has the button and the table keeps its focusable region', () => {
    const out = html(DataTable, { columns: [{ key: 'a', label: 'A' }], rows: [{ a: 'x' }] });
    expect(out).toContain('data-testid="csv-download"');
    expect(out).toContain('Download CSV');
    expect(out).toContain('tabindex="0"');
  });
  it('shows "fewer than 5" as text', () => {
    expect(html(DataTable, { columns: [{ key: 'n', label: 'Name' }, { key: 'v', label: 'Views', numeric: true }], rows: [{ n: 'Kenya', v: 'fewer than 5' }] })).toContain('fewer than 5');
  });
  it('ChartFrame shows its footer line', () => {
    const out = html(ChartFrame, { title: 'T', source: 'our counter', footer: 'Days: Dar es Salaam time (UTC+3)', table: { columns: [], rows: [] } });
    expect(out).toContain('Days: Dar es Salaam time (UTC+3)');
  });
});

describe('LineChart: previous period, partial and ticks', () => {
  const days = ['2027-02-02', '2027-02-03', '2027-02-04', '2027-02-05'];
  const series = [
    { name: 'Counted views', points: [5, 6, 7, 3], fold: 'none' as const },
    { name: 'Previous 7 days', points: [null, 4, 5, null], fold: 'none' as const, style: 'previous' as const },
  ];
  it('the previous line is its own faint dotted path, today is dotted, ticks and their legend are drawn', () => {
    const out = html(LineChart, {
      series, days, partialDays: ['2027-02-05'], partialNote: 'Dotted: today so far, until 14:05',
      marks: { publish: [{ i: 1, day: '2027-02-03', titles: ['A post'] }], outage: [{ i: 2, day: '2027-02-04', reason: 'counting failed' }] },
    });
    expect(out).toMatch(/class="line prev/);
    expect(out).toMatch(/class="line dotted/);
    expect(out).toContain('Previous 7 days');
    expect(out).toContain('Dotted: today so far, until 14:05');
    expect(out).toContain('Day a post was published');
    expect(out).toContain('counting failed');
    expect(out).toContain('Published 3 February 2027: A post');
    // the summary (the text alternative) names the ticks
    expect(out).toMatch(/aria-label="[^"]*1 day with a post published/);
    expect(out).toMatch(/aria-label="[^"]*1 day without figures/);
  });
  it('old calls draw no ticks, no dotted legend', () => {
    const out = html(LineChart, { series: [series[0]], days });
    expect(out).not.toContain('Day a post was published');
    expect(out).not.toContain('Dotted:');
  });
});

describe('overviewChart: previous line, today so far, sparklines', () => {
  const answer = {
    range: { from: '2027-02-02', to: '2027-02-08' },
    series: [2, 3, 4, 5, 6, 7, 8].map((d) => ({ day: `2027-02-0${d}`, views: d * 10, viewsEst: 0 })),
    visitorsSeries: [2, 3, 4, 5, 6, 7, 8].map((d) => ({ day: `2027-02-0${d}`, dailyVisitors: d === 4 ? null : d, atLeast: d === 5 })),
    gaps: [], estimated: [],
    previous: { range: { from: '2027-01-25', to: '2027-01-31' }, series: [{ day: '2027-01-31', views: 9, viewsEst: 0 }, { day: '2027-01-30', views: 8, viewsEst: 0 }] },
    today: { views: 80, viewsEst: 0, until: '14:05' },
  };
  it('adds the previous line, dotted today, and the sparkline data', () => {
    const c = overviewChart(answer);
    expect(c.series.map((s) => s.name)).toEqual(['Counted views', 'Previous 7 days']);
    expect(c.series[1].style).toBe('previous');
    expect(c.series[1].points).toEqual([null, null, null, null, 8, 9, null]);
    expect(c.partialDays).toEqual(['2027-02-08']);
    expect(c.todayUntil).toBe('14:05');
    expect(c.viewsSpark.partial[6]).toBe(true);
    expect(c.visitorsSpark.points[2]).toBeNull();
    expect(c.visitorsSpark.est[3]).toBe(true);
    expect(c.table.columns.map((k) => k.label)).toContain('Previous 7 days');
  });
  it('no today and no previous: neither is invented', () => {
    const c = overviewChart({ ...answer, today: null, previous: null });
    expect(c.series).toHaveLength(1);
    expect(c.partialDays).toEqual([]);
    expect(c.todayUntil).toBeNull();
  });
});

describe('Real time: a country with a few views says "fewer than 5"', () => {
  it('bars keep their length; the number is words, in the bar list and the table', () => {
    const r = listRows([{ country: 'TZ', views: 40, viewsEst: 0 }, { country: 'KE', views: 3, viewsEst: 0 }, { country: 'UG', views: 5, viewsEst: 0 }], 'country');
    expect(r.bars.map((b) => b.display)).toEqual([undefined, 'fewer than 5', undefined]);
    expect(r.bars[1].value).toBe(3);
    expect(r.table.rows.map((row) => row.views)).toEqual([40, 'fewer than 5', 5]);
  });
  it('pages and channels keep their numbers', () => {
    const r = listRows([{ path: '/a', title: 'A', views: 2, viewsEst: 0 }], 'page');
    expect(r.bars[0].display).toBeUndefined();
    expect(r.table.rows[0].views).toBe(2);
  });
});

describe('the screens use the new parts', () => {
  const read = (p: string) => readFileSync(fileURLToPath(new URL(`../src/renderer/${p}`, import.meta.url)), 'utf8');
  it('Overview: chips from complete and previous (never the cards), the UTC+3 footer, sparklines, the week card', () => {
    const o = read('screens/stats/Overview.svelte');
    expect(o).toContain('overview.complete, overview.previous');
    expect(o).not.toMatch(/comparisonChip\([^)]*cards/);
    expect(o).toContain('Days: Dar es Salaam time (UTC+3)');
    expect(o).toContain('<Sparkline');
    expect(o).toContain('Last 7 complete days');
    expect(o).toContain('Group the chart by');
  });
  it('Real time: the headline and the columns, no bar list for the minutes', () => {
    const r = read('screens/stats/Realtime.svelte');
    expect(r).toContain('realtimeHeadline');
    expect(r).toContain('<ColumnChart');
  });
  it('the chart kit adds no storage and no network call', () => {
    for (const f of ['charts/Sparkline.svelte', 'charts/ColumnChart.svelte', 'charts/csv.ts', 'charts/download.ts', 'lib/statsCompare.ts']) {
      const t = read(f);
      expect(t).not.toMatch(/localStorage|sessionStorage|fetch\(|XMLHttpRequest/);
    }
  });
});
