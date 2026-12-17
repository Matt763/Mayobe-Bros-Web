// Colour maths for the theme test (WCAG 2.x relative luminance and contrast ratio). Only hex and rgb()/rgba().

export type RGBA = [number, number, number, number];

/** `#rgb`, `#rrggbb`, `rgb(r,g,b)` or `rgba(r,g,b,a)` as [r, g, b, a] (channels 0-255, alpha 0-1). */
export function parse(c: string): RGBA {
  const s = c.trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(s);
  if (m) {
    const [r, g, b] = m[1].split('').map((h) => parseInt(h + h, 16));
    return [r, g, b, 1];
  }
  m = /^#([0-9a-f]{6})$/.exec(s);
  if (m) {
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(s);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  throw new Error(`not a colour: ${c}`);
}

const hex = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0');

/** `top` laid over `under` (alpha compositing); the result is opaque `#rrggbb` when `under` is opaque. */
export function over(top: string, under: string): string {
  const [r1, g1, b1, a1] = parse(top);
  const [r2, g2, b2, a2] = parse(under);
  const a = a1 + a2 * (1 - a1);
  if (a === 0) return 'rgba(0,0,0,0)';
  const mix = (x: number, y: number) => (x * a1 + y * a2 * (1 - a1)) / a;
  const rgb = `#${hex(mix(r1, r2))}${hex(mix(g1, g2))}${hex(mix(b1, b2))}`;
  return a >= 0.9995 ? rgb : `rgba(${Math.round(mix(r1, r2))},${Math.round(mix(g1, g2))},${Math.round(mix(b1, b2))},${+a.toFixed(4)})`;
}

function luminance(c: string): number {
  const [r, g, b] = parse(c).map((v, i) => (i < 3 ? v / 255 : v));
  const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio, 1 to 21. A translucent `fg` is first laid over `bg` (an opaque `bg` is expected). */
export function ratio(fg: string, bg: string): number {
  const f = luminance(parse(fg)[3] < 1 ? over(fg, bg) : fg);
  const b = luminance(bg);
  const [hi, lo] = f > b ? [f, b] : [b, f];
  return (hi + 0.05) / (lo + 0.05);
}

/** The colour stops of a CSS gradient, in order (a plain colour is its own single stop). Stop positions are ignored. */
export function stops(c: string): string[] {
  if (!/gradient\(/i.test(c)) return [c];
  return c.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi) ?? [];
}
