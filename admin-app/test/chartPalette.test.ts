// Series colours of the chart kit (the dataviz checks, re-implemented on theme/contrast.ts): each colour 3:1 on the
// chart's card, adjacent pairs apart under simulated protanopia, deuteranopia and tritanopia (OKLab x100 >= 8), apart
// for full colour vision (>= 15), never a status colour. All six role x mode variants.
import { describe, it, expect } from 'vitest';
import { checkPalette, seriesColors, deltaE, lch, MAX_SERIES, STATUS_MIN } from '../src/renderer/charts/palette';
import { ROLE_THEMES, type Role, type Mode, type Theme } from '../src/renderer/theme/tokens';
import { over, parse, ratio } from '../src/renderer/theme/contrast';

const lum = (c: string) => {
  const [r, g, b] = parse(c).map((v, i) => (i < 3 ? v / 255 : v));
  const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
const backdrops = (t: Theme) => [t.page, ...t.mesh.map((p) => over(p, t.page))];
/** The glass card laid over the brightest mesh pool (the brief's surface). */
const brightestSurface = (t: Theme) => over(t.surface, [...backdrops(t)].sort((a, b) => lum(b) - lum(a))[0]);

const variants: [Role, Mode][] = [];
for (const role of ['owner', 'admin', 'publisher'] as Role[]) for (const mode of ['light', 'dark'] as Mode[]) variants.push([role, mode]);

describe('seriesColors', () => {
  it('gives at most 4 colours in a fixed order, from the theme tokens', () => {
    expect(MAX_SERIES).toBe(4);
    for (const [role, mode] of variants) {
      const t = ROLE_THEMES[role][mode];
      expect(seriesColors(role, mode)).toEqual([t.series1, t.series2, t.series3, t.series4]);
    }
  });
});

describe('checkPalette passes for all six variants', () => {
  it('there are six role x mode variants', () => expect(variants.map((v) => v.join(' '))).toEqual(['owner light', 'owner dark', 'admin light', 'admin dark', 'publisher light', 'publisher dark']));
  for (const [role, mode] of variants) {
    it(`${role} ${mode}`, () => {
      const t = ROLE_THEMES[role][mode];
      const res = checkPalette(seriesColors(role, mode), brightestSurface(t), t, mode);
      expect(res.failures).toEqual([]);
      expect(res.pass).toBe(true);
    });
    it(`${role} ${mode}: every series colour and the axis are 3:1 on every card over every backdrop`, () => {
      const t = ROLE_THEMES[role][mode];
      const fails: string[] = [];
      for (const base of backdrops(t)) {
        for (const card of [t.surface, t.surfaceStrong]) {
          const back = over(card, base);
          for (const c of [...seriesColors(role, mode), t.axis]) if (ratio(c, back) < 3) fails.push(`${c} ${ratio(c, back).toFixed(2)}`);
        }
      }
      expect(fails).toEqual([]);
    });
  }
});

describe('checkPalette fails what it should', () => {
  const white = '#ffffff';
  it('two near-identical greens', () => {
    const res = checkPalette(['#1d4ed8', '#15803d', '#16833f'], white);
    expect(res.pass).toBe(false);
    expect(res.failures.join(' ')).toMatch(/#15803d.*#16833f/);
  });
  it('a colour under 3:1 on the surface', () => {
    const res = checkPalette(['#1d4ed8', '#fde68a'], white);
    expect(res.pass).toBe(false);
    expect(res.failures.join(' ')).toMatch(/#fde68a/);
  });
  it('a status colour used as a series colour', () => {
    const t = ROLE_THEMES.admin.light;
    const res = checkPalette([t.ok, '#a21caf'], white, t);
    expect(res.pass).toBe(false);
    expect(res.failures.join(' ')).toMatch(/status/);
  });
  it(`a colour closer than ${STATUS_MIN} to a status colour (the old orange beside the danger button red)`, () => {
    const t = ROLE_THEMES.admin.light;
    expect(deltaE('#c2410c', t.dangerFill)).toBeLessThan(STATUS_MIN);
    const res = checkPalette(['#c2410c'], white, t);
    expect(res.pass).toBe(false);
    expect(res.failures.join(' ')).toMatch(/dangerFill/);
  });
  it('every series colour is at least 10 from ok, warn, danger, info and the danger fill in every variant', () => {
    for (const [role, mode] of variants) {
      const t = ROLE_THEMES[role][mode];
      for (const c of seriesColors(role, mode)) for (const k of ['ok', 'warn', 'danger', 'info', 'dangerFill'] as const) expect(deltaE(c, t[k]), `${role} ${mode} ${c} ${k}`).toBeGreaterThanOrEqual(10);
    }
  });
  it('a colour outside the lightness band, and a greyish one, when the mode is given', () => {
    expect(checkPalette(['#e879f9'], '#000000', undefined, 'dark').failures.join(' ')).toMatch(/band/);
    expect(checkPalette(['#0f766e'], white, undefined, 'light').failures.join(' ')).toMatch(/chroma/);
    expect(lch('#0f766e').c).toBeLessThan(0.1);
  });
  it('an orange and green pair that red-green colour blindness merges', () => {
    const res = checkPalette(['#b45309', '#4d7c0f'], white);
    expect(res.pass).toBe(false);
  });
  it('more than 4 colours', () => {
    const res = checkPalette(['#1d4ed8', '#c2410c', '#0f766e', '#a21caf', '#000000'], white);
    expect(res.pass).toBe(false);
  });
  it('deltaE is 0 for one colour and about 100 for black and white', () => {
    expect(deltaE('#123456', '#123456')).toBe(0);
    expect(deltaE('#000000', '#ffffff')).toBeGreaterThan(99);
  });
});
