// The app's one quality report (lib/quality.ts) wired to the CMS server: the shared post list, GET /v1/site for the
// checks' facts and the head commit, GET /v1/posts/:slug for a published post (its published text only) and
// GET /v1/drafts/:id for a draft. The report lives here, not in the screen, so it keeps running while the person opens
// another page, and the Dashboard and AdSense readiness read the finished one. Kept for the session per person
// (sessionStorage, lib/quality.ts); sign-out ends a run and forgets it (the subscription to `me` at the end).
// The report is of ONE website: a change of website ends a run at once and empties what is shown (ofOneSite, at the end); each
// website's finished report is kept under its own key, and a run asks only through the bridge of the website it started on.
import { writable, get } from 'svelte/store';
import { safe, siteCms, type CmsBridge } from './cms';
import { me } from './stores';
import { ofOneSite, siteNow, siteKey } from './sites';
import { posts, postRows } from './postsStore';
import { asSite, asDraft } from './posts';
import { runQuality, targetsFor, createQualityCache, clearQualityStore, type QualityRow, type QualityTarget, type Fetched, type QualityCache } from './quality';

export type QualityStatus = 'idle' | 'running' | 'done' | 'stopped' | 'error';

export interface QualityState {
  status: QualityStatus;
  done: number;
  total: number;
  /** In list order (the order of the post list). */
  rows: QualityRow[];
  /** When the shown report ended (ms). */
  at: number | null;
  /** Why the run could not start. */
  error: string;
  /** No post has come back for SLOW_MS while running: the screen says GitHub is answering slowly. */
  slow: boolean;
}

/** How long without a finished post before the report says it is slow. */
export const SLOW_MS = 8000;
const EMPTY: QualityState = { status: 'idle', done: 0, total: 0, rows: [], at: null, error: '', slow: false };
export const quality = writable<QualityState>(EMPTY);
/** What the table shows: every line, or only the published posts with a cover problem (AdSense readiness opens it so). */
export const qualityView = writable<'all' | 'covers'>('all');

let ctl: AbortController | null = null;
let gen = 0;
let cacheFor: { user: number; site: string; cache: QualityCache } | null = null;

function store(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

function cache(): QualityCache | null {
  const id = get(me)?.id;
  if (id == null) return null;
  const site = siteKey(siteNow()?.id);
  if (!cacheFor || cacheFor.user !== id || cacheFor.site !== site) cacheFor = { user: id, site, cache: createQualityCache(store(), id, site) };
  return cacheFor.cache;
}

/** Shows this session's last report (after a reload) when nothing is shown yet. */
export function hydrateQuality(): void {
  if (get(quality).status !== 'idle') return;
  const m = cache()?.meta();
  if (m) quality.set({ status: m.complete ? 'done' : 'stopped', done: m.rows.length, total: m.rows.length, rows: m.rows, at: m.at, error: '', slow: false });
}

async function fetchOne(cms: CmsBridge, t: QualityTarget): Promise<Fetched> {
  if (t.kind === 'live') {
    const r = await safe(() => cms.call('posts.get', { slug: t.slug }));
    if (!r.ok) throw new Error(r.error || 'failed');
    const live = (r.data as { live?: { data?: unknown; body?: unknown; oid?: unknown } } | null)?.live;
    if (!live || typeof live.body !== 'string' || !live.data || typeof live.data !== 'object') throw new Error('not_found');
    return { data: live.data as Record<string, unknown>, body: live.body, blob: typeof live.oid === 'string' ? live.oid : null };
  }
  const r = await safe(() => cms.call('drafts.get', { draftId: t.row.draftId }));
  const d = r.ok ? asDraft(r.data) : null;
  if (!d) throw new Error(r.ok ? 'bad_answer' : r.error || 'failed');
  return { data: d.data, body: d.body, blob: null, rev: d.rev, media: d.media.map((x) => x.name) };
}

const keyOf = (r: QualityRow) => r.key ?? `${r.kind}:${r.slug}`;

/** Starts a full report (or, with `only`, checks those lines again: Retry). Ignored while one runs. */
export async function startQuality(only?: ReadonlySet<string>): Promise<void> {
  if (get(quality).status === 'running') return;
  const c = cache();
  const m = get(me);
  if (!c || !m) return;
  const cms = siteCms(); // this run asks the website it starts on, and no other, to its end
  const my = ++gen;
  const ctrl = new AbortController();
  ctl = ctrl;
  const before = get(quality);
  quality.set(only ? { ...before, status: 'running', error: '' } : { ...EMPTY, status: 'running' });

  await posts.load({ force: !only }); // a new report reads the list as it is now
  const s = await safe(() => cms.call('site'));
  if (my !== gen) return;
  const site = s.ok ? asSite(s.data) : null;
  if (!site || get(posts.state) === 'error') {
    // the report shown before stays (a Retry that could not start changes nothing); a first run says why
    const why = 'The site could not be read. Check the connection and try again.';
    quality.set(before.rows.length ? { ...before, error: why } : { ...EMPTY, status: 'error', error: why });
    ctl = null;
    return;
  }
  const rows = get(postRows);
  const targets = targetsFor(rows, m);
  const order = new Map(targets.map((t, i) => [t.key, i]));
  const got = new Map<string, QualityRow>(only ? before.rows.map((r) => [keyOf(r), r]) : []);
  const pending = new Set(only ? [...only].filter((k) => order.has(k)) : targets.map((t) => t.key));
  const total = only ? before.total : targets.length;
  const sorted = () => [...got.values()].sort((a, b) => (order.get(keyOf(a)) ?? 1e9) - (order.get(keyOf(b)) ?? 1e9));
  quality.set({ status: 'running', done: total - pending.size, total, rows: sorted(), at: before.at, error: '', slow: false });

  let lastRow = Date.now();
  const watch = setInterval(() => {
    const slow = Date.now() - lastRow > SLOW_MS;
    if (my === gen && get(quality).slow !== slow) quality.update((q) => ({ ...q, slow }));
  }, 1000);
  try {
    await runQuality(rows, m, (t) => fetchOne(cms, t), c, { categories: site.categories, assetNames: site.assetNames }, (r) => {
      if (my !== gen) return;
      lastRow = Date.now();
      got.set(keyOf(r), r);
      pending.delete(keyOf(r));
      quality.update((q) => ({ ...q, done: total - pending.size, rows: sorted(), slow: false }));
    }, { head: site.headOid || null, signal: ctrl.signal, only });
  } finally {
    clearInterval(watch);
  }
  if (my !== gen) return;
  ctl = null;
  const finalRows = sorted();
  // complete: every line of the list was reached (a Retry keeps the earlier report's answer)
  const complete = !ctrl.signal.aborted && pending.size === 0 && (only ? before.status === 'done' : true);
  const at = Date.now();
  c.setMeta({ at, complete, rows: finalRows });
  quality.set({ status: complete ? 'done' : 'stopped', done: total - pending.size, total, rows: finalRows, at, error: '', slow: false });
}

/** Stop: no new post is started; the ones already loading end, then the report shows what it has. */
export function stopQuality(): void {
  ctl?.abort();
}

/** Checks one failed line again. */
export function retryQuality(key: string): Promise<void> {
  return startQuality(new Set([key]));
}

/** Sign-out (or another person): the run ends and this session's report is forgotten. */
export function resetQuality(): void {
  gen++;
  ctl?.abort();
  ctl = null;
  cacheFor?.cache.clear();
  cacheFor = null;
  clearQualityStore(store()); // the kept report of every website, not only the one that was open
  quality.set(EMPTY);
  qualityView.set('all');
}

/** Another website: the run ends at once and nothing of this report stays on screen. What was finished stays kept for the
 * session under this website's own key, and shows again when the person comes back to it (hydrateQuality). */
function leaveQualitySite(): void {
  gen++;
  ctl?.abort();
  ctl = null;
  cacheFor?.cache.flush();
  cacheFor = null;
  quality.set(EMPTY);
  qualityView.set('all');
}
ofOneSite(leaveQualitySite);

// sign-out empties `me`; another person signing in in the same window never sees this report
me.subscribe((m) => {
  if (!m || (cacheFor && cacheFor.user !== m.id)) resetQuality();
});
