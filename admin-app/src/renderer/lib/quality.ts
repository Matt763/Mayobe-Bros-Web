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
// Work: 4 posts at a time, the page given a turn between posts (never one long task), stoppable; a busy server is
// asked once more after a short wait. Each result is kept for this session (sessionStorage `mb-admin-quality`, per
// person, written at most once a second and at the end): a published post by its file's blob id (GET /v1/posts sends
// it), a draft by its id and rev, both together with the site facts the checks read (the categories, and which of the
// pictures the post names exist); a later run reads only what changed, so a publish of one post re-reads that post
// only. A post that could not be loaded is never kept.
import { runChecks, ruleOf } from './checks';
import { textStats } from './textstats';
import { isGeneratedSeries } from './calendar';
import { withPublishDates, type PostRow } from './posts';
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
  /** The site's head commit when it was checked (used only when the list sent no blob id: an older server). */
  head: string;
  /** A draft's rev (or last save when the list sent no rev); '' for a published post. */
  stamp: string;
  /** A published post's blob id, a draft's rev. */
  version: string | null;
  /** A short hash of the categories the checks read. */
  facts: string;
  /** The pictures in assets/posts the post names, and whether each existed. */
  assets: Record<string, boolean>;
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
  /** Writes the stored copy now (a run's end, Stop); otherwise it is written at most once a second. */
  flush(): void;
  clear(): void;
}

export const SAVE_EVERY_MS = 1000;

/** The cache of one person (a stored copy of another person's is ignored and replaced). */
/** `site`: lib/sites.ts siteKey ('' for the first website, whose key is the one from before there were several). Each
 * website's report is kept under its own key and says which website it is of, so one is never shown or reused for another. */
export function createQualityCache(store: KeyStore | undefined, userId: number, site = ''): QualityCache {
  const key = site ? `${QUALITY_KEY}@${site}` : QUALITY_KEY;
  let entries: Record<string, Entry> = {};
  let meta: ReportMeta | null = null;
  try {
    const raw = store?.getItem(key);
    const v = raw ? JSON.parse(raw) : null;
    if (v && v.user === userId && (v.site ?? '') === site && v.entries && typeof v.entries === 'object') {
      entries = v.entries;
      meta = v.meta && typeof v.meta.at === 'number' && Array.isArray(v.meta.rows) ? { at: v.meta.at, complete: v.meta.complete === true, rows: v.meta.rows } : null;
    }
  } catch {
    entries = {};
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    try {
      store?.setItem(key, JSON.stringify(site ? { user: userId, site, meta, entries } : { user: userId, meta, entries }));
    } catch {
      /* storage full or off: the report still shows, the next run reads everything again */
    }
  };
  return {
    get: (k) => (Object.prototype.hasOwnProperty.call(entries, k) ? entries[k] : undefined),
    set(k, e) {
      entries[k] = e;
      timer ??= setTimeout(save, SAVE_EVERY_MS);
    },
    meta: () => meta,
    setMeta(m) {
      meta = m;
      save();
    },
    flush: save,
    clear() {
      if (timer) clearTimeout(timer);
      timer = null;
      entries = {};
      meta = null;
      try {
        store?.removeItem(key);
      } catch {
        /* nothing kept */
      }
    },
  };
}

/** Sign-out: every website's kept report goes (the first one's key and each `mb-admin-quality@<site>`). */
export function clearQualityStore(store: { length: number; key(i: number): string | null; removeItem(k: string): void } | undefined): void {
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k && (k === QUALITY_KEY || k.startsWith(`${QUALITY_KEY}@`))) keys.push(k);
    }
    for (const k of keys) store.removeItem(k);
  } catch {
    /* storage off: nothing was kept */
  }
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
  // a draft is checked with the dates the server will give it; a published post as it is
  const checked = t.kind === 'draft' ? withPublishDates(f.data, t.row.status === 'draft' ? null : t.row, site.now) : f.data;
  const r = runChecks(checked, f.body, {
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
  /** The site's head commit (GET /v1/site headOid): only for rows the list sent without a blob id (an older server). */
  head?: string | null;
  signal?: AbortSignal;
  /** Gives the page a turn after every post (0 in tests). */
  yieldEvery?: number;
  /** Only these lines (Retry); the others' slugs still count as taken. */
  only?: ReadonlySet<string>;
  /** The wait before asking a busy server once more (ms; 0 in tests). */
  retryWait?: number;
}

const turn = () => new Promise<void>((r) => setTimeout(r, 0));
export const RETRY_WAIT_MS = 1500;
/** Waits `ms`, or less when `signal` aborts first (Stop ends the wait before a retry at once). */
function pauseFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}
/** Answers that mean "this post is not there or not yours": asking again cannot help. */
// site_changed: the person works on another website now (main refuses the call): the run is over, never "once more"
const FINAL = new Set(['not_found', 'bad_answer', 'forbidden', 'unauthorized', 'session_expired', 'bad_arguments', 'site_changed']);

/** A short stable hash (FNV-1a) of a text: the categories the checks read. */
function hashOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/** The pictures in assets/posts a post names (front matter and body), each with whether it exists. */
function picturesOf(f: Fetched, have: ReadonlySet<string>): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const text = `${JSON.stringify(f.data)}\n${f.body}`;
  for (const m of text.matchAll(/assets\/posts\/([^\s"'()<>\]\\]+)/g)) out[m[1]] = have.has(m[1]);
  return out;
}
const samePictures = (a: Record<string, boolean>, have: ReadonlySet<string>) => Object.entries(a).every(([n, was]) => have.has(n) === was);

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
  const wait = opts.retryWait ?? RETRY_WAIT_MS;
  const facts = hashOf(JSON.stringify(site.categories ?? []));
  const have = new Set(site.assetNames);
  let next = 0;

  const why = (e: unknown) => (e instanceof Error && e.message ? e.message : 'failed');
  async function fetchWithRetry(t: QualityTarget): Promise<Fetched> {
    try {
      return await fetchOne(t);
    } catch (e) {
      if (FINAL.has(why(e)) || opts.signal?.aborted) throw e;
      if (wait) await pauseFor(wait, opts.signal);
      if (opts.signal?.aborted) throw e; // Stop during the wait: no second ask
      return fetchOne(t);
    }
  }

  async function one(t: QualityTarget) {
    const stamp = t.kind === 'draft' ? String(t.row.rev ?? t.row.updatedAt ?? '') : '';
    const hit = cache.get(t.key);
    const sameFile = t.kind === 'live' ? (t.row.blob ? hit?.version === t.row.blob : !!head && hit?.head === head) : hit?.stamp === stamp;
    if (hit && sameFile && hit.facts === facts && samePictures(hit.assets ?? {}, have)) {
      onRow(hit.row);
      return;
    }
    let f: Fetched;
    try {
      f = await fetchWithRetry(t);
    } catch (e) {
      onRow(failedRow(t, why(e)));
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
    const version = t.kind === 'live' ? t.row.blob ?? f.blob : f.rev != null ? String(f.rev) : null;
    if (t.kind === 'draft' || t.row.blob || head) cache.set(t.key, { head: head ?? '', stamp, version, facts, assets: picturesOf(f, have), row: line });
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

/** Each published post's cover problems in words (AdSense readiness's covers line and the table's Cover column): no
 * cover, no alt text, no credit, a cover another post also uses. Posts with none are absent; drafts and failed rows
 * are left out. */
export function coverIssues(rows: QualityRow[]): Map<string, string[]> {
  const ok = rows.filter((r) => r.kind === 'live' && !r.failed);
  const uses = new Map<string, number>();
  for (const r of ok) if (r.cover?.image) uses.set(r.cover.image, (uses.get(r.cover.image) ?? 0) + 1);
  const out = new Map<string, string[]>();
  for (const r of ok) {
    const c = r.cover;
    const words = !c?.image
      ? ['No cover']
      : [!c.alt && 'No alt text', !c.credit && 'No credit', (uses.get(c.image) ?? 0) > 1 && 'Shared cover'].filter((w): w is string => !!w);
    if (words.length) out.set(r.key ?? `live:${r.slug}`, words);
  }
  return out;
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
