// The Posts list and the editor's data: the server's answers read into types (cms-worker/src/drafts.js), the list
// filters, and the front matter cleaned before it is saved. Pure (no bridge calls), so it is unit tested.
import { isReservedName } from '../../shared/reserved';
import { eatDay } from './stats';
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
  /** The kind of website (lib/sites.ts); absent from an older server, which has one website of the first kind. */
  kind?: string;
  /** Red List statuses a "wildlife" website offers. */
  iucn?: string[];
}

/** One row of GET /v1/posts. */
export interface PostRow {
  slug: string;
  title: string;
  url: string | null;
  status: 'draft' | 'live' | 'live+draft';
  category: string | null;
  label: string | null;
  /** The day it was first published; null for a draft never published. */
  date: string | null;
  author: string | null;
  draftId?: string;
  /** ms: the open draft's last save (rows with a draft only). */
  updatedAt?: number;
  /** The open draft's rev (rows with a draft only). */
  rev?: number;
  /** The post's old slugs (live rows; from the deployed post index): the link check accepts their addresses. */
  aliases?: string[];
  /** The published file's blob id (published rows only): the quality report keys its cache on it. */
  blob?: string;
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
    ...(typeof v.kind === 'string' ? { kind: v.kind } : {}),
    ...(Array.isArray(v.iucn) ? { iucn: v.iucn.filter((t): t is string => typeof t === 'string') } : {}),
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
      date: status === 'draft' ? null : strOrNull(r.date), // the server sets it at publish: what a new draft holds is only the day it was started
      author: strOrNull(r.author),
      readOnly: r.readOnly === true,
    };
    if (typeof r.draftId === 'string') row.draftId = r.draftId;
    if (typeof r.updatedAt === 'number') row.updatedAt = r.updatedAt;
    if (typeof r.rev === 'number') row.rev = r.rev;
    if (typeof r.blob === 'string' && /^[0-9a-f]{40}$/.test(r.blob)) row.blob = r.blob;
    if (Array.isArray(r.aliases)) {
      const a = r.aliases.filter((x): x is string => typeof x === 'string' && x !== '');
      if (a.length) row.aliases = a;
    }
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

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** When a row last changed (ms): the later of the live post's date and its open draft's last save. */
function changedAt(r: PostRow): number {
  const day = r.date && ISO_DAY.test(r.date) ? Date.parse(`${r.date}T00:00:00Z`) : 0;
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
export type Density = 'comfortable' | 'compact';
export interface ListFilter {
  show: Show;
  q: string;
  category: string;
  label: string;
  /** How tall the rows are (saved on this computer at DENSITY_KEY); it never hides a row. */
  density: Density;
}

/** The rows the list shows for this filter; `myName` is the signed-in person's author name. "Mine" is every row
 * whose author is this person (their drafts and their published posts). `draftsAreMine`: a publisher, whose list the
 * server fills with their own drafts only (by author id), so every row with a draft is theirs whatever name it carries
 * (the same rule as the Dashboard and the calendar); owner and admin receive everyone's drafts and the rows carry no
 * author id, so theirs are found by name. */
export function filterPosts(rows: PostRow[], f: ListFilter, myName: string, draftsAreMine = false): PostRow[] {
  const q = f.q.trim().toLowerCase();
  return rows.filter((r) => {
    if (f.show === 'published' && r.status === 'draft') return false;
    if (f.show === 'drafts' && r.status === 'live') return false;
    if (f.show === 'mine' && !(draftsAreMine && r.draftId) && (!myName || r.author !== myName)) return false;
    if (f.category && r.category !== f.category) return false;
    if (f.label && r.label !== f.label) return false;
    if (q && !r.title.toLowerCase().includes(q) && !r.slug.includes(q)) return false;
    return true;
  });
}

export const STATUS_TEXT: Record<PostRow['status'], string> = { draft: 'Draft', live: 'Published', 'live+draft': 'Changed' };
/** The longer reading of a status (the chip's tooltip). */
export const STATUS_HINT: Record<PostRow['status'], string> = {
  draft: 'Not on the site yet.',
  live: 'On the site.',
  'live+draft': 'On the site, with a draft of changes not published yet.',
};

/** Why a row cannot be opened here, from the row's own label (content/categories.json): results and past-papers
 * pages are made from their own data by the site's tools. Any other read-only row says only that it is not edited
 * here (no reason is guessed). */
export function readOnlyReason(row: PostRow): string {
  if (row.label === 'results') return 'Made from the NECTA results data, not edited here.';
  if (row.label === 'examination-past-papers') return 'Made from the past-papers data, not edited here.';
  return 'Not edited here.';
}

/** The status chip of a row (ui/Chip kinds): a draft, a live post, or a live post with an open draft (changed). */
export function statusChip(row: PostRow): 'draft' | 'live' | 'changed' {
  return row.status === 'live' ? 'live' : row.status === 'live+draft' ? 'changed' : 'draft';
}

export const DENSITY_KEY = 'mb-admin-density';
type KeyStore = { getItem(k: string): string | null; setItem(k: string, v: string): void };

/** The saved list density; comfortable when none is saved or storage cannot be read. */
export function loadDensity(s: KeyStore | undefined): Density {
  try {
    return s?.getItem(DENSITY_KEY) === 'compact' ? 'compact' : 'comfortable';
  } catch {
    return 'comfortable';
  }
}

/** Saves the list density (a storage that refuses is ignored: the choice then lasts until the app closes). */
export function saveDensity(s: KeyStore | undefined, d: Density): void {
  try {
    s?.setItem(DENSITY_KEY, d);
  } catch {
    /* nothing to do */
  }
}

export const EDITOR_PANEL_KEY = 'mb-admin-editor-panel';

/** Whether the editor's side panel was left open; open when nothing is saved or storage cannot be read. */
export function loadPanelOpen(s: KeyStore | undefined): boolean {
  try {
    return s?.getItem(EDITOR_PANEL_KEY) !== 'closed';
  } catch {
    return true;
  }
}

/** Saves the side panel's state (a storage that refuses is ignored). */
export function savePanelOpen(s: KeyStore | undefined, open: boolean): void {
  try {
    s?.setItem(EDITOR_PANEL_KEY, open ? 'open' : 'closed');
  } catch {
    /* nothing to do */
  }
}

/** A post slug from a title: the site's own slug rule (scripts/lib/markdown.mjs), at most 80 characters, cut at a hyphen. */
export function slugFromTitle(title: string): string {
  let s = slugify(title) as string;
  if (s.length > 80) s = s.slice(0, 80).replace(/-[^-]*$/, '');
  s = s.replace(/^-+|-+$/g, '');
  return isReservedName(s) ? `${s}-post` : s; // con, nul, com1 ...: Windows keeps them for itself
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
    } else if (k === 'date' || k === 'updated') {
      // nobody can correct a date here, so one the server could refuse would stop every save of the draft
      if (isPastDay(v, eatDay(Date.now()))) out[k] = v;
    } else {
      const s = String(v).replace(/[\r\n]+/g, ' ');
      if (s.trim() !== '') out[k] = s;
    }
  }
  return out;
}

/** A real day as YYYY-MM-DD, `today` at the latest. */
const isPastDay = (v: unknown, today: string): v is string => typeof v === 'string' && ISO_DAY.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`)) && v <= today;

/** The front matter with the dates the server writes at publish (cms-worker/src/publish.js publishDates), whatever the
 * draft says. Not on the site yet (`onSite` null): dated today, in Dar es Salaam. On the site: its first date stays and
 * it is updated today, left out on that first day. `onSite.date` is the post list's; the draft's copy when not known. */
export function withPublishDates(data: Record<string, unknown>, onSite: { date: string | null } | null, now = Date.now()): Record<string, unknown> {
  const { date, updated: _updated, ...rest } = data;
  const day = eatDay(now);
  const first = onSite && (onSite.date ?? date);
  return isPastDay(first, day) && first !== day ? { ...rest, date: first, updated: day } : { ...rest, date: day };
}

/** Today in the computer's own time zone, as YYYY-MM-DD (the site's date format). */
export function today(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
