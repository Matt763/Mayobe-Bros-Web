// Series colours of the chart kit and the checks that keep them readable (the `dataviz` skill's colour checks,
// re-implemented here on theme/contrast.ts, not copied): each colour at least 3:1 against the chart's card; adjacent
// series apart under simulated protanopia, deuteranopia and tritanopia (Machado, Oliveira and Fernandes 2009,
// severity 1, OKLab distance x100 >= 8); adjacent series apart for full colour vision (>= 15); at least 10 from every status colour; inside the dataviz
// lightness band of the mode with chroma >= 0.10 (the six dataviz checks; the fixed order is seriesColors itself).
// The values live in theme/tokens.ts (series1..series4 per role x mode); test/chartPalette.test.ts runs these checks
// on all six variants.
import { parse, ratio } from '../theme/contrast';
import { ROLE_THEMES, type Role, type Mode, type Theme } from '../theme/tokens';

/** A fifth series is never a new colour: it folds into "Other" (drawn in the muted text colour, see LineChart). */
export const MAX_SERIES = 4;
export const CVD_MIN = 8;
export const NORMAL_MIN = 15;
export const CONTRAST_MIN = 3;

/** The series colours of a role and mode, in their fixed order (colour follows the series, never its rank). */
export function seriesColors(role: Role, mode: Mode): string[] {
  const t = ROLE_THEMES[role][mode];
  return [t.series1, t.series2, t.series3, t.series4];
}

type Vec = [number, number, number];
const MACHADO: Record<'protan' | 'deutan' | 'tritan', [Vec, Vec, Vec]> = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
export type Vision = keyof typeof MACHADO;
export const VISIONS: Vision[] = ['protan', 'deutan', 'tritan'];

function linear(c: string): Vec {
  const [r, g, b] = parse(c);
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [f(r), f(g), f(b)];
}

function simulate(rgb: Vec, kind: Vision): Vec {
  const m = MACHADO[kind];
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return m.map((row) => clamp(row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2])) as Vec;
}

function oklab([r, g, b]: Vec): Vec {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** OKLab distance x100 between two colours, under simulated colour blindness when `kind` is given. */
export function deltaE(a: string, b: string, kind?: Vision): number {
  const la = linear(a);
  const lb = linear(b);
  const p = oklab(kind ? simulate(la, kind) : la);
  const q = oklab(kind ? simulate(lb, kind) : lb);
  return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

const STATUS_KEYS: (keyof Theme)[] = ['ok', 'warn', 'danger', 'info', 'dangerFill'];
/** A series colour stays this far (OKLab x100, full colour vision) from every status colour, so a series line never
 * reads as success, warning, danger or info (an orange spike beside a red Delete button reads as an alarm). */
export const STATUS_MIN = 10;
/** The dataviz lightness band (OKLCH L) per mode and its chroma floor (below it a hue reads as grey). */
export const BAND: Record<Mode, [number, number]> = { light: [0.43, 0.78], dark: [0.48, 0.7] };
export const CHROMA_MIN = 0.1;

/** OKLCH lightness and chroma of a colour. */
export function lch(c: string): { l: number; c: number } {
  const [l, a, b] = oklab(linear(c));
  return { l, c: Math.hypot(a, b) };
}

/** The checks for one palette on one opaque surface. `theme` adds the status-colour floor (ok, warn, danger, info and the
 * danger button fill); `mode` adds the dataviz lightness band and chroma floor. Every failure names the colours. */
export function checkPalette(colors: string[], surface: string, theme?: Theme, mode?: Mode): { pass: boolean; failures: string[] } {
  const failures: string[] = [];
  if (colors.length > MAX_SERIES) failures.push(`${colors.length} colours: at most ${MAX_SERIES}, the rest fold into Other`);
  for (const c of colors) {
    const r = ratio(c, surface);
    if (r < CONTRAST_MIN) failures.push(`${c} is ${r.toFixed(2)}:1 on ${surface}, needs ${CONTRAST_MIN}:1`);
  }
  for (let i = 0; i + 1 < colors.length; i++) {
    const [a, b] = [colors[i], colors[i + 1]];
    const n = deltaE(a, b);
    if (n < NORMAL_MIN) failures.push(`${a} and ${b} are ${n.toFixed(1)} apart (normal vision), needs ${NORMAL_MIN}`);
    for (const kind of VISIONS) {
      const d = deltaE(a, b, kind);
      if (d < CVD_MIN) failures.push(`${a} and ${b} are ${d.toFixed(1)} apart (${kind}), needs ${CVD_MIN}`);
    }
  }
  if (theme) {
    for (const c of colors) {
      for (const k of STATUS_KEYS) {
        const d = deltaE(c, theme[k] as string);
        if (d < STATUS_MIN) failures.push(`${c} is ${d.toFixed(1)} from the status colour ${k} (${theme[k]}), needs ${STATUS_MIN}`);
      }
    }
  }
  if (mode) {
    const [lo, hi] = BAND[mode];
    for (const c of colors) {
      const v = lch(c);
      if (v.l < lo || v.l > hi) failures.push(`${c} has lightness ${v.l.toFixed(3)}, outside the ${mode} band ${lo}-${hi}`);
      if (v.c < CHROMA_MIN) failures.push(`${c} has chroma ${v.c.toFixed(3)}, under ${CHROMA_MIN} (reads grey)`);
    }
  }
  return { pass: failures.length === 0, failures };
}

/** The numbers behind checkPalette for the report: worst contrast, worst normal and worst simulated distance. */
export function paletteNumbers(colors: string[], surface: string): { contrast: number; normal: number; cvd: Record<Vision, number> } {
  const pairs = colors.slice(1).map((c, i) => [colors[i], c] as const);
  const min = (f: (a: string, b: string) => number) => Math.min(...pairs.map(([a, b]) => f(a, b)));
  return {
    contrast: Math.min(...colors.map((c) => ratio(c, surface))),
    normal: min((a, b) => deltaE(a, b)),
    cvd: { protan: min((a, b) => deltaE(a, b, 'protan')), deutan: min((a, b) => deltaE(a, b, 'deutan')), tritan: min((a, b) => deltaE(a, b, 'tritan')) },
  };
}
