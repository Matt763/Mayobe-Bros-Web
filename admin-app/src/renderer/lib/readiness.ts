// The AdSense readiness checklist (spec 5.7): every line computed from real facts, never assumed. The site's files come
// from GET /v1/readiness (owner and admin; cms-worker/src/readiness.js), the posts from this session's quality report
// (lib/quality.ts). A line that cannot be computed yet says "Not known" (state unknown) and why; the summary never says
// "Ready" while any line fails or is unknown. Pure, so every rule is unit tested with a passing and a failing fixture.
import type { Page } from './pages';
import { coverIssues, type QualityRow } from './quality';
import { longDay } from '../charts/scale';
import { formatNumber } from './format';

export const SITE = 'https://mayobebros.com';

export interface ReadinessFacts {
  config: { showEmptyTopics: boolean; autoAds: boolean; adsApproved: boolean | null };
  policyPages: { slug: string; exists: boolean; inFooter: boolean }[];
  adsTxt: boolean;
  authors: { name: string; bio: boolean; photo: boolean }[];
}

/** GET /v1/stats/indexing, as the checklist reads it: Google's last inspections of the articles (Search Console). */
export interface IndexingFacts {
  connected: boolean;
  articles: number | null;
  inspected: number | null;
  indexed: number | null;
  /** ISO times: the oldest and the newest inspection counted. */
  checkedFrom: string | null;
  checkedTo: string | null;
}

export type ReadyState = 'pass' | 'fail' | 'unknown';

export interface ReadyLine {
  id: string;
  text: string;
  state: ReadyState;
  detail: string;
  /** Where to fix it: a screen of the app, or a page of the site (`href`, opened in the browser). */
  fix?: Page | 'site';
  href?: string;
  /** The quality report opened showing only these lines (covers: the posts with a cover problem). */
  filter?: 'covers';
}

export const READY_IDS = ['empty-topics', 'ads-off', 'policies', 'no-errors', 'warnings', 'covers', 'authors', 'ads-txt', 'search-console'] as const;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The route's answer, or null when it does not have the documented shape. */
export function asFacts(v: unknown): ReadinessFacts | null {
  if (!isObj(v) || !isObj(v.config) || !Array.isArray(v.policyPages) || typeof v.adsTxt !== 'boolean' || !Array.isArray(v.authors)) return null;
  const c = v.config;
  if (typeof c.showEmptyTopics !== 'boolean' || typeof c.autoAds !== 'boolean') return null;
  return {
    config: { showEmptyTopics: c.showEmptyTopics, autoAds: c.autoAds, adsApproved: typeof c.adsApproved === 'boolean' ? c.adsApproved : null },
    policyPages: v.policyPages.filter(isObj).filter((p) => typeof p.slug === 'string').map((p) => ({ slug: p.slug as string, exists: p.exists === true, inFooter: p.inFooter === true })),
    adsTxt: v.adsTxt,
    authors: v.authors.filter(isObj).map((a) => ({ name: typeof a.name === 'string' ? a.name : '', bio: a.bio === true, photo: a.photo === true })),
  };
}

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
const iso = (v: unknown): string | null => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);

/** The indexing route's answer, or null when it does not have the documented shape (a counts that is not a whole
 * number, a negative one or a text becomes null: "not known", never 0). */
export function asIndexing(v: unknown): IndexingFacts | null {
  if (!isObj(v) || typeof v.connected !== 'boolean') return null;
  if (!v.connected) return { connected: false, articles: null, inspected: null, indexed: null, checkedFrom: null, checkedTo: null };
  return { connected: true, articles: count(v.articles), inspected: count(v.inspected), indexed: count(v.indexed), checkedFrom: iso(v.checkedFrom), checkedTo: iso(v.checkedTo) };
}

/** The line passes at 90% of the inspected articles indexed (integer maths below), and the oldest inspection may be this old. */
export const INSPECTION_MAX_AGE_DAYS = 8;
const dayOf = (t: string) => (Number.isFinite(Date.parse(t)) ? longDay(new Date(t).toISOString().slice(0, 10)) : '');

const NOT_CONNECTED = 'Search Console is not connected. The owner sets it up on the server.';

/** The "Indexed articles" line: Google's own verdict (URL Inspection) of the articles, checked a few at a time. */
function indexedLine(ix: IndexingFacts | null | undefined, now: number): ReadyLine {
  const id = 'search-console';
  const text = 'Indexed articles';
  if (!ix) return { id, text, state: 'unknown', detail: 'The indexing figures could not be read. Check the connection and try again.' };
  if (!ix.connected) return { id, text, state: 'unknown', detail: NOT_CONNECTED };
  const { articles, inspected, indexed } = ix;
  if (articles === null || inspected === null || indexed === null || inspected === 0 || articles === 0) {
    return { id, text, state: 'unknown', detail: 'No article has been checked yet. Google is asked about a few articles a day.' };
  }
  const [d1, d2] = [dayOf(ix.checkedFrom ?? ''), dayOf(ix.checkedTo ?? '')];
  const dates = d1 && d2 ? `Checked between ${d1} and ${d2}.` : '';
  const pct = Math.round((indexed / inspected) * 100);
  const facts = `${formatNumber(indexed)} of ${formatNumber(inspected)} checked articles are indexed (${pct}%).`;
  const from = ix.checkedFrom ? Date.parse(ix.checkedFrom) : NaN;
  if (!Number.isFinite(from)) return { id, text, state: 'unknown', detail: `${facts} The date of the oldest check is not known.` };
  if (now - from > INSPECTION_MAX_AGE_DAYS * 86_400_000) {
    return { id, text, state: 'unknown', detail: `${facts} ${dates} The oldest check is more than ${INSPECTION_MAX_AGE_DAYS} days old, so this is not counted.` };
  }
  // most of the articles must have been asked about, or a few lucky ones would decide the line (integer maths: no rounding at the edge)
  if (inspected * 10 < articles * 9) {
    return { id, text, state: 'unknown', detail: `Only ${formatNumber(inspected)} of ${formatNumber(articles)} articles have been checked so far. This line judges once at least 90% of the articles have been checked. ${facts} ${dates}` };
  }
  if (indexed * 10 >= inspected * 9) return { id, text, state: 'pass', detail: `${facts} The bar is 90% indexed. ${dates}` };
  return { id, text, state: 'fail', detail: `${facts} The bar is 90% indexed. ${dates} Google says it has not indexed the rest. Fix the pages Search Console lists, then wait for the next check.` };
}

const n = (k: number, one: string, many: string) => `${k.toLocaleString('en')} ${k === 1 ? one : many}`;
const NO_FACTS = 'The site files could not be read. Check the connection and try again.';
const NO_REPORT = 'Run the quality report to check this.';

/** The checklist, in READY_IDS order. `facts`: null when the route failed. `quality`: null until a report ran. */
export function readinessLines(facts: ReadinessFacts | null, quality: QualityRow[] | null, indexing: IndexingFacts | null | undefined = undefined, now: number = Date.now()): ReadyLine[] {
  const lines: ReadyLine[] = [];
  const unknownFact = (id: string, text: string): ReadyLine => ({ id, text, state: 'unknown', detail: NO_FACTS });

  // 1. empty topics hidden
  const empty = 'Empty categories and labels are hidden';
  if (!facts) lines.push(unknownFact('empty-topics', empty));
  else if (!facts.config.showEmptyTopics) lines.push({ id: 'empty-topics', text: empty, state: 'pass', detail: 'showEmptyTopics is false in site.config.json.' });
  else lines.push({ id: 'empty-topics', text: empty, state: 'fail', detail: 'showEmptyTopics is on, so pages with no articles yet are shown. Set it to false in site.config.json, rebuild and publish.' });

  // 2. ads off until approval
  const ads = 'Ads stay off until AdSense approves the site';
  if (!facts) lines.push(unknownFact('ads-off', ads));
  else if (!facts.config.autoAds) lines.push({ id: 'ads-off', text: ads, state: 'pass', detail: 'adsense.autoAds is false in site.config.json.' });
  else if (facts.config.adsApproved === true) lines.push({ id: 'ads-off', text: ads, state: 'pass', detail: 'Ads are on, and the approval is recorded in site.config.json.' });
  else lines.push({ id: 'ads-off', text: ads, state: 'fail', detail: 'adsense.autoAds is on, and no approval is recorded. Turn it off until AdSense approves the site.' });

  // 3. policy pages exist and the footer lists them
  const pol = 'Every policy page exists and is in the footer';
  if (!facts) lines.push(unknownFact('policies', pol));
  else {
    const missing = facts.policyPages.filter((p) => !p.exists);
    const offFooter = facts.policyPages.filter((p) => p.exists && !p.inFooter);
    if (!facts.policyPages.length) lines.push({ id: 'policies', text: pol, state: 'unknown', detail: NO_FACTS });
    else if (!missing.length && !offFooter.length) lines.push({ id: 'policies', text: pol, state: 'pass', detail: `${n(facts.policyPages.length, 'page', 'pages')} found, all in the footer.` });
    else {
      const parts: string[] = [];
      if (missing.length) parts.push(`Missing: ${missing.map((p) => p.slug).join(', ')}.`);
      if (offFooter.length) parts.push(`Not in the footer: ${offFooter.map((p) => p.slug).join(', ')}.`);
      // a missing page cannot be opened: the home page shows the footer; otherwise the first page left out of it
      const href = missing.length ? `${SITE}/` : `${SITE}/${offFooter[0].slug}/`;
      lines.push({ id: 'policies', text: pol, state: 'fail', detail: parts.join(' '), fix: 'site', href });
    }
  }

  // 4 to 6: from the quality report (published posts only; drafts are not on the site)
  const live = quality ? quality.filter((r) => r.kind === 'live') : null;
  const ok = live ? live.filter((r) => !r.failed) : [];
  const failedNote = live && live.length > ok.length ? `${n(live.length - ok.length, 'post', 'posts')} could not be loaded. Retry them in the quality report.` : '';

  const errText = 'No published post has build errors';
  const withErrors = ok.filter((r) => r.errors > 0);
  if (!live) lines.push({ id: 'no-errors', text: errText, state: 'unknown', detail: NO_REPORT, fix: 'quality' });
  else if (withErrors.length) lines.push({ id: 'no-errors', text: errText, state: 'fail', detail: `${n(withErrors.length, 'published post has', 'published posts have')} errors.`, fix: 'quality' });
  else if (failedNote) lines.push({ id: 'no-errors', text: errText, state: 'unknown', detail: failedNote, fix: 'quality' });
  else lines.push({ id: 'no-errors', text: errText, state: 'pass', detail: `${n(ok.length, 'published post', 'published posts')} checked, none with errors.`, fix: 'quality' });

  const warnText = 'No warnings on published posts';
  const warnings = ok.reduce((k, r) => k + r.warnings, 0);
  if (!live) lines.push({ id: 'warnings', text: warnText, state: 'unknown', detail: NO_REPORT, fix: 'quality' });
  else if (warnings > 0) lines.push({ id: 'warnings', text: warnText, state: 'fail', detail: `${n(warnings, 'warning', 'warnings')} on ${n(ok.filter((r) => r.warnings > 0).length, 'post', 'posts')}.${failedNote ? ` ${failedNote}` : ''}`, fix: 'quality' });
  else if (failedNote) lines.push({ id: 'warnings', text: warnText, state: 'unknown', detail: failedNote, fix: 'quality' });
  else lines.push({ id: 'warnings', text: warnText, state: 'pass', detail: '0 warnings.', fix: 'quality' });

  const covText = 'Every published post has its own cover, alt text and credit';
  if (!live) lines.push({ id: 'covers', text: covText, state: 'unknown', detail: NO_REPORT, fix: 'quality' });
  else {
    const issues = coverIssues(ok);
    const bad = [...issues.keys()];
    const count = (w: string) => [...issues.values()].filter((ws) => ws.includes(w)).length;
    const facts2 = ([['No cover', 'no cover'], ['No alt text', 'no alt text'], ['No credit', 'no credit'], ['Shared cover', 'a shared cover']] as const)
      .map(([w, say]) => [count(w), say] as const)
      .filter(([k]) => k > 0)
      .map(([k, say]) => `${k} with ${say}`);
    if (bad.length) lines.push({ id: 'covers', text: covText, state: 'fail', detail: `${n(bad.length, 'post', 'posts')} to fix: ${facts2.join(', ')}.`, fix: 'quality', filter: 'covers' });
    else if (failedNote) lines.push({ id: 'covers', text: covText, state: 'unknown', detail: failedNote, fix: 'quality' });
    else lines.push({ id: 'covers', text: covText, state: 'pass', detail: `${n(ok.length, 'published post', 'published posts')} checked.`, fix: 'quality' });
  }

  // 7. authors: a bio each, and a real photo or the site's silhouette (shown when there is no photo)
  const auth = 'Every author has a bio and a photo or the silhouette';
  if (!facts) lines.push(unknownFact('authors', auth));
  else if (!facts.authors.length) lines.push({ id: 'authors', text: auth, state: 'fail', detail: 'No author in site.config.json.', fix: 'profile' });
  else {
    const noBio = facts.authors.filter((a) => !a.bio);
    const photos = facts.authors.filter((a) => a.photo).length;
    const pic = `${photos} with a real photo, ${facts.authors.length - photos} with the silhouette.`;
    if (noBio.length) lines.push({ id: 'authors', text: auth, state: 'fail', detail: `No bio: ${noBio.map((a) => a.name || 'an author without a name').join(', ')}.`, fix: 'profile' });
    else lines.push({ id: 'authors', text: auth, state: 'pass', detail: `${n(facts.authors.length, 'author has', 'authors have')} a bio. ${pic}` });
  }

  // 8. ads.txt
  const txt = 'ads.txt is on the site';
  if (!facts) lines.push(unknownFact('ads-txt', txt));
  else if (facts.adsTxt) lines.push({ id: 'ads-txt', text: txt, state: 'pass', detail: 'ads.txt is in the site files.' });
  else lines.push({ id: 'ads-txt', text: txt, state: 'fail', detail: 'No ads.txt at the root of the site files.', fix: 'site', href: `${SITE}/ads.txt` });

  // 9. Google's own verdict on the articles (Search Console, URL Inspection); never a pass without it
  lines.push(indexedLine(indexing === undefined ? { connected: false, articles: null, inspected: null, indexed: null, checkedFrom: null, checkedTo: null } : indexing, now));
  return lines;
}

/** One sentence for the top of the checklist. Never "Ready" while a line fails or is unknown. */
export function readinessSummary(lines: ReadyLine[]): string {
  const pass = lines.filter((l) => l.state === 'pass').length;
  const ready = lines.length > 0 && pass === lines.length;
  return `${pass} of ${lines.length} checks pass. ${ready ? 'Ready to apply.' : 'Not ready to apply.'}`;
}

/** The approval as the site's config records it. */
export function approvalText(f: ReadinessFacts | null): string {
  if (!f) return 'Not known';
  if (f.config.adsApproved === null) return 'Not recorded';
  return f.config.adsApproved ? 'Recorded as approved' : 'Recorded as not approved';
}
