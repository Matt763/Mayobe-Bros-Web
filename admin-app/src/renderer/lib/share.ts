// The share pack (spec 5.10): copy-ready WhatsApp and Facebook text for a published post and the link-preview
// picture the build drew (assets/share/post-<slug>.jpg, scripts/lib/share.mjs). Copy only: nothing is posted from the
// app. The tracked link follows the growth plan's tags: utm_source=<where>&utm_medium=social&utm_campaign=<slug>.
// Pure, so it is unit tested.
import { SITE_ORIGIN } from './publish';

export type ShareWhere = 'whatsapp' | 'facebook';
export interface SharePost {
  title: string;
  excerpt: string;
  url: string;
  slug: string;
}

/** The excerpt's length in the text, before "..." (WhatsApp shows about 80 to 90 characters of a description). */
export const EXCERPT_MAX = 90;
const ELLIPSIS = '...';

const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

/** The characters a reader sees: grapheme clusters, so an emoji or a letter with a combining mark is never split. */
function graphemes(s: string): string[] {
  if (segmenter) return [...segmenter.segment(s)].map((g) => g.segment);
  // fallback: code points with their combining marks and joiners kept together
  return s.match(/\P{M}\p{M}*(?:‍\P{M}\p{M}*)*/gu) ?? [];
}

/** The excerpt on one line, cut at a word boundary to at most 90 characters, with "..." when cut. */
export function cutExcerpt(excerpt: string): string {
  const text = excerpt.replace(/\s+/g, ' ').trim();
  const g = graphemes(text);
  if (g.length <= EXCERPT_MAX) return text;
  let end = EXCERPT_MAX;
  if (g[EXCERPT_MAX] !== ' ') {
    // back to the last space inside the first 90 characters; one long word with none is cut at 90
    let k = EXCERPT_MAX - 1;
    while (k > 0 && g[k] !== ' ') k--;
    if (k > 0) end = k;
  }
  return g.slice(0, end).join('').trimEnd() + ELLIPSIS;
}

/** The post's address with the growth plan's tags (before any #fragment). */
export function trackedUrl(url: string, slug: string, where: ShareWhere): string {
  const hash = url.indexOf('#');
  const base = hash < 0 ? url : url.slice(0, hash);
  const frag = hash < 0 ? '' : url.slice(hash);
  const tags = `utm_source=${where}&utm_medium=social&utm_campaign=${encodeURIComponent(slug)}`;
  return `${base}${base.includes('?') ? '&' : '?'}${tags}${frag}`;
}

/** Title, a blank line, the excerpt (cut), a blank line, the tracked link. No excerpt: title and link only. */
export function shareText(p: SharePost, where: ShareWhere): string {
  const excerpt = cutExcerpt(p.excerpt);
  const link = trackedUrl(p.url, p.slug, where);
  return excerpt ? `${p.title}\n\n${excerpt}\n\n${link}` : `${p.title}\n\n${link}`;
}

/** The link-preview picture the build drew for the post. */
export function shareImage(slug: string): string {
  return `${SITE_ORIGIN}/assets/share/post-${slug}.jpg`;
}
