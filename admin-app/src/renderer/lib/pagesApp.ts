// The texts of the site's pages (Phase E): the answers of GET /v1/pages, GET and PUT /v1/pages/:slug read defensively, the rules
// the editor shows while the person types, and the plain sentences. The rules are the SERVER's own file (cms-worker/src/pages-schema.js,
// reached through the @cms alias), so what the editor flags is what the server and the guard refuse. Pure, so the unit tests run in
// Node. Wording rules apply: no "Sorry", "Please", exclamation marks, or the word "code" in user text.
import type { Fail } from './cms';
import { serverErrorText } from './serverErrors';
import { checkPageBody, tokensOf, splitPage, pagePicturesIn, PAGES as SERVER_PAGES, PAGE_SLUGS, TIER_ROLES, REASON_MIN, BODY_MAX_BYTES } from '@cms/pages-schema.js';

/** The server's registry, typed by slug. */
export const PAGES = SERVER_PAGES as Readonly<Record<string, { tier: 'legal' | 'company' | 'status'; why?: string }>>;
export { checkPageBody, splitPage, pagePicturesIn, PAGE_SLUGS, TIER_ROLES, REASON_MIN, BODY_MAX_BYTES };

export type Tier = 'legal' | 'company' | 'status';
export interface PageRow {
  slug: string;
  title: string;
  kind: string;
  tier: Tier;
  canEdit: boolean;
  why?: string;
  rev: string;
}
export interface PageView {
  slug: string;
  title: string;
  tier: Tier;
  canEdit: boolean;
  why?: string;
  head: string;
  body: string;
  rev: string;
}

export const PAGES_TEXT = Object.freeze({
  title: 'Pages',
  subtitle: 'Change the words on the site\'s own pages. A save goes live the way a post does.',
  groups: { legal: 'Legal pages', company: 'Company pages', status: 'Made by the site' } as Record<Tier, string>,
  groupNotes: {
    legal: 'Only the owner changes these. A change needs a reason and a look at what changes.',
    company: 'The owner and admins change these.',
    status: 'These pages change themselves from the link in an email, so they are changed in the site\'s files, not here.',
  } as Record<Tier, string>,
  loadFailed: 'The pages could not be loaded.',
  retry: 'Try again',
  open: 'Open',
  view: 'Read',
  back: 'All pages',
  readOnly: 'You can read this page, but only the owner can change it.',
  noChanges: 'No changes yet',
  changes: (n: number) => `${n} line${n === 1 ? '' : 's'} changed`,
  publish: 'Publish this page',
  publishing: 'Publishing…',
  checksOk: 'The text passes every check.',
  checksBad: (n: number) => `${n} thing${n === 1 ? '' : 's'} to fix before this page can be published`,
  tokenHelp: 'Words in {{double braces}} are filled in by the site (the contact form, the email addresses, parts that show only while a feature is on). They stay as they are; they can be moved.',
  conflict: 'This page changed on the website after you opened it.',
  useLive: 'Load the new version',
  putBack: 'Put my text back',
  unchanged: 'Nothing changed. The website already has this text.',
  reasonLabel: 'Why are you changing this page?',
  reasonHint: (min: number) => `At least ${min} characters. It is kept with the change.`,
  confirmRead: 'I have read what changes',
  confirmTitle: (title: string) => `Publish ${title}`,
  confirmLegal: 'This is a policy page. Read the lines that change, say why, then publish.',
  confirmCompany: 'These lines change on the live page.',
  pictureAdd: 'Add a picture',
  pictureAlt: 'Describe what the picture shows',
  pictureNeedAlt: 'Alt text is required.',
  pictureShape: 'The picture must be wider than it is tall, like a banner.',
  pictureLimit: 'A page can take two new pictures in one save.',
  preview: 'Preview',
  edit: 'Text',
});

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const TIERS = new Set(['legal', 'company', 'status']);

export function asPageList(v: unknown): PageRow[] | null {
  if (!isObj(v) || !Array.isArray(v.pages)) return null;
  const out: PageRow[] = [];
  for (const p of v.pages) {
    if (!isObj(p) || typeof p.slug !== 'string' || typeof p.title !== 'string' || typeof p.tier !== 'string' || !TIERS.has(p.tier) || typeof p.rev !== 'string') return null;
    out.push({ slug: p.slug, title: p.title, kind: typeof p.kind === 'string' ? p.kind : '', tier: p.tier as Tier, canEdit: p.canEdit === true, why: typeof p.why === 'string' ? p.why : undefined, rev: p.rev });
  }
  return out;
}

export function asPage(v: unknown): PageView | null {
  if (!isObj(v) || typeof v.slug !== 'string' || typeof v.body !== 'string' || typeof v.head !== 'string' || typeof v.rev !== 'string') return null;
  if (typeof v.tier !== 'string' || !TIERS.has(v.tier)) return null;
  return { slug: v.slug, title: typeof v.title === 'string' ? v.title : v.slug, tier: v.tier as Tier, canEdit: v.canEdit === true, why: typeof v.why === 'string' ? v.why : undefined, head: v.head, body: v.body, rev: v.rev };
}

export const groupPages = (rows: readonly PageRow[]): Array<{ tier: Tier; rows: PageRow[] }> =>
  (['legal', 'company', 'status'] as const).map((tier) => ({ tier, rows: rows.filter((r) => r.tier === tier) })).filter((g) => g.rows.length > 0);

export type PageFailure =
  | { kind: 'conflict'; message: string; live: { body: string; rev: string } }
  | { kind: 'invalid'; message: string; errors: string[] }
  | { kind: 'reason'; message: string }
  | { kind: 'other'; message: string };

export function pageFailure(r: Fail): PageFailure {
  if (r.status === 409 && r.error === 'live_changed' && isObj(r.live) && typeof r.live.body === 'string' && typeof r.live.rev === 'string') {
    return { kind: 'conflict', message: PAGES_TEXT.conflict, live: { body: r.live.body, rev: r.live.rev } };
  }
  if (r.status === 422 && r.error === 'invalid' && Array.isArray(r.errors)) {
    const errors = r.errors.filter((e): e is string => typeof e === 'string');
    return { kind: 'invalid', message: 'The text cannot be published as it is.', errors };
  }
  if (r.status === 422 && r.error === 'reason_needed') return { kind: 'reason', message: `Write why you are changing this page (at least ${REASON_MIN} characters).` };
  if (r.status === 422 && r.error === 'picture_invalid') return { kind: 'other', message: typeof r.message === 'string' ? r.message : 'A picture cannot be used.' };
  if (r.status === 409 && r.error === 'picture_in_use') return { kind: 'other', message: 'A different picture already has that name. Add the picture again.' };
  if (r.status === 403 && r.error === 'not_editable') return { kind: 'other', message: 'This page is made by the site and cannot be changed here.' };
  if (r.status === 403) return { kind: 'other', message: 'Your role cannot change this page.' };
  if (r.error === 'try_again') return { kind: 'other', message: 'The site changed while saving. Press publish again.' };
  if (r.error === 'catalog_unavailable' || r.status === 503) return { kind: 'other', message: 'The website could not be reached. Nothing was changed. Try again in a minute.' };
  if (r.status === 422 && r.error === 'blocked') return { kind: 'other', message: 'This change cannot be published from the app.' };
  return { kind: 'other', message: serverErrorText(r) ?? 'The page could not be published.' };
}

// ---------- the rules, while typing ----------

export type Check = { rule: string; message: string };
/** The server's rules against the live body: [] when the draft can be published. */
export function pageChecks(liveBody: string, draft: string): Check[] {
  return (checkPageBody(liveBody, draft).errors as Check[]).slice();
}

const TOKEN = /\{\{[^{}\n]{1,60}\}\}/g;
type Span = { token: string; start: number; end: number };
export function tokenSpans(text: string): Span[] {
  return [...text.matchAll(TOKEN)].map((m) => ({ token: m[0], start: m.index!, end: m.index! + m[0].length }));
}
const tally = (list: readonly string[]) => {
  const m = new Map<string, number>();
  for (const t of list) m.set(t, (m.get(t) ?? 0) + 1);
  return m;
};

/** Is this edit one the editor refuses? `prev` and `next` are the text before and after one input; `original` is the live body.
 *  Refused (and the reason names the token): a change inside a {{token}} that does not take the whole token away, and a token the
 *  live page does not have (or one more copy than it has). Taking a whole token away is allowed for now (it can be pasted back
 *  somewhere else); the checks keep Publish off until it is back. */
export function lockedEdit(prev: string, next: string, original: string): string {
  if (prev === next) return '';
  let p = 0;
  while (p < prev.length && p < next.length && prev[p] === next[p]) p++;
  let s = 0;
  while (s < prev.length - p && s < next.length - p && prev[prev.length - 1 - s] === next[next.length - 1 - s]) s++;
  const cutFrom = p;
  const cutTo = prev.length - s;
  for (const t of tokenSpans(prev)) {
    const touched = t.start < cutTo && t.end > cutFrom; // the removed part overlaps the token
    if (!touched) continue;
    const whole = cutFrom <= t.start && cutTo >= t.end; // the token goes away entirely
    if (!whole) return `${t.token} is filled in by the site and cannot be edited. Move or remove the whole token instead.`;
  }
  // a typed change beside a token must not glue onto it: the tokens after the edit are the ones before, or fewer
  const had = tally(tokenSpans(original).map((t) => t.token));
  const now = tally(tokenSpans(next).map((t) => t.token));
  for (const [t, k] of now) if (k > (had.get(t) ?? 0)) return `${t} is not a token this page can have.`;
  return '';
}

/** Tokens the draft no longer holds in full, for the "put it back" line: ["{{email:general}}", ...]. */
export function missingTokens(original: string, draft: string): string[] {
  const had = tally(tokensOf(original).tokens as string[]);
  const now = tally(tokensOf(draft).tokens as string[]);
  const out: string[] = [];
  for (const [t, k] of had) if ((now.get(t) ?? 0) < k) out.push(t);
  return out;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** The text as HTML for the layer behind the text box: every {{token}} wrapped in <mark class="tok">, everything else escaped. */
export function highlightHtml(text: string): string {
  let out = '';
  let at = 0;
  for (const t of tokenSpans(text)) {
    out += esc(text.slice(at, t.start)) + `<mark class="tok">${esc(t.token)}</mark>`;
    at = t.end;
  }
  out += esc(text.slice(at));
  return out.endsWith('\n') ? `${out} ` : out; // a last empty line keeps its height
}

/** How many lines differ between the live body and the draft (a changed line counts once). */
export function changedLineCount(live: string, draft: string): number {
  if (live === draft) return 0;
  const a = live.split('\n');
  const b = draft.split('\n');
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return Math.max(a.length - p - s, b.length - p - s);
}

export const reasonLength = (s: string): number => [...s.replace(/\s+/g, ' ').trim()].length;

/** The name of a new page picture: <page>-<8 hex of its bytes>, so a changed picture never reuses a name. */
export async function pageImageName(slug: string, bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  const hex = [...d.slice(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${slug}-${hex}.webp`;
}

/** The markup written into the text for a new picture. The alt text is escaped. */
export function pageImageHtml(name: string, alt: string, width: number, height: number): string {
  const a = alt.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<p><img src="/assets/img/pages/${name}" alt="${a}" width="${width}" height="${height}" loading="lazy"></p>\n`;
}
