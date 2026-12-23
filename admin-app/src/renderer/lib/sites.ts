// The websites this sign-in may work on, and the one chosen now. Main holds the choice and adds it to the address of every
// post, draft, comment and stats call (src/main/sitePaths.ts); the renderer only shows it and asks main to change it.
// Pure parts first (tested in Node, test/siteSwitch.test.ts), the store at the end.
import { writable, derived, get } from 'svelte/store';
import type { Me } from './forms';
import { PAGES, BUILT, mayOpen, DEFAULT_PAGE, type Page } from './pages';

export interface SiteInfo {
  id: string;
  name: string;
  origin: string;
  kind: string;
  role: 'owner' | 'admin' | 'publisher';
  features: string[];
}
/** `site` is null while the server has given no list (an older server): the app then works on its one site as before. */
export interface SiteState {
  site: string | null;
  sites: SiteInfo[];
}

const NONE: SiteState = Object.freeze({ site: null, sites: [] }) as SiteState;
const ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

function asSite(v: unknown): SiteInfo | null {
  const s = v as Partial<SiteInfo> | null;
  if (!s || typeof s !== 'object') return null;
  if (typeof s.id !== 'string' || !ID_RE.test(s.id)) return null;
  if (typeof s.name !== 'string' || !s.name.trim() || s.name.length > 60) return null;
  if (typeof s.origin !== 'string' || !/^https:\/\/[a-z0-9.-]{1,180}$/i.test(s.origin)) return null;
  if (typeof s.kind !== 'string' || !/^[a-z]{1,20}$/.test(s.kind)) return null;
  if (s.role !== 'owner' && s.role !== 'admin' && s.role !== 'publisher') return null;
  if (!Array.isArray(s.features) || s.features.some((f) => typeof f !== 'string')) return null;
  return { id: s.id, name: s.name.trim(), origin: s.origin, kind: s.kind, role: s.role, features: [...s.features] };
}

/** What main answered, checked again here; anything that is not as agreed counts as "one site, no list". */
export function asSiteState(v: unknown): SiteState {
  const o = v as { site?: unknown; sites?: unknown } | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.sites) || !o.sites.length) return NONE;
  const sites: SiteInfo[] = [];
  for (const x of o.sites) {
    const s = asSite(x);
    if (!s) return NONE;
    sites.push(s);
  }
  if (typeof o.site !== 'string' || !sites.some((s) => s.id === o.site)) return NONE;
  return { site: o.site, sites };
}

export const siteOf = (st: SiteState): SiteInfo | null => st.sites.find((s) => s.id === st.site) ?? null;

/** Two letters for the site's badge: the first letters of its first two words, or of its one word. */
export function siteInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const letters = words.length > 1 ? [[...words[0]][0], [...words[1]][0]] : [...words[0]].slice(0, 2);
  return letters.join('').toLocaleUpperCase();
}

/** A steady hue (0 to 359) from the site's id, so each site's badge has its own colour on every computer. */
export function siteTint(id: string): string {
  let h = 7;
  for (const ch of id) h = (h * 31 + ch.codePointAt(0)!) % 360;
  return String(h);
}

/** The feature of the server a screen needs; a screen that is not here belongs to the person, not to a site. */
const PAGE_FEATURE: Partial<Record<Page, string>> = {
  dashboard: 'posts', posts: 'posts', calendar: 'calendar', quality: 'quality',
  site: 'settings', pages: 'pages', comments: 'comments', stats: 'stats', readiness: 'readiness',
};
/** Screens whose feature the first kind of site always has (they have no name of their own on the server). */
const WITH_ALL = ['calendar', 'quality'];

/** Whether the site has this screen. No site (a server without a list): every screen, as before. */
export function siteServes(site: SiteInfo | null, p: Page): boolean {
  if (!site) return true;
  const f = PAGE_FEATURE[p];
  if (!f) return true;
  if (WITH_ALL.includes(f)) return site.kind === 'mayobe' && site.features.includes('posts');
  return site.features.includes(f);
}

/** The screen to show after a switch: the open one when this person may open it on the new site, else the first that they may. */
export function pickLanding(m: Me | null, site: SiteInfo | null, open: Page): Page {
  const ok = (p: Page) => BUILT.has(p) && mayOpen(m, p) && siteServes(site, p);
  if (ok(open)) return open;
  if (ok(DEFAULT_PAGE)) return DEFAULT_PAGE;
  return PAGES.find(ok) ?? 'account';
}

/** Where drafts of a site are kept on this computer. The first site keeps the keys it always had, so nothing kept before the
 * switcher existed is lost; every other site has its own, and no site's keys start with another's. */
export function draftPrefix(site: string | null): string {
  return !site || site === 'mayobe' ? 'mb-admin-draft-' : `mb-admin-draft@${site}:`;
}

export const SWITCH_TEXT = Object.freeze({
  label: 'Website',
  choose: 'Choose a website',
  now: (name: string) => `Working on ${name}`,
  switched: (name: string) => `Now working on ${name}.`,
  failed: 'The website could not be changed. Try again.',
  unsaved: 'Text that is not saved yet stays on this computer for this website. Change website?',
});

// ---------- the store ----------

export const siteState = writable<SiteState>(NONE);
export const currentSite = derived(siteState, siteOf);
export const siteNow = (): SiteInfo | null => siteOf(get(siteState));

type SiteBridge = { site: { load(): Promise<unknown>; choose(id: string): Promise<unknown>; current(): Promise<unknown> } };

/** Asks main for the list (after a sign-in or an unlock). Never throws: a failure leaves the app on its one site. */
export async function loadSites(cms: SiteBridge): Promise<SiteState> {
  const st = asSiteState(await cms.site.load().catch(() => null));
  siteState.set(st);
  return st;
}

/** Tells main the new site. Answers false when main refused (the list did not have it) and changes nothing then.
 * `before` runs once main has taken the site and BEFORE the page hears of it: what belongs to the old site is cleared there,
 * so a screen that opens for the new site and loads at once is not cleared a moment later (its list would show as failed). */
export async function chooseSite(cms: SiteBridge, id: string, before?: () => void): Promise<boolean> {
  const st = asSiteState(await cms.site.choose(id).catch(() => null));
  if (st.site !== id) return false;
  before?.();
  siteState.set(st);
  return true;
}

export function forgetSites(): void {
  siteState.set(NONE);
}
