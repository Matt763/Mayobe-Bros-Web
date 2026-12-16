// The chart kit's components rendered on the server (svelte/server, no DOM library): empty states, the focusable table,
// the folding note, the bar text, and the motion rules of the kit's styles.
import { describe, it, expect } from 'vitest';
import { render } from 'svelte/server';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import LineChart from '../src/renderer/charts/LineChart.svelte';
import BarList from '../src/renderer/charts/BarList.svelte';
import DataTable from '../src/renderer/charts/DataTable.svelte';
import ChartFrame from '../src/renderer/charts/ChartFrame.svelte';

const ssr = render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
const html = (c: unknown, props: Record<string, unknown>) => ssr(c, { props }).body;
const days = ['2027-01-01', '2027-01-02', '2027-01-03'];

describe('empty states say so plainly', () => {
  it('LineChart with every point a gap: the sentence, no plot, no axis', () => {
    const out = html(LineChart, { series: [{ name: 'Views', points: [null, null, null] }], days });
    expect(out).toContain('No data for this range.');
    expect(out).not.toContain('<svg class="svg');
    expect(out).not.toContain('role="img"');
  });
  it('LineChart with no series or no days', () => {
    expect(html(LineChart, { series: [], days })).toContain('No data for this range.');
    expect(html(LineChart, { series: [{ name: 'Views', points: [] }], days: [] })).toContain('No data for this range.');
  });
  it('LineChart with data draws the plot and not the sentence', () => {
    const out = html(LineChart, { series: [{ name: 'Views', points: [1, null, 3] }], days });
    expect(out).toContain('role="img"');
    expect(out).not.toContain('No data for this range.');
  });
  it('BarList with no rows', () => {
    const out = html(BarList, { rows: [] });
    expect(out).toContain('No data for this range.');
    expect(out).not.toContain('<ul');
  });
  it('DataTable with no rows keeps its header and says the same line', () => {
    const out = html(DataTable, { columns: [{ key: 'day', label: 'Day' }, { key: 'v', label: 'Views', numeric: true }], rows: [] });
    expect(out).toContain('No data for this range.');
    expect(out).toMatch(/colspan="2"/);
  });
});

describe('DataTable keyboard', () => {
  it('the scroll region is in the Tab order with a role and a name', () => {
    const out = html(DataTable, { columns: [{ key: 'day', label: 'Day' }], rows: [{ day: 'a' }], caption: 'Views by day' });
    expect(out).toMatch(/<div[^>]*class="wrap[^"]*"[^>]*>/);
    const wrap = out.match(/<div[^>]*class="wrap[^"]*"[^>]*>/)![0];
    expect(wrap).toContain('tabindex="0"');
    expect(wrap).toContain('role="region"');
    expect(wrap).toContain('aria-label="Views by day"');
  });
  it('the focus ring comes from the theme token', () => {
    const src = readFileSync(fileURLToPath(new URL('../src/renderer/charts/DataTable.svelte', import.meta.url)), 'utf8');
    expect(src).toMatch(/\.wrap:focus-visible\s*\{[^}]*var\(--t-focus\)/);
  });
  it('a gap cell says No data, never 0', () => {
    const out = html(DataTable, { columns: [{ key: 'day', label: 'Day' }, { key: 'v', label: 'Views', numeric: true }], rows: [{ day: 'a', v: null }] });
    expect(out).toContain('No data');
    expect(out).not.toMatch(/>0</);
  });
});

describe('LineChart folding and live region', () => {
  it("measures that may not be added are listed under the legend, not drawn as Other", () => {
    const series = [1, 2, 3, 4, 5].map((n) => ({ name: `Query ${n}`, points: [n, n, n], fold: 'none' }));
    const out = html(LineChart, { series, days });
    expect(out).toContain('In the table only (not added together): Query 5.');
    expect(out).not.toContain('>Other<');
  });
  it('counts fold into Other', () => {
    const series = [1, 2, 3, 4, 5].map((n) => ({ name: `Source ${n}`, points: [n, n, n] }));
    expect(html(LineChart, { series, days })).toContain('Other');
  });
  it('the live region starts empty (nothing is said until a key or a settled pointer)', () => {
    const out = html(LineChart, { series: [{ name: 'Views', points: [1, 2, 3] }], days });
    expect(out).toMatch(/aria-live="polite"[^>]*><\/p>/);
  });
});

describe('BarList text', () => {
  it('a space before "(of which N estimated)"', () => {
    const out = html(BarList, { rows: [{ key: 'tz', label: 'Tanzania', value: 12345, est: 2000 }] });
    expect(out.replace(/<!--[^>]*-->/g, '')).toMatch(/12,345 <span class="est-note[^"]*">\(of which 2,000 estimated\)/);
  });
});

describe('ChartFrame', () => {
  it('names the source and offers the table', () => {
    const out = html(ChartFrame, { title: 'Views', source: 'our counter', table: { columns: [], rows: [] } });
    expect(out).toContain('Source: our counter'); // in the "i" next to the title, not printed under it
    expect(out).toContain('role="tooltip"');
    expect(out).not.toMatch(/<p class="source/);
    expect(out).toContain('aria-pressed="false"');
  });
});

describe('motion rules of the kit', () => {
  const dir = fileURLToPath(new URL('../src/renderer/charts/', import.meta.url));
  const css = readdirSync(dir).filter((f) => f.endsWith('.svelte')).map((f) => readFileSync(dir + f, 'utf8'));
  it('keyframes are named mbc-* and animate opacity and transform only (nothing that changes the layout)', () => {
    for (const src of css) {
      for (const m of src.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?)\}\s*\}/g)) {
        expect(m[1]).toMatch(/^mbc-/);
        const props = [...m[2].matchAll(/([a-z-]+)\s*:/g)].map((p) => p[1]);
        expect(props.every((p) => p === 'opacity' || p === 'transform')).toBe(true);
      }
    }
  });
  it('every file with an animation turns it off under reduced motion', () => {
    for (const src of css) if (/animation:\s*mbc-/.test(src)) expect(src).toMatch(/prefers-reduced-motion: reduce\)\s*\{[^}]*animation: none/);
  });
});
