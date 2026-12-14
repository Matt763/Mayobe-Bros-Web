// The colours of the CMS emails: the small part of the site's email tokens (worker/src/mail-tokens.js, which follow
// css/style.css) that these emails use. A Worker cannot import across folders, so the values are copied here;
// scripts/tests/cms-email-templates.test.mjs fails when any of them differs from the site's. Hex only, no gradients.
// The light palette stands on its own (Gmail on Android inverts colours by itself); the dark palette is used by
// clients that honour prefers-color-scheme.

export const LIGHT = {
  page: '#f3f6fb', card: '#fffffe', border: '#dde4ef', heading: '#0b1220', body: '#1b2434', muted: '#364154',
  kicker: '#1e3a9e', quote: '#f3f6fb', quoteRule: '#1e3a9e', rule: '#dde4ef', header: '#ffffff', logoAlt: '#1e3a9e',
  barGreen: '#3f9b4d', barBlue: '#1e3a9e', footer: '#060a14', footerText: '#d3dcee', footerRule: '#1f2d4d',
  wordmark: '#ffffff', footerAccent: '#a8c8ff',
};

export const DARK = {
  page: '#070b14', card: '#101a2e', border: '#1f2d4d', heading: '#f8fafc', body: '#e6ecf6', muted: '#c5cfe2',
  kicker: '#a8c8ff', quote: '#182545', quoteRule: '#8ab6ff', rule: '#1f2d4d', header: '#101a2e', logoAlt: '#a8c8ff',
};

export const FONT_SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,'Noto Sans',sans-serif";
export const FONT_MONO = "Menlo,Consolas,'Courier New',monospace";

function luminance(hex) {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(fg, bg) {
  const a = luminance(fg), b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// [foreground, background, label]: every text pair of these emails, each held to 4.5:1.
export const PAIRS = [
  [LIGHT.heading, LIGHT.card, 'light heading on card'], [LIGHT.body, LIGHT.card, 'light body on card'],
  [LIGHT.muted, LIGHT.card, 'light muted on card'], [LIGHT.kicker, LIGHT.card, 'light kicker on card'],
  [LIGHT.heading, LIGHT.quote, 'light heading on OTP block'], [LIGHT.body, LIGHT.quote, 'light body on tinted block'],
  [LIGHT.muted, LIGHT.quote, 'light muted on tinted block'], [LIGHT.logoAlt, LIGHT.header, 'light logo alt on header'],
  [LIGHT.footerText, LIGHT.footer, 'footer text on footer'], [LIGHT.wordmark, LIGHT.footer, 'footer wordmark on footer'],
  [LIGHT.footerAccent, LIGHT.footer, 'footer accent on footer'],
  [DARK.heading, DARK.card, 'dark heading on card'], [DARK.body, DARK.card, 'dark body on card'],
  [DARK.muted, DARK.card, 'dark muted on card'], [DARK.kicker, DARK.card, 'dark kicker on card'],
  [DARK.heading, DARK.quote, 'dark heading on OTP block'], [DARK.body, DARK.quote, 'dark body on tinted block'],
  [DARK.muted, DARK.quote, 'dark muted on tinted block'], [DARK.logoAlt, DARK.header, 'dark logo alt on header'],
];
