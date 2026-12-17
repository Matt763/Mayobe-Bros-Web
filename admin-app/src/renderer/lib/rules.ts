// What the server refuses in a post's front matter, checked here first so the editor says so BEFORE publishing (review of
// 2026-12-14; the same rules as cms-worker/README.md "Input hardening"). Pure: no DOM. Every answer is a plain sentence
// keyed by the front-matter field it belongs to; the editor shows it on that field and in the publish dialog.
export type Role = 'owner' | 'admin' | 'publisher' | undefined;

export const RULE_TEXT = Object.freeze({
  featured: 'Only an admin can feature a post.',
  dateFar: 'Date is too far in the future.',
  hidden: 'Has hidden characters. Remove invisible spaces and joined emoji.',
  altHidden: 'Alt text has hidden characters.',
  alias: 'Alias is not valid.',
  aliasMany: 'A post can have at most 10 old addresses.',
  picture: 'New posts can use only pictures uploaded here. Upload this picture to the post.',
  source: 'The picture source must be a web address that starts with https://.',
});

// control, format (zero-width, joiners, bidi, BOM) and line-separator characters: the server's "Has hidden characters." filter.
// A joined emoji (a family, or a person with a skin tone and a profession) contains U+200D, a format character, so it is refused.
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
export const hasHidden = (s: string): boolean => HIDDEN.test(s);

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86_400_000;
const POST_PICTURE = /^assets\/posts\/[A-Za-z0-9._-]+\.webp$/;
const PICTURE_KEYS = ['image', 'heroImage', 'emailImage'] as const;

export type RuleContext = { role: Role; live: boolean; now?: number };

/** Problems the server would refuse for this front matter, one sentence per field. */
export function frontMatterProblems(data: Record<string, unknown>, ctx: RuleContext): Record<string, string> {
  const out: Record<string, string> = {};
  const now = ctx.now ?? Date.now();
  for (const [k, v] of Object.entries(data)) {
    const parts = typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    if (parts.some(hasHidden)) out[k] = /Alt$/.test(k) ? RULE_TEXT.altHidden : RULE_TEXT.hidden;
  }
  if (ctx.role === 'publisher' && data.featured === true) out.featured = RULE_TEXT.featured;
  for (const k of ['date', 'updated'] as const) {
    const v = data[k];
    if (typeof v === 'string' && DATE.test(v) && !out[k]) {
      const t = Date.parse(`${v}T00:00:00Z`);
      if (Number.isFinite(t) && t - now > 366 * DAY) out[k] = RULE_TEXT.dateFar;
    }
  }
  if (Array.isArray(data.aliases) && !out.aliases) {
    const list = data.aliases.filter((x): x is string => typeof x === 'string');
    if (list.length > 10) out.aliases = RULE_TEXT.aliasMany;
    else if (list.some((a) => !SLUG.test(a) || a.length > 60 || (typeof data.slug === 'string' && a === data.slug))) out.aliases = RULE_TEXT.alias;
  }
  // a NEW post can point only at its own uploads (assets/posts/<name>.webp): the site's other pictures (assets/img) are refused
  if (!ctx.live) {
    for (const k of PICTURE_KEYS) {
      const v = data[k];
      if (typeof v === 'string' && v.trim() && !out[k] && !POST_PICTURE.test(v.trim())) out[k] = RULE_TEXT.picture;
    }
  }
  const src = data.imageSource;
  if (typeof src === 'string' && src.trim() && !out.imageSource) {
    const t = src.trim();
    if (!/^https:\/\/[^\s/@]+(?:[/?#]\S*)?$/.test(t) || t.length > 300) out.imageSource = RULE_TEXT.source;
  }
  return out;
}
