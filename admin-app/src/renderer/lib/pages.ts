// The screens behind the menu and who may open them (pure, so the unit tests run in Node; stores.ts re-exports these).
import type { Me } from './forms';

export type Page = 'dashboard' | 'posts' | 'site' | 'media' | 'library' | 'pages' | 'comments' | 'subscribers' | 'necta' | 'ads' | 'stats' | 'calendar' | 'quality' | 'readiness' | 'team' | 'activity' | 'settings' | 'account' | 'profile' | 'share';
export const PAGES: readonly Page[] = ['dashboard', 'posts', 'site', 'media', 'library', 'pages', 'comments', 'subscribers', 'necta', 'ads', 'stats', 'calendar', 'quality', 'readiness', 'team', 'activity', 'settings', 'account', 'profile', 'share'];

/** Team, Activity and Settings (the keys): the owner's only (main spec roles; the server refuses everyone else too).
 * AdSense readiness: owner and admin (spec 7a item 2). */
const OWNER_ONLY: readonly Page[] = ['team', 'activity', 'settings', 'subscribers', 'necta', 'ads']; // necta: preparing and publishing exam results; subscribers: readers' addresses are the owner's alone; ads: what readers are shown for money
const NOT_PUBLISHER: readonly Page[] = ['readiness', 'site', 'media', 'pages', 'comments', 'share']; // comments: the server answers a publisher 403 on every comments route

/** Whether this user may see the page (the menu shows only these; the server refuses the rest anyway). */
export function mayOpen(m: Me | null, p: Page): boolean {
  if (!m) return false;
  if (m.role === 'owner') return true;
  if (OWNER_ONLY.includes(p)) return false;
  if (NOT_PUBLISHER.includes(p)) return m.role === 'admin';
  return true;
}

/** The screens that exist so far. A page is in the menu (and can be opened) only once its screen is built; the plan's
 * later tasks add Dashboard, Calendar, Quality and AdSense readiness here when they build them. */
export const BUILT: ReadonlySet<Page> = new Set<Page>(['dashboard', 'posts', 'site', 'media', 'library', 'pages', 'comments', 'subscribers', 'necta', 'ads', 'stats', 'calendar', 'quality', 'readiness', 'team', 'activity', 'settings', 'account', 'profile', 'share']);

/** The first screen after sign-in: the Dashboard once it exists, Posts until then. */
export const DEFAULT_PAGE: Page = BUILT.has('dashboard') ? 'dashboard' : 'posts';
