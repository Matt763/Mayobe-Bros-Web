// Links between posts (spec 5.10): the published posts related to the one being written (for "Link to a post"),
// a search over every published post, the Markdown link the site's own posts use (root-relative, /post/.../), and
// the internal links in the text that lead to no published post. Only the post list (GET /v1/posts) is read; the
// rows carry no tags, so "related" goes by label, category and title words. Pure, so it is unit tested.
import { SITE_ORIGIN } from './publish';
import type { PostRow } from './posts';

/** A published row with an address (a live post, or a live post with an open draft). */
export function liveRows(rows: readonly PostRow[]): PostRow[] {
  return rows.filter((r) => (r.status === 'live' || r.status === 'live+draft') && typeof r.url === 'string' && r.url.startsWith(`${SITE_ORIGIN}/`));
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const words = (s: string) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const longWords = (s: string) => new Set(words(s).filter((w) => w.length >= 4));
const newestFirst = (a: PostRow, b: PostRow) => (b.date ?? '').localeCompare(a.date ?? '');

/** Published posts related to the draft: the same label first, then the same category, then a shared title word of
 * four or more letters; newest first within each. Never the draft itself (its slug). */
export function related(
  draft: { slug: string; category: string | null; label: string | null; title: string },
  rows: readonly PostRow[],
  limit = 8,
): PostRow[] {
  const mine = longWords(draft.title);
  const tier = (r: PostRow): number => {
    if (draft.label && r.label === draft.label && r.category === draft.category) return 0;
    if (draft.category && r.category === draft.category) return 1;
    for (const w of longWords(r.title)) if (mine.has(w)) return 2;
    return -1;
  };
  return liveRows(rows)
    .filter((r) => !draft.slug || r.slug !== draft.slug)
    .map((r) => ({ r, t: tier(r) }))
    .filter((x) => x.t >= 0)
    .sort((a, b) => a.t - b.t || newestFirst(a.r, b.r))
    .slice(0, limit)
    .map((x) => x.r);
}

/** Published posts whose title or slug holds every word of the query (accents and case ignored), newest first. */
export function searchLive(query: string, rows: readonly PostRow[]): PostRow[] {
  const q = words(query);
  return liveRows(rows)
    .filter((r) => {
      const hay = fold(`${r.title} ${r.slug}`);
      return q.every((w) => hay.includes(w));
    })
    .sort(newestFirst);
}

/** The path of a site address: no origin, no ?query or #fragment, a closing slash. Null when it is not on the site. */
function sitePath(href: string): string | null {
  let h = href.trim();
  const abs = /^https?:\/\/(?:www\.)?mayobebros\.com(?=\/|$)/i.exec(h);
  if (abs) h = h.slice(abs[0].length) || '/';
  else if (!h.startsWith('/') || h.startsWith('//')) return null;
  h = h.replace(/[?#].*$/, '');
  return h.endsWith('/') ? h : `${h}/`;
}

/** The root-relative address of a published row, as the site's own posts link to each other. */
export function linkPath(row: PostRow): string {
  return sitePath(row.url ?? '') ?? '';
}

/** A Markdown link; brackets in the text are escaped so the link stays one link. */
export function linkMarkdown(text: string, path: string): string {
  return `[${text.replace(/([[\]\\])/g, '\\$1')}](${path})`;
}

/** Internal links (/post/... or https://mayobebros.com/post/...) whose address is not a published post. Links in
 * fenced blocks and in backtick spans are not read. `line` counts from 1. */
export function brokenLinks(body: string, rows: readonly PostRow[]): { line: number; href: string }[] {
  const live = new Set(liveRows(rows).map(linkPath));
  const out: { line: number; href: string }[] = [];
  let fence: string | null = null;
  const lines = body.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(raw);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && raw.trim() === f[1]) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      continue;
    }
    const text = raw.replace(/(`+)[\s\S]*?\1/g, (m) => ' '.repeat(m.length));
    const hrefs: string[] = [];
    // [text](href "title") and ![alt](href); a reference definition [id]: href
    for (const m of text.matchAll(/\]\(\s*<?([^\s)>]+)>?(?:\s+["'(][^)]*)?\)/g)) hrefs.push(m[1]);
    const def = /^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/.exec(text);
    if (def) hrefs.push(def[1]);
    for (const href of hrefs) {
      const p = sitePath(href);
      if (!p || !p.startsWith('/post/')) continue;
      if (!live.has(p)) out.push({ line: i + 1, href });
    }
  }
  return out;
}
