import { describe, it, expect } from 'vitest';
import { vitalStatus } from '../src/renderer/lib/stats';
import { postBars } from '../src/renderer/lib/statsPanels';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  formatNumber, formatTick, countText, countCell, wholePercent, formatPercent, plural, hourLabel, clock24, formatTsh, formatRate, formatVital, FEW,
} from '../src/renderer/lib/format';

describe('format: grouping', () => {
  it('groups thousands with a comma, no decimals from 100 up', () => {
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber(999)).toBe('999');
    expect(formatNumber(1000)).toBe('1,000');
    expect(formatNumber(1234567.4)).toBe('1,234,567');
    expect(formatNumber(-1500)).toBe('-1,500');
  });
  it('keeps up to two digits under 100 (axis ticks) and survives a bad number', () => {
    expect(formatNumber(0.2)).toBe('0.2');
    expect(formatNumber(99.456)).toBe('99.46');
    expect(formatNumber(Number.NaN)).toBe('0');
    expect(formatNumber(Infinity)).toBe('0');
  });
  it('shortens axis ticks from 10,000', () => {
    expect(formatTick(9999)).toBe('9,999');
    expect(formatTick(10000)).toBe('10K');
    expect(formatTick(1500000)).toBe('1.5M');
  });
});

describe('format: fewer than 5', () => {
  it('says the words for 1 to 4 and numbers for 0 and 5 up', () => {
    expect([0, 1, 4, 5, 6].map(countText)).toEqual(['0', FEW, FEW, '5', '6']);
    expect(FEW).toBe('fewer than 5');
    expect(countText(12345)).toBe('12,345');
    expect(countText(-1)).toBe('-1');
  });
  it('keeps numbers numeric in a table cell (so a column sorts)', () => {
    expect([0, 1, 4, 5, 9].map(countCell)).toEqual([0, FEW, FEW, 5, 9]);
  });
});

describe('format: percent', () => {
  it('rounds to a whole percent and never divides by zero', () => {
    expect(wholePercent(1, 3)).toBe(33);
    expect(wholePercent(2, 3)).toBe(67);
    expect(wholePercent(1, 200)).toBe(1); // 0.5 rounds up
    expect(wholePercent(1, 201)).toBe(0);
    expect(wholePercent(5, 0)).toBe(0);
    expect(wholePercent(Number.NaN, 10)).toBe(0);
    expect(formatPercent(50, 200)).toBe('25%');
    expect(formatPercent(3, 2)).toBe('150%');
  });
});

describe('format: plural', () => {
  it('uses the singular for exactly 1 and groups the number', () => {
    expect(plural(1, 'view', 'views')).toBe('1 view');
    expect(plural(0, 'view', 'views')).toBe('0 views');
    expect(plural(2, 'view', 'views')).toBe('2 views');
    expect(plural(12345, 'view', 'views')).toBe('12,345 views');
  });
});

describe('format: 24-hour time', () => {
  it('pads a whole hour', () => {
    expect(hourLabel(0)).toBe('00:00');
    expect(hourLabel(9)).toBe('09:00');
    expect(hourLabel(24)).toBe('24:00'); // the end of the last hour of a span
  });
  it('turns an ISO time into HH:MM with an offset, never AM/PM', () => {
    expect(clock24('2026-12-12T11:05:00.000Z', 3)).toBe('14:05');
    expect(clock24('2026-12-12T23:30:00.000Z', 3)).toBe('02:30'); // crosses midnight
    expect(clock24('2026-12-12T00:00:00.000Z')).toBe('00:00');
    expect(clock24('2026-12-12T13:07:00Z')).toBe('13:07');
    expect(clock24('2026-12-12')).toBe('');
    expect(clock24('not a time')).toBe('');
    expect(clock24(5)).toBe('');
    expect(clock24('2026-12-12T11:05:00.000Z', 3)).not.toMatch(/AM|PM/i);
  });
});

describe('format: TSh', () => {
  it('prints whole shillings with grouping and the TSh prefix', () => {
    expect(formatTsh(0)).toBe('TSh 0');
    expect(formatTsh(12500)).toBe('TSh 12,500');
    expect(formatTsh(1234567.89)).toBe('TSh 1,234,568');
    expect(formatTsh(0.4)).toBe('TSh 0');
    expect(formatTsh(0.5)).toBe('TSh 1');
    expect(formatTsh(Number.NaN)).toBe('');
  });
});

describe('formatVital: the text never contradicts the word (one rule: within 1% of a threshold it shows full precision)', () => {
  it('shows milliseconds, one decimal and four decimals at the edge', () => {
    expect(formatVital('lcp', 2504)).toBe('2,504 ms');
    expect(formatVital('lcp', 2500)).toBe('2,500 ms');
    expect(formatVital('lcp', 2496)).toBe('2,496 ms');
    expect(formatVital('lcp', 4040)).toBe('4,040 ms');
    expect(formatVital('inp', 200.4)).toBe('200.4 ms');
    expect(formatVital('inp', 499.6)).toBe('499.6 ms');
    expect(formatVital('cls', 0.1004)).toBe('0.1004');
    expect(formatVital('cls', 0.0995)).toBe('0.0995');
    expect(formatVital('cls', 0.2501)).toBe('0.2501');
  });
  it('keeps the short form away from a threshold', () => {
    expect(formatVital('lcp', 2400)).toBe('2.40 s');
    expect(formatVital('lcp', 2600)).toBe('2.60 s');
    expect(formatVital('inp', 180.4)).toBe('180 ms');
    expect(formatVital('inp', 204)).toBe('204 ms');
    expect(formatVital('cls', 0.0823)).toBe('0.082');
  });
  it('the displayed number gives the same word as the raw number, all along each edge', () => {
    const num = (t: string) => Number(t.replace(/[ ,a-z]/g, ''));
    const check = (m: 'lcp' | 'inp' | 'cls', from: number, to: number, step: number) => {
      for (let v = from; v <= to; v += step) {
        const raw = Math.round(v * 1e6) / 1e6;
        const t = formatVital(m, raw);
        const shown = m === 'lcp' && t.endsWith(' s') ? num(t) * 1000 : num(t);
        expect(vitalStatus(m, shown), `${m} ${raw} shows "${t}"`).toBe(vitalStatus(m, raw));
      }
    };
    check('lcp', 2400, 2600, 1);
    check('lcp', 3900, 4100, 1);
    check('inp', 190, 210, 0.1);
    check('inp', 490, 510, 0.1);
    check('cls', 0.09, 0.11, 0.0001);
    check('cls', 0.24, 0.26, 0.0001);
  });
});

describe('formatVital: a page speed value in its own unit', () => {
  it('LCP in seconds with two decimals, INP in whole ms, CLS with three decimals', () => {
    expect(formatVital('lcp', 2287)).toBe('2.29 s');
    expect(formatVital('inp', 180.4)).toBe('180 ms');
    expect(formatVital('cls', 0.0823)).toBe('0.082');
    expect(formatVital('cls', 0)).toBe('0.000');
    expect(formatVital('lcp', Number.NaN)).toBe('');
  });
});

describe('formatRate', () => {
  it('one decimal percent', () => {
    expect(formatRate(0.004)).toBe('0.4%');
    expect(formatRate(0.2)).toBe('20.0%');
    expect(formatRate(0)).toBe('0.0%');
    expect(formatRate(Number.NaN)).toBe('');
  });
});

describe('format: no second copy', () => {
  it('no stats file keeps its own plural, hh, grouping or percent code', () => {
    const lib = join(__dirname, '../src/renderer/lib');
    const files = readdirSync(lib).filter((f) => /^(stats.*|dashboardStats)\.ts$/.test(f));
    expect(files.length).toBeGreaterThan(4);
    for (const f of files) {
      const src = readFileSync(join(lib, f), 'utf8');
      expect(src, `${f} defines its own plural`).not.toMatch(/const plural\s*=/);
      expect(src, `${f} formats by hand`).not.toMatch(/toLocaleString|Intl\.NumberFormat|toFixed\(/);
      expect(src, `${f} pads a clock by hand`).not.toMatch(/padStart\(2/);
      expect(src, `${f} rounds its own percent`).not.toMatch(/Math\.round\([^)]*\/[^)]*\)\s*\*\s*100/);
    }
  });
});

describe('most read posts order', () => {
  it('is ordered by the counted views shown, the server order breaks ties', () => {
    const rows = [
      { slug: 'a', title: 'A', views: 922, viewsEst: 40 },
      { slug: 'b', title: 'B', views: 930, viewsEst: 0 },
      { slug: 'c', title: 'C', views: 922, viewsEst: 0 },
    ];
    expect(postBars({ rows }).bars.map((b) => b.label)).toEqual(['B', 'A', 'C']);
    expect(postBars({ rows }).table.rows.map((r) => r.name)).toEqual(['B', 'A', 'C']);
  });
});
