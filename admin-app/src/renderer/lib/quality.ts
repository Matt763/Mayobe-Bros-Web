// The site quality report (spec 5.7, 7a item 3): every post on the site and every open draft this person may see, run
// through the same checks as the editor (lib/checks.ts runChecks: the build's checkPost and lintPost plus the writing
// guide). Pure (the fetch, the storage and the clock are passed in), so it is unit tested; lib/qualityRun.ts wires it
// to the CMS server and Quality.svelte draws it.
//
// Who sees what: the rows are GET /v1/posts's own list, which the server already filters by author id (a publisher
// gets the published posts and only their own drafts); nothing here matches a person by name. A published post is read
// as published (its own text, never someone's draft of it); a draft line exists only for a row the server sent with a
// draftId. Results and past-papers pages (made from their data, read-only) are left out.
//
// Work: 4 posts at a time, the page given a turn between posts (never one long task), stoppable. Each result is kept
// for this session (sessionStorage `mb-admin-quality`, per person): a published post by the site's head commit (the
// head unchanged means its file, its git blob, is unchanged) with the blob recorded, a draft by its id and last save;
// a later run reads only what changed. A post that could not be loaded is never kept.
import { runChecks, ruleOf } from './checks';
import { textStats } from './textstats';
import { isGeneratedSeries } from './calendar';
import type { PostRow } from './posts';
import type { Me } from './forms';

export const QUALITY_KEY = 'mb-admin-quality';
export const QUALITY_PARALLEL = 4;

export interface QualityRow {
  /** live:<slug> or draft:<id>: one line of the report. */
  key?: string;
  slug: string;
  title: string;
  kind: 'live' | 'draft';
  errors: number;
  warnings: number;
  /** Warnings by check (lib/checks.ts RULES id). */
  byKind: Record<string, number>;
  words: number;
  /** YYYY-MM-DD: the post's updated (or date) line; a draft's last save. */
  updated: string | null;
  /** Set when the post could not be loaded (the error id); the counts are then 0 and mean nothing. */
  failed?: string;
  /** The cover facts the AdSense readiness list needs. */
  cover?: { image: string | null; alt: boolean; credit: boolean };
}

export interface QualityTarget {
  key: string;
  slug: string;
  kind: 'live' | 'draft';
  row: PostRow;
}

/** What fetchOne answers: the front matter, the body, the git blob of a published post (null for a draft), a draft's
 * rev and its picture names. */
export interface Fetched {
  data: Record<string, unknown>;
  body: string;
  blob: string | null;
  rev?: number;
  media?: string[];
}

/** The site facts every check needs (GET /v1/site). */
export interface QualitySite {
  categories: unknown[];
  assetNames: Iterable<string>;
  now?: number;
}

/** The report's lines for these rows: published posts (also the published side of a post with a draft) and drafts. */
export function targetsFor(rows: PostRow[], m: Me | null): QualityTarget[] {
  if (!m) return [];
  const out: QualityTarget[] = [];
  for (const r of rows) {
    if (r.readOnly || isGeneratedSeries(r)) continue;
    if (r.status !== 'draft') out.push({ key: `live:${r.slug}`, slug: r.slug, kind: 'live', row: r });
    // a draft line only where the server sent this person a draft (status draft, or live+draft with its id)
    if (r.draftId && r.status !== 'live') out.push({ key: `draft:${r.draftId}`, slug: r.slug, kind: 'draft', row: r });
  }
  return out;
}

// ---------- the session cache ----------

interface Entry {
  /** The site's head commit when it was checked. */
  head: string;
  /** A draft's last save (ms) when it was checked; '' for a published post. */
  stamp: string;
  /** A published post's git blob, a draft's rev: for the record. */
  version: string | null;
  row: QualityRow;
}
type KeyStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export interface ReportMeta {
  at: number;
  complete: boolean;
  rows: QualityRow[];
}

export interface QualityCache {
  get(key: string): Entry | undefined;
  set(key: string, e: Entry): void;
  /** The last report: when it ended (ms), whether it ran to the end, and its lines (failed ones too). */
  meta(): ReportMeta | null;
  setMeta(m: ReportMeta): void;
  clear(): void;
}

/** The cache of one person (a stored copy of another person's is ignored and replaced). */
export function createQualityCache(store: KeyStore | undefined, userId: number): QualityCache {
  let entries: Record<string, Entry> = {};
  let meta: ReportMeta | null = null;
  try {
    const raw = store?.getItem(QUALITY_KEY);
    const v = raw ? JSON.parse(raw) : null;
    if (v && v.user === userId && v.entries && typeof v.entries === 'object') {
      entries = v.entries;
      meta = v.meta && typeof v.meta.at === 'number' && Array.isArray(v.meta.rows) ? { at: v.meta.at, complete: v.meta.complete === true, rows: v.meta.rows } : null;
    }
  } catch {
    entries = {};
  }
  const save = () => {
    try {
      store?.setItem(QUALITY_KEY, JSON.stringify({ user: userId, meta, entries }));
    } catch {
      /* storage full or off: the report still shows, the next run reads everything again */
    }
  };
  return {
    get: (k) => (Object.prototype.hasOwnProperty.call(entries, k) ? entries[k] : undefined),
    set(k, e) {
      entries[k] = e;
      save();
    },
    meta: () => meta,
    setMeta(m) {
      meta = m;
      save();
    },
    clear() {
      entries = {};
      meta = null;
      try {
        store?.removeItem(QUALITY_KEY);
      } catch {
        /* nothing kept */
      }
    },
  };
}

// ---------- checking one post ----------

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function dayOfMs(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** The report line for one fetched post. */
export function checkOne(t: QualityTarget, f: Fetched, site: QualitySite, otherSlugs: Iterable<string>): QualityRow {
  const r = runChecks(f.data, f.body, {
    slug: t.slug, categories: site.categories, assetNames: site.assetNames, media: f.media ?? [], otherSlugs, now: site.now,
  });
  const byKind: Record<string, number> = {};
  for (const w of r.warnings) {
    const k = ruleOf(w);
    byKind[k] = (byKind[k] ?? 0) + 1;
  }
  const dated = [str(f.data.updated), str(f.data.date)].find((d) => ISO_DAY.test(d)) ?? null;
  return {
    key: t.key,
    slug: t.slug,
    title: str(f.data.title) || t.row.title || t.slug,
    kind: t.kind,
    errors: r.errors.length,
    warnings: r.warnings.length,
    byKind,
    words: textStats(f.body).words,
    updated: t.kind === 'draft' && typeof t.row.updatedAt === 'number' ? dayOfMs(t.row.updatedAt) : dated,
    cover: { image: str(f.data.image) || null, alt: !!str(f.data.imageAlt), credit: !!str(f.data.imageCredit) },
  };
}

function failedRow(t: QualityTarget, why: string): QualityRow {
  return { key: t.key, slug: t.slug, title: t.row.title || t.slug, kind: t.kind, errors: 0, warnings: 0, byKind: {}, words: 0, updated: null, failed: why };
}

export interface RunOptions {
  /** The site's head commit (GET /v1/site headOid): a published post checked at this head is not fetched again. */
  head?: string | null;
  signal?: AbortSignal;
  /** Gives the page a turn after every post (0 in tests). */
  yieldEvery?: number;
  /** Only these lines (Retry); the others' slugs still count as taken. */
  only?: ReadonlySet<string>;
}

const turn = () => new Promise<void>((r) => setTimeout(r, 0));

/** Checks every line of `rows` this person may see, 4 at a time; `onRow` gets each line as it is ready (from the cache
 * or fetched). Resolves when every started post has ended (after Stop: the ones already running). */
export async function runQuality(
  rows: PostRow[],
  m: Me | null,
  fetchOne: (t: QualityTarget) => Promise<Fetched>,
  cache: QualityCache,
  site: QualitySite,
  onRow: (r: QualityRow) => void,
  opts: RunOptions = {},
): Promise<void> {
  const all = targetsFor(rows, m);
  const queue = opts.only ? all.filter((t) => opts.only!.has(t.key)) : all;
  const slugs = rows.map((r) => r.slug).filter(Boolean);
  const head = opts.head ?? null;
  const pause = opts.yieldEvery ?? 1;
  let next = 0;

  async function one(t: QualityTarget) {
    const stamp = t.kind === 'draft' ? String(t.row.updatedAt ?? '') : '';
    const hit = cache.get(t.key);
    if (hit && head && hit.head === head && hit.stamp === stamp) {
      onRow(hit.row);
      return;
    }
    let f: Fetched;
    try {
      f = await fetchOne(t);
    } catch (e) {
      onRow(failedRow(t, e instanceof Error && e.message ? e.message : 'failed'));
      return;
    }
    const others = slugs.filter((s) => s !== t.slug);
    let line: QualityRow;
    try {
      line = checkOne(t, f, site, others);
    } catch {
      onRow(failedRow(t, 'check_failed'));
      return;
    }
    if (head) cache.set(t.key, { head, stamp, version: t.kind === 'live' ? f.blob : f.rev != null ? String(f.rev) : null, row: line });
    onRow(line);
  }

  async function worker() {
    while (next < queue.length) {
      if (opts.signal?.aborted) return;
      const t = queue[next++];
      await one(t);
      if (pause) await turn();
    }
  }
  await Promise.all(Array.from({ length: Math.min(QUALITY_PARALLEL, queue.length) }, worker));
}

/** The figures of the published posts in a report: lines that loaded, their warnings and errors, posts with errors,
 * and the lines that could not be loaded. */
export function liveTotals(rows: QualityRow[]): { posts: number; warnings: number; errors: number; withErrors: number; failed: number } {
  const live = rows.filter((r) => r.kind === 'live');
  const ok = live.filter((r) => !r.failed);
  return {
    posts: ok.length,
    warnings: ok.reduce((n, r) => n + r.warnings, 0),
    errors: ok.reduce((n, r) => n + r.errors, 0),
    withErrors: ok.filter((r) => r.errors > 0).length,
    failed: live.length - ok.length,
  };
}

/** Plain words for the checks a warning comes from (the table's "Top warnings" column). */
export const KIND_LABEL: Record<string, string> = {
  'excerpt-long': 'Long excerpt',
  'words-few': 'Too few words',
  'words-many': 'Very long',
  grade: 'Hard to read',
  'sentence-length': 'Long sentences',
  'ai-phrases': 'AI-sounding phrases',
  'em-dashes': 'Em dashes',
  sources: 'No sources section',
  'external-links': 'No source links',
  'absolute-links': 'Full site links',
  'alt-missing': 'Missing alt text',
  'alt-long': 'Long alt text',
  'cover-alt': 'No cover alt text',
  percentages: 'Many percentages',
  'story-claims': 'Story or study claims',
  income: 'Income wording',
  'old-version': 'Old version mentioned',
  h2: 'No headings',
  'long-paragraphs': 'Long paragraphs',
  'guide-questions': 'No Common questions',
  'guide-next': 'No What to do next',
  'guide-excerpt': 'Excerpt length',
  'guide-tags': 'Tag count',
  'guide-words': 'Word count',
  'date-future': 'Date in the future',
  excerpt: 'No excerpt',
  image: 'No cover',
  'image-file': 'Cover file missing',
  'hero-alt': 'No hero alt text',
  'email-alt': 'No email picture alt text',
};

/** The most frequent warning kinds of a line, at most `n`, in plain words. */
export function topKinds(r: QualityRow, n = 2): string[] {
  return Object.entries(r.byKind)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([k]) => KIND_LABEL[k] ?? (k.startsWith('?') ? k.slice(1) : k));
}
