import { describe, it, expect } from 'vitest';
import { niceTicks, xDays, pathFor, splitPath, runs, foldSeries, lineSummary, formatNumber, formatTick, barWidths, hasData, lineTable, daySentence, createAnnouncer, endLabels, guessWidth, isEmptyBars } from '../src/renderer/charts/scale';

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
  it('counts (fold sum, the default): keeps 3 and adds the rest into Other, which takes the 4th slot (a gap in any part is a gap)', () => {
    const s = [1, 2, 3, 4, 5, 6].map((n) => ({ name: `S${n}`, points: [n, n, n === 6 ? null : n] }));
    const f = foldSeries(s);
    expect(f.shown.map((x) => x.name)).toEqual(['S1', 'S2', 'S3', 'Other']);
    expect(f.shown[3].points).toEqual([15, 15, null]);
    expect(f.shown[3].other).toBe(true);
    expect(f.hidden).toEqual([]);
  });
  it("measures (fold 'none', e.g. average position) are never added: 4 drawn, the rest only in the table", () => {
    const s = [1, 2, 3, 4, 5, 6].map((n) => ({ name: `Q${n}`, points: [n, n], fold: 'none' as const }));
    const f = foldSeries(s);
    expect(f.shown.map((x) => x.name)).toEqual(['Q1', 'Q2', 'Q3', 'Q4']);
    expect(f.hidden.map((x) => x.name)).toEqual(['Q5', 'Q6']);
    expect(f.shown.some((x) => x.other)).toBe(false);
  });
  it("one measure among the extras is enough to add nothing", () => {
    const s = [1, 2, 3, 4, 5].map((n) => ({ name: `S${n}`, points: [n], fold: n === 5 ? ('none' as const) : ('sum' as const) }));
    const f = foldSeries(s);
    expect(f.shown.map((x) => x.name)).toEqual(['S1', 'S2', 'S3', 'S4']);
    expect(f.hidden.map((x) => x.name)).toEqual(['S5']);
  });
  it('4 or fewer stay as they are', () => expect(foldSeries([{ name: 'A', points: [1] }])).toEqual({ shown: [{ name: 'A', points: [1] }], hidden: [] }));
});

describe('empty data', () => {
  it('hasData is false when every point is a gap or there are no series', () => {
    expect(hasData([])).toBe(false);
    expect(hasData([{ name: 'Views', points: [null, null] }])).toBe(false);
    expect(hasData([{ name: 'Views', points: [null, 0] }])).toBe(true);
  });
  it('isEmptyBars is true for no rows', () => {
    expect(isEmptyBars([])).toBe(true);
    expect(isEmptyBars([{ key: 'a', label: 'A', value: 0 }])).toBe(false);
  });
});

describe('lineTable', () => {
  it('a row per day in words, every series (also hidden ones), gaps as null, an Estimated column', () => {
    const t = lineTable([{ name: 'Views', points: [5, null] }], ['2027-01-01', '2027-01-02'], ['2027-01-02']);
    expect(t.columns.map((c) => c.label)).toEqual(['Day', 'Views', 'Estimated']);
    expect(t.rows).toEqual([{ day: '1 January 2027', s0: 5, est: 'No' }, { day: '2 January 2027', s0: null, est: 'Yes' }]);
  });
  it('no Estimated column when nothing is estimated', () => {
    expect(lineTable([{ name: 'Views', points: [1] }], ['2027-01-01']).columns.map((c) => c.key)).toEqual(['day', 's0']);
  });
});

describe('integer and compact ticks', () => {
  it('counts never get half steps', () => {
    expect(niceTicks(0, 1, 4, { integer: true })).toEqual([0, 1]);
    expect(niceTicks(0, 3, 4, { integer: true })).toEqual([0, 1, 2, 3]);
  });
  it('ticks from 10,000 are compact', () => {
    expect(formatTick(9500)).toBe('9,500');
    expect(formatTick(12000)).toBe('12K');
    expect(formatTick(1500000)).toBe('1.5M');
  });
});

describe('live region', () => {
  it('a short day sentence', () => {
    const days = ['2028-02-14'];
    expect(daySentence([{ name: 'views', points: [120] }], days, 0, true)).toBe('Mon 14 Feb: 120 views, estimated');
    expect(daySentence([{ name: 'Search', points: [120] }, { name: 'Direct', points: [null] }], days, 0, false)).toBe('Mon 14 Feb: Search 120, Direct no data');
  });

  function fake() {
    let now = 0;
    const timers = new Map<number, { at: number; f: () => void }>();
    let id = 0;
    return {
      set: (f: () => void, ms: number) => {
        timers.set(++id, { at: now + ms, f });
        return id;
      },
      clear: (h: unknown) => void timers.delete(h as number),
      advance(ms: number) {
        now += ms;
        for (const [k, t] of [...timers]) if (t.at <= now) {
          timers.delete(k);
          t.f();
        }
      },
    };
  }

  it('keyboard moves are said at once', () => {
    const said: string[] = [];
    const a = createAnnouncer((t) => said.push(t), 600, fake());
    a.key('Mon 1 Feb: 3 views');
    a.key('Tue 2 Feb: 4 views');
    expect(said).toEqual(['Mon 1 Feb: 3 views', 'Tue 2 Feb: 4 views']);
  });
  it('a pointer sweep says nothing until it rests 600 ms, then only the last day', () => {
    const said: string[] = [];
    const t = fake();
    const a = createAnnouncer((x) => said.push(x), 600, t);
    for (let d = 1; d <= 90; d++) {
      a.pointer(`day ${d}`);
      t.advance(16);
    }
    expect(said).toEqual([]);
    t.advance(599);
    expect(said).toEqual(['day 90']);
  });
  it('leaving drops the waiting sentence; the same sentence is not said twice in a row', () => {
    const said: string[] = [];
    const t = fake();
    const a = createAnnouncer((x) => said.push(x), 600, t);
    a.pointer('day 1');
    a.leave();
    t.advance(1000);
    expect(said).toEqual([]);
    a.key('day 2');
    a.pointer('day 2');
    t.advance(600);
    expect(said).toEqual(['day 2']);
  });
});

describe('endLabels (direct labels at the line ends)', () => {
  const width = (s: string) => s.length * 7;
  it('stay inside the plot height: a label below the bottom is pushed up, the stack keeps its gap', () => {
    const out = endLabels([{ i: 0, name: 'Search', y: 200 }, { i: 1, name: 'Direct', y: 198 }], { top: 20, bottom: 190, gap: 14, maxWidth: 200, width });
    expect(Math.max(...out.map((o) => o.y))).toBeLessThanOrEqual(190);
    expect(Math.abs(out[0].y - out[1].y)).toBeGreaterThanOrEqual(14);
    expect(Math.min(...out.map((o) => o.y))).toBeGreaterThanOrEqual(20);
  });
  it('a long name is cut with an ellipsis to fit the margin; the full name is kept', () => {
    const out = endLabels([{ i: 0, name: 'WhatsApp and other messaging apps', y: 50 }], { top: 0, bottom: 100, gap: 14, maxWidth: 70, width });
    expect(out[0].text.endsWith('…')).toBe(true);
    expect(width(out[0].text)).toBeLessThanOrEqual(70);
    expect(out[0].full).toBe('WhatsApp and other messaging apps');
  });
  it('none when they cannot fit (the legend names the lines)', () => {
    expect(endLabels([{ i: 0, name: 'A', y: 1 }, { i: 1, name: 'B', y: 2 }, { i: 2, name: 'C', y: 3 }], { top: 0, bottom: 20, gap: 14, maxWidth: 100, width })).toEqual([]);
    expect(endLabels([{ i: 0, name: 'Search engines', y: 1 }], { top: 0, bottom: 100, gap: 14, maxWidth: 20, width })).toEqual([]);
  });
  it('guessWidth errs wide for capitals', () => expect(guessWidth('WWW')).toBeGreaterThan(guessWidth('iii')));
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
