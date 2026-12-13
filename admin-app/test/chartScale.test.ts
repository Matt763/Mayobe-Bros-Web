import { describe, it, expect } from 'vitest';
import { niceTicks, xDays, pathFor, splitPath, runs, foldSeries, lineSummary, formatNumber, barWidths } from '../src/renderer/charts/scale';

describe('barWidths', () => {
  it('scales to the largest value, the estimated part inside the bar', () => {
    expect(barWidths([{ key: 'a', label: 'A', value: 200, est: 50 }, { key: 'b', label: 'B', value: 100 }])).toEqual([{ whole: 100, est: 25 }, { whole: 50, est: 0 }]);
  });
  it('an estimate larger than the value is capped, a zero max or value is an empty bar', () => {
    expect(barWidths([{ key: 'a', label: 'A', value: 10, est: 40 }], 20)).toEqual([{ whole: 50, est: 50 }]);
    expect(barWidths([{ key: 'a', label: 'A', value: 0 }])).toEqual([{ whole: 0, est: 0 }]);
  });
});

describe('splitPath (estimated days dashed, gaps stay gaps)', () => {
  const x = (i: number) => i;
  const y = (v: number) => v;
  it('a segment touching an estimated day is dashed, the others solid', () => {
    const p = splitPath([1, 2, 3, 4], [false, false, true, false], x, y);
    expect(p.solid).toBe('M0,1L1,2');
    expect(p.dashed).toBe('M1,2L2,3L3,4');
    expect(p.dots).toEqual([]);
  });
  it('a gap breaks both, and a lone day between gaps is a dot', () => {
    const p = splitPath([1, null, 3, null, 5, 6], [false, false, false, false, false, false], x, y);
    expect(p.solid).toBe('M4,5L5,6');
    expect(p.dashed).toBe('');
    expect(p.dots.map((d) => d.i)).toEqual([0, 2]);
  });
  it('a lone estimated day is a dot marked estimated', () => {
    const p = splitPath([null, 2, null], [false, true, false], x, y);
    expect(p.dots).toEqual([{ i: 1, x: 1, y: 2, est: true }]);
  });
});

describe('runs', () => {
  it('groups consecutive marked days', () => {
    expect(runs(['a', 'b', 'c', 'd', 'e'], new Set(['b', 'c', 'e']))).toEqual([{ from: 1, to: 2 }, { from: 4, to: 4 }]);
    expect(runs(['a'], new Set())).toEqual([]);
  });
});

describe('foldSeries', () => {
  it('keeps 4 and folds the rest into Other (a gap in any part is a gap)', () => {
    const s = [1, 2, 3, 4, 5, 6].map((n) => ({ name: `S${n}`, points: [n, n, n === 6 ? null : n] }));
    const f = foldSeries(s);
    expect(f.map((x) => x.name)).toEqual(['S1', 'S2', 'S3', 'Other']);
    expect(f[3].points).toEqual([15, 15, null]);
    expect(f[3].other).toBe(true);
  });
  it('4 or fewer stay as they are', () => expect(foldSeries([{ name: 'A', points: [1] }])).toEqual([{ name: 'A', points: [1] }]));
});

describe('lineSummary (the aria-label)', () => {
  it('names the range, each series, the latest and highest day, gaps and estimates', () => {
    const s = lineSummary([{ name: 'Views', points: [10, null, 1200] }], ['2027-01-01', '2027-01-02', '2027-01-03'], ['2027-01-03']);
    expect(s).toBe('Line chart, 1 January 2027 to 3 January 2027. Views: latest 1,200 on 3 January 2027 (estimated), highest 1,200 on 3 January 2027 (estimated). 1 day with no data. 1 day estimated.');
  });
  it('a series with no data says so', () => {
    expect(lineSummary([{ name: 'Views', points: [null] }], ['2027-01-01'], [])).toBe('Line chart, 1 January 2027. Views: no data. 1 day with no data.');
  });
  it('formats numbers with thousands separators', () => expect(formatNumber(1234567.4)).toBe('1,234,567'));
});

describe('niceTicks', () => {
  it('0..97 in 5 steps is 0, 20, ... 100', () => expect(niceTicks(0, 97, 5)).toEqual([0, 20, 40, 60, 80, 100]));
  it('covers the range with round steps', () => {
    expect(niceTicks(0, 1, 5)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    expect(niceTicks(0, 1234, 4)).toEqual([0, 500, 1000, 1500]);
    expect(niceTicks(3, 47, 5)).toEqual([0, 10, 20, 30, 40, 50]);
  });
  it('an empty or flat range still gives a usable axis', () => {
    expect(niceTicks(0, 0, 5)).toEqual([0, 1]);
    const t = niceTicks(5, 5, 5);
    expect(t[0]).toBeLessThanOrEqual(5);
    expect(t[t.length - 1]).toBeGreaterThan(5);
  });
});

describe('xDays', () => {
  it('lists every day from..to inclusive', () => {
    expect(xDays('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  });
  it('one day and a reversed range', () => {
    expect(xDays('2027-03-01', '2027-03-01')).toEqual(['2027-03-01']);
    expect(xDays('2027-03-02', '2027-03-01')).toEqual([]);
  });
  it('crosses a leap day', () => expect(xDays('2028-02-28', '2028-03-01')).toHaveLength(3));
});

describe('pathFor', () => {
  const x = (i: number) => i * 10;
  const y = (v: number) => 100 - v;
  it('a null is a gap: two M commands', () => {
    const d = pathFor([1, null, 3], x, y);
    expect(d.match(/M/g)).toHaveLength(2);
    expect(d).toBe('M0,99M20,97');
  });
  it('a run is one M then L', () => expect(pathFor([1, 2, 3], x, y)).toBe('M0,99L10,98L20,97'));
  it('all gaps is an empty path', () => expect(pathFor([null, null], x, y)).toBe(''));
});
