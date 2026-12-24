// The "wildlife" kind of website (the server side is site/cms-worker/src/wildlife.js): an article is an HTML body and a set of
// facts (category, label, Red List status, cover address and credit, questions...). Pure helpers for its editor: reading the
// facts, the address the article will have, what a publish still needs, and a safe preview of the body.
// The server checks everything again and is the one that refuses: nothing here is a security boundary but previewHtml, whose
// output is put on the page.
import type { Site } from './posts';

/** IUCN Red List statuses as the site writes them ('' = not stated). */
export const IUCN_NAMES: Record<string, string> = {
  '': 'Not stated',
  NE: 'Not Evaluated',
  DD: 'Data Deficient',
  LC: 'Least Concern',
  NT: 'Near Threatened',
  VU: 'Vulnerable',
  EN: 'Endangered',
  CR: 'Critically Endangered',
  EW: 'Extinct in the Wild',
  EX: 'Extinct',
};

// ---------- the Red List check (POST iucn/verify; the server side is site/cms-worker/src/iucn.js) ----------

export interface RedList { status: string; year: number | null; url: string | null; scientific: string }

/** The answer of the check, or null when it is not one (the status must be one the site writes). */
export function asRedList(v: unknown): RedList | null {
  const o = v as { status?: unknown; year?: unknown; url?: unknown; scientific?: unknown } | null;
  if (!o || typeof o !== 'object' || typeof o.status !== 'string' || !o.status || !Object.hasOwn(IUCN_NAMES, o.status)) return null;
  const year = typeof o.year === 'number' && Number.isInteger(o.year) && o.year >= 1950 && o.year <= 2200 ? o.year : null;
  return { status: o.status, year, url: typeof o.url === 'string' && o.url.startsWith('https://www.iucnredlist.org/') ? o.url : null, scientific: typeof o.scientific === 'string' ? o.scientific.slice(0, 120) : '' };
}

/** "Checked against the IUCN Red List: Vulnerable (2023)." */
export const redListLine = (r: Pick<RedList, 'status' | 'year'>): string =>
  `Checked against the IUCN Red List: ${IUCN_NAMES[r.status] ?? r.status}${r.year ? ` (${r.year})` : ''}.`;

/** What to say when the check gave no status. */
export function redListFailure(r: { status: number; error: string; fields?: Record<string, string> }): string {
  if (r.error === 'not_found') return 'The Red List has no species with this name.';
  if (r.error === 'not_set_up') return 'The Red List check is not set up on the server yet.';
  if (r.error === 'invalid') return r.fields?.scientific ?? 'Write the scientific name as Genus species.';
  if (r.status === 429) return 'Too many checks. Try again in a minute.';
  return 'The Red List could not be reached. Try again in a moment.';
}

export interface Faq { q: string; a: string }
type Facts = Record<string, unknown>;

/** The facts the server takes, by shape (wildlife.js: TEXT and LISTS). */
const TEXT_KEYS = ['title', 'category', 'label', 'excerpt', 'description', 'metaTitle', 'keywords', 'cover', 'coverCaption', 'coverAlt', 'coverShows', 'iucn', 'scientific'] as const;
const LIST_KEYS = ['tags', 'palette', 'related'] as const;
export const SLUG_MAX = 100;
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const text = (d: Facts, k: string): string => (typeof d[k] === 'string' ? (d[k] as string) : '');
export const listOf = (d: Facts, k: string): string[] => (Array.isArray(d[k]) ? (d[k] as unknown[]).filter((x): x is string => typeof x === 'string') : []);
const isFaq = (v: unknown): v is Faq => !!v && typeof v === 'object' && typeof (v as Faq).q === 'string' && typeof (v as Faq).a === 'string';
export const faqOf = (d: Facts): Faq[] => (Array.isArray(d.faq) ? (d.faq as unknown[]).filter(isFaq).map((f) => ({ q: f.q, a: f.a })) : []);

/** A typed list (commas or new lines) as items: trimmed, none empty, none twice. */
export function splitList(v: string): string[] {
  const out: string[] = [];
  for (const part of v.split(/[,\n]/)) {
    const s = part.trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/** Only what the server takes, in its shapes: an unknown key (a date or author of the other kind of website) would be refused. */
export function cleanFacts(d: Facts): Facts {
  const out: Facts = {};
  for (const k of TEXT_KEYS) if (typeof d[k] === 'string') out[k] = d[k];
  for (const k of LIST_KEYS) if (Array.isArray(d[k])) out[k] = listOf(d, k).filter((s) => s.trim());
  if (Array.isArray(d.faq)) out.faq = faqOf(d).filter((f) => f.q.trim() || f.a.trim());
  return out;
}

/** The label's slug as the site's build makes it from its name. */
const labelSlugOf = (name: string) => name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
const labelsOf = (site: Site, category: string) => site.categories.find((c) => c.slug === category)?.labels ?? [];
/** The name of the category's label an article means ('' when it is none of them). The site matches by slug, so
 * "IUCN Redlist" is the label "IUCN Red List". */
export function labelNameOf(site: Site, category: string, label: string): string {
  if (!label) return '';
  return labelsOf(site, category).find((l) => l.name === label || l.slug === labelSlugOf(label))?.name ?? '';
}

export function slugFromTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '');
}

/** Words and reading time as the site's build counts them: about 230 words a minute; tables, figures and the sources left out. */
export function bodyStats(body: string): { words: number; minutes: number } {
  const main = body.split(/<h2[^>]*>[^<]*(?:Sources|References)\b/i)[0].replace(/<(table|figure)[\s\S]*?<\/\1>/g, ' ');
  const words = main.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
  return { words, minutes: Math.max(1, Math.round(words / 230)) };
}

/** The article's address on the site (its path), or null while the category or the slug is missing. */
export function articlePath(site: Site, d: Facts, slug: string): string | null {
  const category = text(d, 'category');
  if (!category || !slug) return null;
  const name = text(d, 'label');
  const label = name ? (labelsOf(site, category).find((l) => l.name === name || l.slug === labelSlugOf(name))?.slug ?? labelSlugOf(name)) : '';
  return label ? `/${category}/${label}/${slug}/` : `/${category}/${slug}/`;
}

export type WildField = 'title' | 'slug' | 'category' | 'label' | 'excerpt' | 'description' | 'cover' | 'coverCaption' | 'body'
  | 'metaTitle' | 'keywords' | 'tags' | 'coverAlt' | 'coverShows' | 'iucn' | 'scientific' | 'palette' | 'faq' | 'related';
export interface Missing { field: WildField; m: string }

export const FIELD_LABEL: Record<WildField, string> = {
  title: 'Title', slug: 'Slug', category: 'Category', label: 'Label', excerpt: 'Excerpt', description: 'Description', cover: 'Cover',
  coverCaption: 'Cover credit', body: 'Text', metaTitle: 'Search title', keywords: 'Keywords', tags: 'Tags', coverAlt: 'Cover description',
  coverShows: 'What the cover shows', iucn: 'Red List status', scientific: 'Scientific name', palette: 'Colours', faq: 'Questions', related: 'Related posts',
};

const httpsOk = (v: string) => {
  if (/\s/.test(v) || !v.startsWith('https://')) return false;
  try {
    return new URL(v).hostname !== '';
  } catch {
    return false;
  }
};

/** What a publish still needs (the server asks for the same, wildlife.js: REQUIRED). */
export function missingForPublish(d: Facts, body: string, slug: string, site: Site): Missing[] {
  const out: Missing[] = [];
  const need = (field: WildField, m: string) => {
    if (!text(d, field).trim()) out.push({ field, m });
  };
  need('title', 'The post needs a title.');
  if (text(d, 'title').trim() && !SLUG_RE.test(slug)) out.push({ field: 'slug', m: 'The post needs a slug: lowercase words and hyphens.' });
  need('category', 'Choose a category.');
  if (text(d, 'category') && !text(d, 'label') && labelsOf(site, text(d, 'category')).length) out.push({ field: 'label', m: 'Choose a label of the category.' });
  need('excerpt', 'Write the excerpt shown on cards.');
  need('description', 'Write the description for search results.');
  if (!text(d, 'cover').trim()) out.push({ field: 'cover', m: 'Give the address of the cover picture.' });
  else if (!httpsOk(text(d, 'cover'))) out.push({ field: 'cover', m: 'The cover must be a web address starting with https://' });
  need('coverCaption', 'Give the cover its credit and licence.');
  if (!body.trim()) out.push({ field: 'body', m: 'The post has no text yet.' });
  return out;
}

/** The key of the copy kept on this computer for a published post with no draft yet: it names the version of the post the
 * text was written on (the first 12 characters of its id), so a copy made before the post changed on the site is not taken
 * for a copy of the post as it is now. */
export const liveKey = (slug: string, oid: string | null | undefined): string => `live-${slug}@${(oid ?? '').slice(0, 12) || 'none'}`;

/** The keys (as given to the storage) of copies of this post written on ANOTHER version of it. `prefix` is the site's own
 * (lib/autosave.ts storageKey('')). */
export function olderLiveKeys(keys: string[], prefix: string, slug: string, oid: string | null | undefined): string[] {
  const start = `${prefix}live-${slug}@`;
  const now = `${prefix}${liveKey(slug, oid)}`;
  return keys.filter((k) => k.startsWith(start) && k !== now);
}

// ---------- the preview ----------

const VOID = new Set(['br', 'hr', 'col']);
const KEEP = new Set([
  'p', 'em', 'i', 'strong', 'b', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'blockquote', 'cite', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  'colgroup', 'col', 'caption', 'sup', 'sub', 'br', 'hr', 'figure', 'figcaption', 'small', 'mark', 'abbr', 'span', 'dl', 'dt', 'dd', 'div',
]);
const CLASSES: Record<string, string[]> = {
  blockquote: ['wu-funfact', 'wu-inspiration', 'wu-story'],
  table: ['wu-comparison', 'wu-table'],
  div: ['table-wrap'],
  figure: ['inline-figure'],
};
const NUM_ATTRS: Record<string, string[]> = { th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'], col: ['span'] };
const SCOPES = new Set(['col', 'row', 'colgroup', 'rowgroup']);
// one tag written the strict way the server asks for: lower case, attributes as name="value"
const TAG_RE = /<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z][a-z0-9-]*="[^"<>]*")*)\s*\/?>/g;
const ATTR_RE = /\s+([a-z][a-z0-9-]*)="([^"<>]*)"/g;
const esc = (s: string) => s.replace(/</g, '&lt;').replace(/>/g, '&gt;');
// an attribute value as written (entities and all), safe inside double quotes: it had no ", < or > to begin with
const attr = (name: string, value: string) => ` ${name}="${value}"`;

/** The websites whose own pictures the app may show (the window's picture policy names the same: src/renderer/index.html). */
export const PICTURE_ORIGINS: readonly string[] = ['https://www.wildlifeuniverse.org'];
/** The hosts a cover may be shown from: where the site's covers are kept (Wikimedia Commons, Flickr, iNaturalist) and the site itself. */
export const COVER_HOSTS: readonly string[] = ['www.wildlifeuniverse.org', 'upload.wikimedia.org', 'live.staticflickr.com', 'inaturalist-open-data.s3.amazonaws.com'];

/** The cover's address when the app may show it (https, one of the hosts above, nothing odd in it), else null. */
export function coverShown(address: string): string | null {
  if (!httpsOk(address) || /["'<>\s\\]/.test(address)) return null;
  try {
    const u = new URL(address);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && COVER_HOSTS.includes(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
}

function openTag(name: string, attrs: Map<string, string>, origin: string | null): string {
  if (name === 'img') {
    const file = /^\/media\/inline\/([a-z0-9]+(?:[._-][a-z0-9]+)*\.[a-z0-9]+)$/.exec(attrs.get('src') ?? '')?.[1];
    const alt = attrs.get('alt') ?? '';
    // the site's own picture, from the site (its address is built here from the file name, never copied)
    if (file && origin) return `<img class="pv-img"${attr('src', `${origin}/media/inline/${file}`)}${attr('alt', alt)} loading="lazy" decoding="async">`;
    return `<span class="pv-pic">Picture: ${alt || 'no description'}${file ? ` (${file})` : ''}</span>`;
  }
  if (name === 'a') {
    const href = attrs.get('href') ?? '';
    // shown, never followed: the preview has no links to press
    return httpsOk(href.replace(/&amp;/g, '&')) && !/&(?!amp;)/.test(href) ? `<a class="pv-link"${attr('title', href)}>` : '<a class="pv-link">';
  }
  let out = `<${name}`;
  const cls = (attrs.get('class') ?? '').split(/\s+/).filter((c) => CLASSES[name]?.includes(c));
  if (cls.length) out += attr('class', cls.join(' '));
  for (const k of NUM_ATTRS[name] ?? []) if (/^[1-9][0-9]?$/.test(attrs.get(k) ?? '')) out += attr(k, attrs.get(k)!);
  if (name === 'th' && SCOPES.has(attrs.get('scope') ?? '')) out += attr('scope', attrs.get('scope')!);
  if (name === 'abbr' && attrs.has('title')) out += attr('title', attrs.get('title')!);
  return `${out}>`;
}

/**
 * The body as HTML that is safe to put on the page: only the tags, classes and attributes the site's articles are made of
 * come through, rebuilt from their names (never copied); everything else is shown as text. A picture is named and a link
 * shows its address. With `origin` (one of PICTURE_ORIGINS) a picture kept on the site is loaded from the site; without it,
 * and for any other address, the preview loads nothing. It leads nowhere either way.
 */
export function previewHtml(body: string, origin: string | null = null): string {
  const from = origin && PICTURE_ORIGINS.includes(origin) ? origin : null;
  let out = '';
  let at = 0;
  TAG_RE.lastIndex = 0;
  for (let m = TAG_RE.exec(body); m; m = TAG_RE.exec(body)) {
    const [whole, close, name, rest] = m;
    out += esc(body.slice(at, m.index));
    at = m.index + whole.length;
    if (name !== 'img' && name !== 'a' && !KEEP.has(name)) {
      out += esc(whole);
      continue;
    }
    if (close) {
      out += name === 'img' || VOID.has(name) ? '' : `</${name}>`;
      continue;
    }
    const attrs = new Map<string, string>();
    for (const a of rest.matchAll(ATTR_RE)) attrs.set(a[1], a[2]);
    out += openTag(name, attrs, from);
  }
  return out + esc(body.slice(at));
}

/**
 * A text from outside the editor (the assistant's answer) as HTML the preview above lets through whole: a tag that is not one
 * of the site's, or not written the strict way, is taken out and its words stay; a lone "<" or ">" becomes text. `changed`
 * says that something was taken out. The server checks the body again when it is saved (wildlife-html.js).
 */
export function acceptedHtml(html: string): { html: string; changed: boolean } {
  let out = '';
  let at = 0;
  let changed = false;
  const words = (s: string) => {
    // whatever still looks like a tag here is not one the site takes
    const kept = s.replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/<\/?[A-Za-z][^<>]*>/g, '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    if (kept !== s) changed = true;
    return kept;
  };
  TAG_RE.lastIndex = 0;
  for (let m = TAG_RE.exec(html); m; m = TAG_RE.exec(html)) {
    const [whole, , name] = m;
    out += words(html.slice(at, m.index));
    at = m.index + whole.length;
    if (name === 'img' || name === 'a' || KEEP.has(name)) out += whole;
    else changed = true;
  }
  return { html: out + words(html.slice(at)), changed };
}

// ---------- blocks the toolbar inserts ----------

/** A block of the site's articles. "|" marks where the cursor goes (or what the selected text replaces). */
export interface Snippet { id: string; label: string; hint: string; html: string }
export const SNIPPETS: Snippet[] = [
  { id: 'h2', label: 'Heading', hint: 'A section heading', html: '<h2>|</h2>\n' },
  { id: 'h3', label: 'Subheading', hint: 'A heading inside a section', html: '<h3>|</h3>\n' },
  { id: 'p', label: 'Paragraph', hint: 'A paragraph of text', html: '<p>|</p>\n' },
  { id: 'strong', label: 'Bold', hint: 'Strong text', html: '<strong>|</strong>' },
  { id: 'em', label: 'Italic', hint: 'Emphasis, and scientific names', html: '<em>|</em>' },
  { id: 'ul', label: 'List', hint: 'A list of points', html: '<ul>\n<li>|</li>\n<li></li>\n</ul>\n' },
  { id: 'link', label: 'Link', hint: 'A link to a source', html: '<a href="https://" target="_blank" rel="noopener">|</a>' },
  { id: 'funfact', label: 'Fun fact', hint: 'A highlighted fact', html: '<blockquote class="wu-funfact"><p>|</p></blockquote>\n' },
  { id: 'story', label: 'Story', hint: 'A short story box', html: '<blockquote class="wu-story"><p>|</p></blockquote>\n' },
  {
    id: 'table', label: 'Table', hint: 'A table with a heading row',
    html: '<div class="table-wrap"><table class="wu-table">\n<thead><tr><th>|</th><th></th></tr></thead>\n<tbody>\n<tr><td></td><td></td></tr>\n</tbody>\n</table></div>\n',
  },
];

/** The text after a block is put at the selection: the selected words go where "|" is; the cursor ends inside the block. */
export function insertSnippet(body: string, from: number, to: number, html: string): { body: string; cursor: number } {
  const a = Math.max(0, Math.min(from, body.length));
  const b = Math.max(a, Math.min(to, body.length));
  const selected = body.slice(a, b);
  const mark = html.indexOf('|');
  const block = mark < 0 ? html : html.slice(0, mark) + selected + html.slice(mark + 1);
  return { body: body.slice(0, a) + block + body.slice(b), cursor: a + (mark < 0 ? block.length : mark + selected.length) };
}
