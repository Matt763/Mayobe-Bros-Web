// Role themes: gold for the owner (CEO), blue for admins, graphite for publishers, light and dark, plus the Mayobe brand
// theme used before anyone is signed in. Surfaces are one flat neutral ramp shared by every role (2026-12-16 redesign:
// no mesh, no glass, no tint of the page); the role shows only in the accent (primary button, selection, links, focus).
// Accent values are the old panel's unless a comment beside one says what it was and why it changed (always: contrast).
// test/theme.test.ts checks every pair in USAGE on the page, the card and the raised surface.

export type Role = 'owner' | 'admin' | 'publisher';
export type Mode = 'light' | 'dark';
export type Pref = 'light' | 'dark' | 'system';

export interface Theme {
  /** The page behind everything: a flat neutral. */
  page: string;
  /** A card on the page (opaque, flat). */
  surface: string;
  /** Raised things: inputs, menus, dialogs, secondary buttons (opaque). */
  surfaceStrong: string;
  /** Borders of inputs and controls (3:1). Decorative lines are a lighter mix of it. */
  border: string;
  text: string;
  textMuted: string;
  /** Role colour for text-sized marks and icons (3:1 on every surface). */
  accent: string;
  /** Text and icons on `accent`, `accentFill`, `accentHover`, `badge` and `avatar`. */
  accentText: string;
  /** Fill of the primary button (and solid badges): the old panel's bright accent where it passes. */
  accentFill: string;
  /** The primary button under the pointer. */
  accentHover: string;
  /** Tint of the accent (icon tiles, selected rows). */
  accentSoft: string;
  navText: string;
  navHover: string;
  navActive: string;
  navActiveBg: string;
  /** Role badge background: a flat colour that carries `accentText`. */
  badge: string;
  /** Avatar background (the initial sits on it in `accentText`). */
  avatar: string;
  focus: string;
  ok: string;
  warn: string;
  danger: string;
  info: string;
  okBg: string;
  warnBg: string;
  dangerBg: string;
  infoBg: string;
  /** Fill of a danger button (Delete, Unpublish) and its text. */
  dangerFill: string;
  dangerFillText: string;
  /** Chart series colours in their fixed order (charts/palette.ts; test/chartPalette.test.ts checks them). */
  series1: string;
  series2: string;
  series3: string;
  series4: string;
  /** Chart grid lines (recessive, decoration only) and axis lines and ticks (3:1). */
  grid: string;
  axis: string;
}

/** Status colours: the same in every role, never the role accent. */
type Status = 'ok' | 'warn' | 'danger' | 'info' | 'okBg' | 'warnBg' | 'dangerBg' | 'infoBg' | 'dangerFill' | 'dangerFillText';
const STATUS: Record<Mode, Pick<Theme, Status>> = {
  light: {
    ok: '#166534',
    warn: '#8a4a06',
    danger: '#a01818',
    info: '#1e40af',
    okBg: 'rgba(22,163,74,0.12)',
    warnBg: 'rgba(245,158,11,0.16)',
    dangerBg: 'rgba(220,38,38,0.10)',
    infoBg: 'rgba(37,99,235,0.10)',
    dangerFill: '#b91c1c',
    dangerFillText: '#ffffff',
  },
  dark: {
    ok: '#4ade80',
    warn: '#fbbf24',
    danger: '#fca5a5',
    info: '#93c5fd',
    okBg: 'rgba(74,222,128,0.12)',
    warnBg: 'rgba(251,191,36,0.12)',
    dangerBg: 'rgba(248,113,113,0.12)',
    infoBg: 'rgba(96,165,250,0.12)',
    dangerFill: '#f87171', // a dark red fill under white text falls under 3:1 against the dark card: light red, near-black text
    dangerFillText: '#1f0303',
  },
};

/** Chart colours: blue, orange, teal, magenta in a fixed order, the same in every role (a series keeps its colour when
 * the role changes). Each is at least 10 (OKLab x100) from every status colour. Light: deep steps for 3:1 on the white
 * card; dark: mid steps inside the dataviz dark lightness band (OKLCH L 0.48-0.70) that still keep 3:1 on the dark card. test/chartPalette.test.ts runs the dataviz checks in all six variants. */
type Chart = 'series1' | 'series2' | 'series3' | 'series4' | 'grid' | 'axis';
const CHART: Record<Mode, Pick<Theme, Chart>> = {
  light: {
    series1: '#4f46e5', // was #1d4ed8: 7.3 from info #1e40af; indigo is 10.7 from it (B3 review)
    series2: '#c2570c', // was #c2410c: 6.1 from dangerFill #b91c1c; a step toward amber, 10.3 from every status colour
    series3: '#0d9488', // was #0f766e: OKLCH chroma 0.086 under the dataviz floor 0.10; teal-600 has 0.11 and 3.46:1
    series4: '#a21caf',
    grid: 'rgba(15,23,42,0.08)',
    axis: '#5b6678',
  },
  dark: {
    series1: '#3b82f6', // was #60a5fa: OKLCH L 0.71 above the dataviz dark band 0.48-0.70 (and equal to admin focus)
    series2: '#d97706', // was #fb923c: L 0.79 above the band; amber-600 is L 0.67, 11.0 from dangerFill #f87171
    series3: '#0d9488', // was #2dd4bf: L 0.79 above the band; L 0.60, 4.1:1 on the brightest dark card
    series4: '#d946ef', // was #e879f9: L 0.75 above the band; fuchsia-500 is L 0.67
    grid: 'rgba(241,245,249,0.08)',
    axis: '#8a94a6',
  },
};

/** The one neutral ramp every role and both modes share: warm paper and warm ink (2026-12-23, the calm editorial look;
 * before it a graphite ramp with no hue). Borders are the input and control edges (3:1 on
 * the page and on both cards); the hairlines of cards are drawn from the text colour in theme.css. */
type Neutral = 'page' | 'surface' | 'surfaceStrong' | 'border' | 'text' | 'textMuted';
const NEUTRAL: Record<Mode, Pick<Theme, Neutral>> = {
  light: { page: '#f6f3ed', surface: '#fdfcf9', surfaceStrong: '#ffffff', border: '#8a857b', text: '#1c1a17', textMuted: '#5d5850' },
  dark: { page: '#11100e', surface: '#181715', surfaceStrong: '#201e1b', border: '#746f66', text: '#ece8e0', textMuted: '#a39d92' },
};

export const ROLE_THEMES: Record<Role, Record<Mode, Theme>> = {
  owner: {
    dark: {
      ...NEUTRAL.dark,
      accent: '#d4af37',
      accentText: '#1a0e00',
      accentSoft: 'rgba(212,175,55,0.13)',
      accentFill: '#d4af37',
      accentHover: '#e3c34a',
      navText: '#b8a46a', // old #6a5518 was 2.8:1 on the drawer
      navHover: '#c9a227',
      navActive: '#d4af37',
      navActiveBg: 'rgba(212,175,55,0.13)',
      badge: '#d4af37', // flat (the old panel had a gold gradient)
      avatar: '#d4af37', // old gradient #d4af37 > #8a6c00
      focus: '#f5e070',
      ...STATUS.dark,
      ...CHART.dark,
    },
    light: {
      ...NEUTRAL.light,
      accent: '#a07c18', // old #d4af37 was 2:1 as an icon on the light page; this gold still carries near-black text at 4.9:1
      accentText: '#1a0e00',
      accentSoft: 'rgba(212,175,55,0.10)', // old .16: the accent icon on it was under 3:1
      accentFill: '#a8841c', // old #d4af37 is 2:1 against the light page: the brightest gold that keeps 3:1 there
      accentHover: '#b8922a',
      navText: '#6f5418', // old #8a6a20 was 4.8:1 on the plain drawer, below 4.5 over the gold tint
      navHover: '#5a3e00',
      navActive: '#6a4e00',
      navActiveBg: 'rgba(212,175,55,0.16)',
      badge: '#c9a000', // flat (the old panel had a gold gradient)
      avatar: '#d4af37',
      focus: '#8a6a00', // gold #d4af37 is 2:1 on the light page; a ring needs 3:1
      ...STATUS.light,
      ...CHART.light,
    },
  },
  admin: {
    dark: {
      ...NEUTRAL.dark,
      accent: '#2d6bee', // old #3b82f6: white text on it was 3.7:1; a shade lighter than #2563eb so icons on a card keep 3:1
      accentText: '#ffffff',
      accentSoft: 'rgba(59,130,246,0.06)', // old .14: the accent icon on it was under 3:1
      accentFill: '#2d6bee', // old #3b82f6: white text on it is 3.7:1; the nearest blue that carries white at 4.5:1
      accentHover: '#1d4ed8',
      navText: '#8ea6c8', // old #384e70 was 2.4:1
      navHover: '#60a5fa',
      navActive: '#7eb8f7',
      navActiveBg: 'rgba(59,130,246,0.14)',
      badge: '#2563eb',
      avatar: '#2563eb',
      focus: '#60a5fa',
      ...STATUS.dark,
      ...CHART.dark,
    },
    light: {
      ...NEUTRAL.light,
      accent: '#2563eb', // old #3b82f6: white text on it was 3.7:1
      accentText: '#ffffff',
      accentSoft: 'rgba(37,99,235,0.09)',
      accentFill: '#2d6bee', // old #3b82f6: white text on it is 3.7:1; the nearest blue that carries white at 4.5:1
      accentHover: '#1d4ed8',
      navText: '#4a6a90',
      navHover: '#1d4ed8',
      navActive: '#1a50a0',
      navActiveBg: 'rgba(37,99,235,0.09)',
      badge: '#2563eb',
      avatar: '#2563eb',
      focus: '#2563eb',
      ...STATUS.light,
      ...CHART.light,
    },
  },
  publisher: {
    dark: {
      ...NEUTRAL.dark,
      accent: '#64748b', // old #94a3b8: white text on it was 2.6:1
      accentText: '#ffffff',
      accentSoft: 'rgba(148,163,184,0.07)', // old .10: the accent icon on it was under 3:1
      accentFill: '#64748b', // graphite (old #94a3b8 carried white at 2.6:1)
      accentHover: '#475569',
      navText: '#9a9aae', // old #505060 was 2.6:1
      navHover: '#a8a8c0',
      navActive: '#c0c0d0',
      navActiveBg: 'rgba(148,163,184,0.09)',
      badge: '#64748b',
      avatar: '#585868', // old gradient #686878 > #383848
      focus: '#a8b4c8',
      ...STATUS.dark,
      ...CHART.dark,
    },
    light: {
      ...NEUTRAL.light,
      accent: '#475569', // old #94a3b8: white text on it was 2.6:1
      accentText: '#ffffff',
      accentSoft: 'rgba(90,90,110,0.09)',
      accentFill: '#475569', // graphite (old #94a3b8 carried white at 2.6:1)
      accentHover: '#334155',
      navText: '#585868',
      navHover: '#181828',
      navActive: '#282838',
      navActiveBg: 'rgba(90,90,110,0.09)',
      badge: '#475569',
      avatar: '#5c5c66', // old gradient #878790 > #585860
      focus: '#475569',
      ...STATUS.light,
      ...CHART.light,
    },
  },
};

/** Before sign-in: Mayobe navy #070d2b, gold #f1d9a2, green #3f9b4d. */
export const BRAND: Record<Mode, Theme> = {
  dark: {
    page: '#070d2b',
    surface: '#0d1538',
    surfaceStrong: '#141d4a',
    border: '#737ca2',
    text: '#f5f3ec',
    textMuted: '#b8bcd0',
    accent: '#f1d9a2',
    accentText: '#070d2b',
    accentSoft: 'rgba(241,217,162,0.12)',
    accentFill: '#f1d9a2',
    accentHover: '#f7e6bf',
    navText: '#b8bcd0',
    navHover: '#f1d9a2',
    navActive: '#f1d9a2',
    navActiveBg: 'rgba(241,217,162,0.12)',
    badge: '#f1d9a2',
    avatar: '#f1d9a2',
    focus: '#f1d9a2',
    ...STATUS.dark,
    ...CHART.dark,
  },
  light: {
    page: '#f6f3ed', // the same warm paper as the role themes
    surface: '#fdfcf9',
    surfaceStrong: '#ffffff',
    border: '#6b7090',
    text: '#070d2b',
    textMuted: '#454a66',
    accent: '#070d2b', // gold #f1d9a2 is 1.3:1 on a light page: the navy carries the buttons, gold is its text
    accentText: '#f1d9a2',
    accentSoft: 'rgba(7,13,43,0.07)',
    accentFill: '#070d2b',
    accentHover: '#1a2350',
    navText: '#3a4060',
    navHover: '#070d2b',
    navActive: '#070d2b',
    navActiveBg: 'rgba(7,13,43,0.07)',
    badge: '#070d2b',
    avatar: '#070d2b',
    focus: '#2d6f38', // the brand green, darkened from #3f9b4d for 3:1
    ...STATUS.light,
    ...CHART.light,
  },
};

/** The six accents of the old dashboard's stat cards (CARD_PALETTES): an icon and a 2 px top line each, never text and
 * never a status. Old values blue #3b82f6, green #22c55e, amber #f59e0b, sky #0ea5e9, pink #ec4899, emerald #10b981 are
 * kept in dark mode where they reach 3:1 on the cards; in light mode they are deeper shades (the old ones were 2-3:1 on
 * the white card). test/theme.test.ts measures each on every card. */
export type Tone = 'blue' | 'green' | 'amber' | 'sky' | 'pink' | 'emerald';
export const TONES: Record<Mode, Record<Tone, string>> = {
  light: { blue: '#1d4ed8', green: '#15803d', amber: '#b45309', sky: '#0369a1', pink: '#be185d', emerald: '#047857' },
  dark: { blue: '#3b82f6', green: '#22c55e', amber: '#f59e0b', sky: '#0ea5e9', pink: '#ec4899', emerald: '#10b981' },
};

type K = keyof Theme;
const on = (fgs: K[], bgs: K[], min: 4.5 | 3) => fgs.flatMap((fg) => bgs.map((bg) => ({ fg, bg, min })));

/** Every text or icon token on every surface it is used on (4.5:1 text, 3:1 icons, input borders and focus rings). */
export const USAGE: { fg: K; bg: K; min: 4.5 | 3 }[] = [
  ...on(['text', 'textMuted'], ['page', 'surface', 'surfaceStrong', 'accentSoft'], 4.5),
  ...on(['navText', 'navHover', 'navActive'], ['surface', 'surfaceStrong'], 4.5),
  ...on(['navActive'], ['navActiveBg'], 4.5),
  ...on(['accentText'], ['accent', 'accentFill', 'accentHover', 'badge', 'avatar'], 4.5),
  ...on(['accent'], ['page', 'surface', 'surfaceStrong', 'accentSoft'], 3),
  ...on(['accentFill'], ['page', 'surface', 'surfaceStrong'], 3),
  ...on(['navActive'], ['page', 'accentSoft'], 4.5), // links (--link) and the link-coloured ring on --soft
  ...on(['text'], ['okBg', 'warnBg', 'dangerBg', 'infoBg'], 4.5),
  { fg: 'dangerFillText', bg: 'dangerFill', min: 4.5 },
  ...on(['dangerFill'], ['page', 'surface', 'surfaceStrong'], 3),
  ...on(['border', 'focus'], ['page', 'surface', 'surfaceStrong'], 3),
  ...on(['ok', 'warn', 'danger', 'info'], ['page', 'surface', 'surfaceStrong'], 4.5),
  { fg: 'ok', bg: 'okBg', min: 4.5 },
  { fg: 'warn', bg: 'warnBg', min: 4.5 },
  { fg: 'danger', bg: 'dangerBg', min: 4.5 },
  { fg: 'info', bg: 'infoBg', min: 4.5 },
];
