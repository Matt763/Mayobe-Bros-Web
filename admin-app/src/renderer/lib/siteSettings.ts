// Website settings (Phase B): the answers of GET /v1/site/settings and PUT /v1/site/settings/:group, read defensively, the
// field rules the forms show before anything is sent (the server checks again and decides), and the plain sentences.
// Pure, so the unit tests run in Node. Wording rules apply (no "Sorry", "Please", exclamation marks, "code").
import type { Fail } from './cms';
import { serverErrorText } from './serverErrors';

export type GroupName = 'details' | 'contact' | 'home' | 'construction' | 'switches';
export const GROUP_ORDER: readonly GroupName[] = ['details', 'contact', 'home', 'construction', 'switches'];

export interface Group {
  label: string;
  values: Record<string, unknown>;
  rev: string;
  stepUp: boolean;
}
export interface Options {
  posts: { slug: string; title: string }[];
  categories: { slug: string; name: string }[];
  commentsApi: boolean;
}
export interface SiteSettings {
  groups: Partial<Record<GroupName, Group>>;
  options: Options;
}

export const SITE_SETTINGS_TEXT = Object.freeze({
  title: 'Website',
  subtitle: 'What the site says about itself. A save goes live like a post',
  tabs: { details: 'Site details', contact: 'Social and contact', home: 'Home page picks', construction: 'Under construction', switches: 'Newsletter and counter' } as Record<GroupName, string>,
  save: 'Save and publish',
  saving: 'Saving…',
  unchanged: 'Nothing changed. The website already has these values.',
  conflict: 'These settings changed on the website after you opened them. The values below are the live ones.',
  useLive: 'Use the live values',
  loadFailed: 'The settings could not be loaded.',
  retry: 'Try again',
  noChanges: 'No changes yet',
  changes: (n: number) => `${n} change${n === 1 ? '' : 's'} not published`,
  stepUpNeeded: 'Confirm it is you with your authenticator OTP, then the change goes through.',
  titleOf: (g: GroupName) => (g === 'details' ? 'Site details' : g === 'contact' ? 'Social links and contact' : g === 'home' ? 'Home page picks' : g === 'construction' ? 'Under construction' : 'Newsletter and visit counter'),
});

const isObj = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max = 300): string => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, max) : '');

/** The settings answer, or null when it is not what the server sends. Unknown groups are dropped. */
export function asSiteSettings(data: unknown): SiteSettings | null {
  if (!isObj(data) || !isObj(data.groups) || !isObj(data.options)) return null;
  const groups: Partial<Record<GroupName, Group>> = {};
  for (const g of GROUP_ORDER) {
    const x = data.groups[g];
    if (!isObj(x) || !isObj(x.values) || typeof x.rev !== 'string' || !/^[0-9a-f]{8,64}$/.test(x.rev)) continue;
    groups[g] = { label: text(x.label, 60), values: structuredClone(x.values), rev: x.rev, stepUp: x.stepUp === true };
  }
  const o = data.options;
  const posts = (Array.isArray(o.posts) ? o.posts : [])
    .filter((p): p is Record<string, unknown> => isObj(p) && typeof p.slug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(p.slug))
    .map((p) => ({ slug: p.slug as string, title: text(p.title, 200) || (p.slug as string) }));
  const categories = (Array.isArray(o.categories) ? o.categories : [])
    .filter((c): c is Record<string, unknown> => isObj(c) && typeof c.slug === 'string')
    .map((c) => ({ slug: c.slug as string, name: text(c.name, 80) || (c.slug as string) }));
  return { groups, options: { posts, categories, commentsApi: o.commentsApi === true } };
}

export type Saved = { state: 'published'; commit: string; group: GroupName } | { state: 'unchanged'; group: GroupName };

/** The save answer, or null when it is not what the server sends. */
export function asSaved(data: unknown): Saved | null {
  if (!isObj(data) || typeof data.group !== 'string' || !GROUP_ORDER.includes(data.group as GroupName)) return null;
  const group = data.group as GroupName;
  if (data.state === 'unchanged') return { state: 'unchanged', group };
  if (data.state === 'published' && typeof data.commit === 'string' && /^[0-9a-f]{40}$/.test(data.commit)) return { state: 'published', commit: data.commit, group };
  return null;
}

export interface SaveFailure {
  kind: 'conflict' | 'invalid' | 'step_up' | 'other';
  message: string;
  fields: Record<string, string>;
  live?: Record<string, unknown>;
  rev?: string;
}

/** What a refused save means for the form: show the fields, offer the live values, ask for the OTP, or say what happened. */
export function saveFailure(r: Fail): SaveFailure {
  if (r.status === 409 && r.error === 'live_changed' && isObj(r.live) && typeof r.rev === 'string') {
    return { kind: 'conflict', message: SITE_SETTINGS_TEXT.conflict, fields: {}, live: r.live, rev: r.rev };
  }
  if (r.status === 403 && r.error === 'step_up_required') return { kind: 'step_up', message: SITE_SETTINGS_TEXT.stepUpNeeded, fields: {} };
  if (r.status === 422 && r.error === 'invalid') return { kind: 'invalid', message: 'Some values need fixing. They are marked below.', fields: r.fields ?? {} };
  if (r.status === 409 && r.error === 'totp_off') return { kind: 'other', message: 'Turn on the authenticator in Account & Security first.', fields: {} };
  if (r.error === 'try_again') return { kind: 'other', message: 'The site changed while saving. Press save again.', fields: {} };
  if (r.error === 'catalog_unavailable' || r.status === 503) return { kind: 'other', message: 'The website could not be reached. Nothing was changed. Try again in a minute.', fields: {} };
  if (r.status === 403) return { kind: 'other', message: 'Your role cannot change this.', fields: {} };
  if (r.status === 422 && r.error === 'blocked') return { kind: 'other', message: 'This change cannot be published from the app.', fields: {} };
  return { kind: 'other', message: serverErrorText(r) ?? 'The change could not be saved.', fields: {} };
}

/** True when two setting values are the same (key order does not matter). */
export function sameValues(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValues(x, b[i]));
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && sameValues(a[k], b[k]));
  }
  return false;
}

/** How many top-level keys differ between the saved values and the form's. */
export function changeCount(saved: Record<string, unknown>, draft: Record<string, unknown>): number {
  let n = 0;
  for (const k of new Set([...Object.keys(saved), ...Object.keys(draft)])) if (!sameValues(saved[k], draft[k])) n++;
  return n;
}

// the text fields of "Site details": key, label, help, shortest and longest (the server's rules, shown before sending)
export const DETAIL_FIELDS: readonly { key: string; label: string; help: string; min: number; max: number; rows: number }[] = [
  { key: 'slogan', label: 'Slogan', help: 'One sentence under the logo and in the footer.', min: 10, max: 200, rows: 2 },
  { key: 'title', label: 'Home page title', help: 'What search results show for the home page. About 60 characters works best.', min: 20, max: 90, rows: 1 },
  { key: 'description', label: 'Site description', help: 'The home page summary in search results. 70 to 160 characters works best.', min: 50, max: 200, rows: 3 },
  { key: 'keywords', label: 'Keywords', help: 'Words that describe the site, separated by commas. Search engines mostly ignore them.', min: 0, max: 300, rows: 2 },
  { key: 'heroBadge', label: 'Home badge', help: 'The small label above the home page heading.', min: 2, max: 40, rows: 1 },
  { key: 'footerText', label: 'Footer text', help: 'The paragraph at the bottom of every page.', min: 20, max: 400, rows: 3 },
  { key: 'footerCopyright', label: 'Copyright line', help: 'Leave empty to use the default line.', min: 0, max: 120, rows: 1 },
];
export const SOCIAL_FIELDS: readonly { key: string; label: string; hint: string }[] = [
  { key: 'facebook', label: 'Facebook', hint: 'https://www.facebook.com/…' },
  { key: 'twitter', label: 'X (Twitter)', hint: 'https://x.com/…' },
  { key: 'instagram', label: 'Instagram', hint: 'https://www.instagram.com/…' },
  { key: 'linkedin', label: 'LinkedIn', hint: 'https://www.linkedin.com/…' },
  { key: 'whatsapp', label: 'WhatsApp channel', hint: 'https://whatsapp.com/channel/…' },
];
export const CONTACT_FIELDS: readonly { key: string; label: string }[] = [
  { key: 'general', label: 'General email' },
  { key: 'support', label: 'Support email' },
  { key: 'executive', label: 'Executive email' },
];

/** The same shape rule the server applies to one text field, for the message shown while typing ('' when fine). */
export function detailProblem(key: string, value: string): string {
  const f = DETAIL_FIELDS.find((x) => x.key === key);
  if (!f) return '';
  const n = [...value.normalize('NFKC').replace(/\s+/g, ' ').trim()].length;
  if (/[<>]/.test(value)) return `${f.label} cannot hold < or >.`;
  if (n < f.min) return f.min === 1 ? `${f.label} is required.` : `${f.label} needs at least ${f.min} characters.`;
  if (n > f.max) return `${f.label} can have at most ${f.max} characters.`;
  return '';
}

// ---------- "Under construction" (the maintenance page switch) ----------
// cms-worker settings-schema.js MAINTENANCE_FIXED: the pages that can be covered by name. A whole category is `/category/<slug>/*`
// and one article is `post:<slug>`.
export const MAINTENANCE_FIXED: readonly { value: string; label: string }[] = [
  { value: '/', label: 'Home page' },
  { value: '/post/*', label: 'All articles list' },
  { value: '/popular/', label: 'Popular' },
  { value: '/search/', label: 'Search' },
  { value: '/about/', label: 'About' },
  { value: '/contact/', label: 'Contact' },
  { value: '/advertise/', label: 'Advertise' },
  { value: '/rss/', label: 'RSS' },
];
export const MAINTENANCE_MAX_PAGES = 30;
export const MAINTENANCE_LIMITS = Object.freeze({ title: { min: 4, max: 70 }, message: { min: 10, max: 240 }, eta: { min: 0, max: 80 } });
export const CONSTRUCTION_TEXT = Object.freeze({
  statusOn: 'The under-construction page is ON',
  statusOff: 'The website is open to everyone',
  statusGoingOn: 'Under construction: not live yet',
  statusGoingOnNote: 'Press “Save and publish” to show it.',
  statusGoingOff: 'Under construction: still live',
  statusGoingOffNote: 'Press “Save and publish” to open the pages again.',
  statusChangedNote: 'Your changes are not live yet. Press “Save and publish”.',
  statusOnNote: 'Visitors see the page you wrote below. Policy pages and the email links stay open.',
  statusOffNote: 'Turn it on before an update, then turn it off when you are done.',
  turnOn: 'Show the under-construction page',
  scopeSite: 'The whole website',
  scopeSiteHint: 'Every article and page is covered, except the policy pages and the links in emails.',
  scopePages: 'Only some pages',
  scopePagesHint: 'Choose which pages show it. Everything else stays open.',
  pagesTitle: 'Pages to cover',
  pagesNone: 'No page chosen yet. Choosing one turns the page on; it goes live when you save.',
  pagesIdle: 'These pages are open to everyone, because the switch is off.',
  pagesTurnOn: 'Turn it on',
  filter: 'Find an article',
  tellGoogle: 'The site cannot tell search engines that this is a short break. Keep it to a day or two. For a longer stop, ask the developer to put a 503 rule in Cloudflare.',
  heading: 'Heading',
  message: 'Message',
  eta: 'Back-by line (optional)',
  etaHint: 'For example: Back tomorrow morning.',
  preview: 'How visitors will read it',
  confirmTitle: 'Show the under-construction page?',
  confirmSite: 'Within a few minutes visitors see the under-construction page instead of the articles. Policy pages and the links in emails stay open. You can turn it off the same way.',
  confirmPages: 'Everything else stays open. A browser that opened one of them in the last 10 minutes can show the old page until it is refreshed. You can turn it off the same way.',
  confirmButton: 'Show the page',
});

/** The name shown for one covered page: a fixed page, a whole category or one article. */
export function pageLabel(entry: string, options: Options): string {
  const fixed = MAINTENANCE_FIXED.find((f) => f.value === entry);
  if (fixed) return fixed.label;
  const post = /^post:(.+)$/.exec(entry);
  if (post) return options.posts.find((p) => p.slug === post[1])?.title ?? post[1];
  const cat = /^\/category\/([^/]+)\/\*$/.exec(entry);
  if (cat) return `Category: ${options.categories.find((c) => c.slug === cat[1])?.name ?? cat[1]}`;
  return entry;
}

export interface Cover { enabled: boolean; scope: 'site' | 'pages'; pages: string[] }

/** A page ticked or taken away. The switch follows, so a chosen page is never saved with the page silently off (24 Dec 2026). */
export function coverPage(m: Cover, value: string, on: boolean): { enabled: boolean; pages: string[] } {
  const has = m.pages.includes(value);
  if (on) {
    if (has || m.pages.length >= MAINTENANCE_MAX_PAGES) return { enabled: m.enabled, pages: m.pages };
    return { enabled: true, pages: [...m.pages, value] };
  }
  const pages = m.pages.filter((p) => p !== value);
  return { enabled: m.enabled && pages.length > 0, pages };
}

/** What the top of the form says. `live` = the page is on in the saved settings; `changed` = the form holds unsaved changes. */
export function coverStatus(m: Cover, live: boolean, changed: boolean): { state: string; note: string } {
  const T = CONSTRUCTION_TEXT;
  if (m.enabled && !live) return { state: T.statusGoingOn, note: T.statusGoingOnNote };
  if (!m.enabled) return live ? { state: T.statusGoingOff, note: T.statusGoingOffNote } : { state: T.statusOff, note: T.statusOffNote };
  if (changed) return { state: T.statusOn, note: T.statusChangedNote };
  const n = m.pages.length;
  return { state: T.statusOn, note: m.scope === 'pages' ? `Visitors see it on ${n} ${n === 1 ? 'page' : 'pages'}. Everything else stays open.` : T.statusOnNote };
}

/** The question before the page goes live: names what will be covered. */
export function confirmCover(m: Pick<Cover, 'scope' | 'pages'>, options: Options): string {
  if (m.scope !== 'pages') return CONSTRUCTION_TEXT.confirmSite;
  const names = m.pages.slice(0, 5).map((p) => pageLabel(p, options)).join(', ');
  const more = m.pages.length > 5 ? ` and ${m.pages.length - 5} more` : '';
  return `Within a few minutes these pages show the under-construction page: ${names}${more}. ${CONSTRUCTION_TEXT.confirmPages}`;
}

/** Whether saving `next` hides pages from readers that `now` leaves open (then the person is asked first). */
export function coversMore(now: { enabled?: unknown; scope?: unknown; pages?: unknown } | undefined, next: { enabled?: unknown; scope?: unknown; pages?: unknown } | undefined): boolean {
  if (next?.enabled !== true) return false;
  if (now?.enabled !== true) return true;
  if (now.scope !== 'pages') return false;
  if (next.scope !== 'pages') return true;
  const had = new Set(Array.isArray(now.pages) ? now.pages : []);
  return Array.isArray(next.pages) && next.pages.some((p) => !had.has(p));
}

const tidyText = (v: string): string => v.normalize('NFKC').replace(/\s+/g, ' ').trim();

/** The same rules the server applies to the maintenance values, for the messages shown while typing ('' fields = fine). */
export function maintenanceProblems(m: { enabled?: unknown; scope?: unknown; pages?: unknown; title?: unknown; message?: unknown; eta?: unknown }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, label] of [['title', 'Heading'], ['message', 'Message'], ['eta', 'Back-by line']] as const) {
    const v = typeof m[k] === 'string' ? (m[k] as string) : '';
    const n = [...tidyText(v)].length;
    const { min, max } = MAINTENANCE_LIMITS[k];
    if (/[<>]/.test(v)) out[k] = `${label} cannot hold < or >.`;
    else if (n < min) out[k] = `${label} needs at least ${min} characters.`;
    else if (n > max) out[k] = `${label} can have at most ${max} characters.`;
  }
  const pages = Array.isArray(m.pages) ? m.pages : [];
  if (pages.length > MAINTENANCE_MAX_PAGES) out.pages = `Choose at most ${MAINTENANCE_MAX_PAGES} pages.`;
  else if (m.enabled === true && m.scope === 'pages' && pages.length === 0) out.pages = 'Choose at least one page, or cover the whole website.';
  return out;
}
