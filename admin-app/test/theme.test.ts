import { describe, it, expect } from 'vitest';
import { parse, over, ratio } from '../src/renderer/theme/contrast';
import { ROLE_THEMES, BRAND, USAGE, type Theme, type Role, type Mode } from '../src/renderer/theme/tokens';
import { effectiveMode } from '../src/renderer/theme/apply';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

describe('contrast maths', () => {
  it('black on white is 21:1', () => {
    expect(ratio('#000000', '#ffffff')).toBeCloseTo(21, 2);
    expect(ratio('#ffffff', '#000000')).toBeCloseTo(21, 2);
  });
  it('composites a translucent colour over another', () => {
    const [r, g, b, a] = parse(over('rgba(255,255,255,0.5)', '#000000'));
    for (const c of [r, g, b]) expect(Math.abs(c - 0x80)).toBeLessThanOrEqual(1);
    expect(a).toBe(1);
  });
  it('reads hex, short hex and rgba', () => {
    expect(parse('#fff')).toEqual([255, 255, 255, 1]);
    expect(parse('rgba(10, 20, 30, .5)')).toEqual([10, 20, 30, 0.5]);
    expect(parse('rgb(1,2,3)')).toEqual([1, 2, 3, 1]);
    expect(() => parse('linear-gradient(red, blue)')).toThrow();
  });
});

/** Every backdrop a surface can sit on: the bare page and each mesh pool (at its peak) over it. */
function backdrops(t: Theme): string[] {
  return [t.page, ...t.mesh.map((pool) => over(pool, t.page))];
}

const LAYERS: (keyof Theme)[] = ['page', 'surface', 'surfaceStrong'];

/** Worst ratio of fg on bg. Page, glass and opaque cards sit on the backdrops; a tint (accentSoft, navActiveBg, the
 * status backgrounds) may also sit on a glass or opaque card over them. */
function worst(t: Theme, fg: keyof Theme, bg: keyof Theme): number {
  const bases = backdrops(t);
  const all = LAYERS.includes(bg) ? bases : [...bases, ...bases.map((b) => over(t.surface, b)), ...bases.map((b) => over(t.surfaceStrong, b))];
  let min = Infinity;
  for (const base of all) {
    const back = over(t[bg] as string, base);
    min = Math.min(min, ratio(over(t[fg] as string, back), back));
  }
  return min;
}

const variants: [string, Theme][] = [];
for (const role of ['owner', 'admin', 'publisher'] as Role[]) {
  for (const mode of ['light', 'dark'] as Mode[]) variants.push([`${role} ${mode}`, ROLE_THEMES[role][mode]]);
}
variants.push(['brand light', BRAND.light], ['brand dark', BRAND.dark]);

describe('every text, icon and border token passes on every surface it is used on', () => {
  it('USAGE covers text, muted text, nav, accent, focus, borders and the four statuses', () => {
    const fgs = new Set(USAGE.map((u) => u.fg));
    for (const k of ['text', 'textMuted', 'navText', 'navHover', 'navActive', 'accent', 'accentText', 'border', 'focus', 'ok', 'warn', 'danger', 'info'] as (keyof Theme)[]) {
      expect(fgs.has(k), k).toBe(true);
    }
  });
  for (const [name, t] of variants) {
    it(name, () => {
      const fails: string[] = [];
      for (const u of USAGE) {
        const r = worst(t, u.fg, u.bg);
        if (r < u.min) fails.push(`${name}: ${u.fg} on ${u.bg} is ${r.toFixed(2)}:1, needs ${u.min}:1`);
      }
      expect(fails).toEqual([]);
    });
  }
});

describe('role colours from the old panel', () => {
  it('the owner keeps the old gold and the admins the old blue (or the change is noted beside it)', () => {
    expect(ROLE_THEMES.owner.dark.accent).toBe('#d4af37');
    const src = readFileSync(fileURLToPath(new URL('../src/renderer/theme/tokens.ts', import.meta.url)), 'utf8');
    const adminLight = ROLE_THEMES.admin.light.accent;
    if (adminLight !== '#3b82f6') {
      const line = src.split('\n').find((l) => l.includes(`accent: '${adminLight}'`));
      expect(line, 'admin light accent line').toBeTruthy();
      expect(line).toMatch(/\/\/.*#3b82f6/i);
    }
  });
  it('status colours are the same in every role and never the role accent', () => {
    for (const mode of ['light', 'dark'] as Mode[]) {
      const o = ROLE_THEMES.owner[mode];
      for (const role of ['admin', 'publisher'] as Role[]) {
        const t = ROLE_THEMES[role][mode];
        for (const k of ['ok', 'warn', 'danger', 'info', 'okBg', 'warnBg', 'dangerBg', 'infoBg'] as (keyof Theme)[]) expect(t[k], `${role} ${mode} ${k}`).toBe(o[k]);
      }
      for (const role of ['owner', 'admin', 'publisher'] as Role[]) {
        const t = ROLE_THEMES[role][mode];
        for (const k of ['ok', 'warn', 'danger', 'info'] as (keyof Theme)[]) expect(t[k]).not.toBe(t.accent);
      }
    }
  });
});

describe('effectiveMode', () => {
  it('System follows the computer, Light and Dark do not', () => {
    expect(effectiveMode('system', true)).toBe('dark');
    expect(effectiveMode('system', false)).toBe('light');
    expect(effectiveMode('light', true)).toBe('light');
    expect(effectiveMode('dark', false)).toBe('dark');
  });
});
