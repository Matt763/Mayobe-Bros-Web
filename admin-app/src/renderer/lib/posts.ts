// The Posts list and the editor's data: the server's answers read into types (cms-worker/src/drafts.js), the list
// filters, and the front matter cleaned before it is saved. Pure (no bridge calls), so it is unit tested.
import { slugify } from '@site/markdown.mjs';

export type Label = { name: string; slug: string; short?: string; sections?: { name: string; slug: string; short?: string }[] };
export type Category = { name: string; slug: string; labels?: Label[] };
export type Author = { name: string; slug?: string };

/** GET /v1/site */
export interface Site {
  headOid: string;
  categories: Category[];
  authors: Author[];
  tags: string[];
  assetNames: string[];
}

/** One row of GET /v1/posts. */
export interface PostRow {
  slug: string;
  title: string;
  url: string | null;
  status: 'draft' | 'live' | 'live+draft';
  category: string | null;
  label: string | null;
  date: string | null;
  author: string | null;
  draftId?: string;
  /** ms: the open draft's last save (rows with a draft only). */
  updatedAt?: number;
  readOnly: boolean;
}

/** GET /v1/drafts/:id */
export interface Draft {
  id: string;
  slug: string;
  data: Record<string, unknown>;
  body: string;
  rev: number;
  baseBlob: string | null;
  /** The live post's slug when the draft was started from a published post (then the slug cannot change). */
  liveSlug: string | null;
  authorId: number;
  updatedAt: number;
  media: { name: string; bytes: number }[];
  /** A new post's request key (null for a draft of a live post). */
  clientKey: string | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strOrNull = (v: unknown) => (typeof v === 'string' ? v : null);

export function asSite(v: unknown): Site | null {
  if (!isObj(v) || !Array.isArray(v.categories)) return null;
  return {
    headOid: typeof v.headOid === 'string' ? v.headOid : '',
    categories: v.categories.filter(isObj) as unknown as Category[],
    authors: Array.isArray(v.authors) ? (v.authors.filter((a) => isObj(a) && typeof a.name === 'string') as unknown as Author[]) : [],
    tags: Array.isArray(v.tags) ? v.tags.filter((t): t is string => typeof t === 'string') : [],
    assetNames: Array.isArray(v.assetNames) ? v.assetNames.filter((t): t is string => typeof t === 'string') : [],
  };
}

export function asRows(v: unknown): PostRow[] {
  if (!Array.isArray(v)) return [];
  const out: PostRow[] = [];
  for (const r of v) {
    if (!isObj(r) || typeof r.slug !== 'string') continue;
    const status = r.status === 'live' || r.status === 'live+draft' ? r.status : 'draft';
    const row: PostRow = {
      slug: r.slug,
      title: typeof r.title === 'string' ? r.title : '',
      url: strOrNull(r.url),
      status,
      category: strOrNull(r.category),
      label: strOrNull(r.label),
      date: strOrNull(r.date),
      author: strOrNull(r.author),
      readOnly: r.readOnly === true,
    };
    if (typeof r.draftId === 'string') row.draftId = r.draftId;
    if (typeof r.updatedAt === 'number') row.updatedAt = r.updatedAt;
    out.push(row);
  }
  return out;
}

export function asDraft(v: unknown): Draft | null {
  if (!isObj(v) || typeof v.id !== 'string' || typeof v.rev !== 'number' || !isObj(v.data) || typeof v.body !== 'string') return null;
  return {
    id: v.id,
    slug: typeof v.slug === 'string' ? v.slug : '',
    data: v.data,
    body: v.body,
    rev: v.rev,
    baseBlob: strOrNull(v.baseBlob),
    liveSlug: strOrNull(v.liveSlug),
    authorId: typeof v.authorId === 'number' ? v.authorId : 0,
    updatedAt: typeof v.updatedAt === 'number' ? v.updatedAt : 0,
    media: Array.isArray(v.media) ? (v.media.filter((m) => isObj(m) && typeof m.name === 'string') as Draft['media']) : [],
    clientKey: strOrNull(v.clientKey),
  };
}

/** When a row last changed (ms): the later of the live post's date and its open draft's last save. */
function changedAt(r: PostRow): number {
  const day = r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? Date.parse(`${r.date}T00:00:00Z`) : 0;
  return Math.max(day || 0, r.updatedAt ?? 0);
}

/** The rows newest first (a copy); rows with no date at all go last. */
export function newestFirst(rows: PostRow[]): PostRow[] {
  return rows
    .map((r, i) => ({ r, i, t: changedAt(r) }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .map((x) => x.r);
}

export type Show = 'all' | 'published' | 'drafts' | 'mine';
export interface ListFilter {
  show: Show;
  q: string;
  category: string;
  label: string;
}

/** The rows the list shows for this filter; `myName` is the signed-in person's author name. */
export function filterPosts(rows: PostRow[], f: ListFilter, myName: string): PostRow[] {
  const q = f.q.trim().toLowerCase();
  return rows.filter((r) => {
    if (f.show === 'published' && r.status === 'draft') return false;
    if (f.show === 'drafts' && r.status === 'live') return false;
    if (f.show === 'mine' && (r.status === 'live' || r.author !== myName)) return false;
    if (f.category && r.category !== f.category) return false;
    if (f.label && r.label !== f.label) return false;
    if (q && !r.title.toLowerCase().includes(q) && !r.slug.includes(q)) return false;
    return true;
  });
}

export const STATUS_TEXT: Record<PostRow['status'], string> = { draft: 'Draft', live: 'Published', 'live+draft': 'Published, with a draft' };

/** A post slug from a title: the site's own slug rule (scripts/lib/markdown.mjs), at most 80 characters, cut at a hyphen. */
export function slugFromTitle(title: string): string {
  let s = slugify(title) as string;
  if (s.length > 80) s = s.slice(0, 80).replace(/-[^-]*$/, '');
  return s.replace(/^-+|-+$/g, '');
}

const LIST_KEYS = new Set(['tags', 'aliases', 'section']);

/** The front matter as the server takes it: empty texts and empty lists left out, lists trimmed. */
export function cleanData(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null) continue;
    if (LIST_KEYS.has(k)) {
      const list = (Array.isArray(v) ? v : String(v).split(',')).map((x) => String(x).trim()).filter(Boolean);
      if (list.length) out[k] = list;
    } else if (typeof v === 'boolean') {
      if (v || k !== 'featured') out[k] = v;
    } else {
      const s = String(v).replace(/[\r\n]+/g, ' ');
      if (s.trim() !== '') out[k] = s;
    }
  }
  return out;
}

/** Today in the computer's own time zone, as YYYY-MM-DD (the site's date format). */
export function today(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
