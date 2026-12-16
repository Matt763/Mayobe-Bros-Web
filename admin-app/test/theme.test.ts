import { describe, it, expect } from 'vitest';
import { parse, over, ratio, stops } from '../src/renderer/theme/contrast';
import { ROLE_THEMES, BRAND, USAGE, TONES, type Theme, type Role, type Mode, type Tone } from '../src/renderer/theme/tokens';
import { effectiveMode, startPref, themeRoleFor } from '../src/renderer/theme/apply';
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
  it('lists the stops of a gradient (a plain colour is its own one stop)', () => {
    expect(stops('linear-gradient(90deg, #d4af37, #f5e070 50%, rgba(1,2,3,0.5))')).toEqual(['#d4af37', '#f5e070', 'rgba(1,2,3,0.5)']);
    expect(stops('#fff')).toEqual(['#fff']);
  });
});

/** Every backdrop a surface can sit on: the bare page (the surfaces are flat, there is no wash behind them). */
function backdrops(t: Theme): string[] {
  return [t.page];
}

const LAYERS: (keyof Theme)[] = ['page', 'surface', 'surfaceStrong'];

/** Worst ratio of fg on bg. The page and the cards sit on the backdrop; a tint (accentSoft, navActiveBg, the
 * status backgrounds) may also sit on a card over it. */
function worst(t: Theme, fg: keyof Theme, bg: keyof Theme): number {
  const bases = backdrops(t);
  const all = LAYERS.includes(bg) ? bases : [...bases, ...bases.map((b) => over(t.surface, b)), ...bases.map((b) => over(t.surfaceStrong, b))];
  let min = Infinity;
  for (const base of all) {
    for (const stop of stops(t[bg] as string)) {
      const back = over(stop, base);
      min = Math.min(min, ratio(over(t[fg] as string, back), back));
    }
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
    for (const k of ['text', 'textMuted', 'navText', 'navHover', 'navActive', 'accent', 'accentText', 'accentFill', 'border', 'focus', 'ok', 'warn', 'danger', 'info', 'dangerFill', 'dangerFillText'] as (keyof Theme)[]) {
      expect(fgs.has(k), k).toBe(true);
    }
  });
  it('USAGE has the pairs the screens draw: buttons at rest and on hover, badge, links, text in status boxes', () => {
    const has = (fg: keyof Theme, bg: keyof Theme, min: number) => USAGE.some((u) => u.fg === fg && u.bg === bg && u.min >= min);
    for (const bg of ['accentFill', 'accentHover', 'badge', 'avatar'] as (keyof Theme)[]) expect(has('accentText', bg, 4.5), `accentText on ${bg}`).toBe(true);
    for (const bg of ['page', 'surface'] as (keyof Theme)[]) expect(has('accentFill', bg, 3), `accentFill on ${bg}`).toBe(true);
    for (const bg of ['page', 'accentSoft'] as (keyof Theme)[]) expect(has('navActive', bg, 4.5), `link on ${bg}`).toBe(true);
    for (const bg of ['okBg', 'warnBg', 'dangerBg', 'infoBg'] as (keyof Theme)[]) expect(has('text', bg, 4.5), `text on ${bg}`).toBe(true);
    expect(has('dangerFillText', 'dangerFill', 4.5)).toBe(true);
  });
  it('the owner badge is one flat gold (no gradient), measured against its text', () => {
    expect(ROLE_THEMES.owner.dark.badge).toBe('#d4af37');
    expect(ROLE_THEMES.owner.light.badge).toBe('#c9a000');
    for (const [, t] of variants) expect(t.badge).not.toMatch(/gradient/i);
  });
  it('the surfaces are one neutral ramp in every role: only the accents differ, and no theme has a wash behind the page', () => {
    for (const mode of ['light', 'dark'] as Mode[]) {
      for (const k of ['page', 'surface', 'surfaceStrong', 'border', 'text', 'textMuted'] as (keyof Theme)[]) {
        expect(ROLE_THEMES.admin[mode][k], `admin ${mode} ${k}`).toBe(ROLE_THEMES.owner[mode][k]);
        expect(ROLE_THEMES.publisher[mode][k], `publisher ${mode} ${k}`).toBe(ROLE_THEMES.owner[mode][k]);
      }
    }
    for (const [, t] of variants) expect('mesh' in t).toBe(false);
  });
  it('buttons keep the bright old accents where they pass: owner gold, nearest blue with white text, graphite', () => {
    expect(ROLE_THEMES.owner.dark.accentFill).toBe('#d4af37');
    expect(ratio('#ffffff', ROLE_THEMES.admin.dark.accentFill)).toBeGreaterThanOrEqual(4.5);
    expect(ROLE_THEMES.admin.light.accentText).toBe('#ffffff');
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

describe('stat card tones (icons and top lines of the dashboard cards)', () => {
  it('has the old panel six tones in both modes', () => {
    for (const mode of ['light', 'dark'] as Mode[]) expect(Object.keys(TONES[mode]).sort()).toEqual(['amber', 'blue', 'emerald', 'green', 'pink', 'sky']);
  });
  for (const [name, t] of variants) {
    it(`${name}: every tone is at least 3:1 on the cards (icons)`, () => {
      const tones = TONES[name.endsWith('dark') ? 'dark' : 'light'];
      const fails: string[] = [];
      for (const [tone, c] of Object.entries(tones) as [Tone, string][]) {
        for (const base of backdrops(t)) {
          for (const card of [t.surface, t.surfaceStrong]) {
            const back = over(card, base);
            const r = ratio(c, back);
            if (r < 3) fails.push(`${tone} ${r.toFixed(2)}`);
          }
        }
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

describe('themeRoleFor', () => {
  const owner = { role: 'owner' };
  it('is the brand theme before sign-in, while locked and until setup is done', () => {
    expect(themeRoleFor(null, false, false)).toBeNull();
    expect(themeRoleFor(owner, true, true)).toBeNull();
    expect(themeRoleFor(owner, false, false)).toBeNull();
  });
  it('is the role once signed in, set up and unlocked; an unknown role gets the brand theme', () => {
    expect(themeRoleFor(owner, false, true)).toBe('owner');
    expect(themeRoleFor({ role: 'admin' }, false, true)).toBe('admin');
    expect(themeRoleFor({ role: 'publisher' }, false, true)).toBe('publisher');
    expect(themeRoleFor({ role: 'guest' }, false, true)).toBeNull();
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

describe('where Light / Dark / System starts (theme/apply.ts startPref)', () => {
  it("main's current choice (window.mayobe.theme, asked on every load) wins over this computer's copy", () => {
    expect(startPref('light', 'dark')).toEqual({ pref: 'light', mainHas: 'light' });
    expect(startPref('system', 'light')).toEqual({ pref: 'system', mainHas: 'system' });
    expect(startPref('dark', null)).toEqual({ pref: 'dark', mainHas: 'dark' });
  });
  it("without one, this computer's copy, and main is told (it has none)", () => {
    expect(startPref(null, 'dark')).toEqual({ pref: 'dark', mainHas: null });
    expect(startPref('purple', 'light')).toEqual({ pref: 'light', mainHas: null });
    expect(startPref(undefined, 'nonsense')).toEqual({ pref: 'system', mainHas: null });
    expect(startPref(null, null)).toEqual({ pref: 'system', mainHas: null });
  });
  it('never reads the address: a reload keeps the same address, so it could only bring back an older choice', () => {
    const src = readFileSync(fileURLToPath(new URL('../src/renderer/theme/apply.ts', import.meta.url)), 'utf8');
    expect(src).not.toMatch(/location\??\.search/);
  });
});
