// App-wide state of the renderer: who is signed in, whether the app is locked, and which screen shows.
// Never a password, key or token: those stay in the form that typed them (passwords) or in main (keys, token).
import { writable, get } from 'svelte/store';
import { cms } from './cms';
import { asMe, isSetUp, type Me } from './forms';
import type { Role } from '../theme/tokens';

export type Screen = 'loading' | 'signin' | 'setup' | Page;
/** The screens behind the menu, once setup is done. Team and Activity are the owner's only. */
export type Page = 'posts' | 'team' | 'activity' | 'account';
export const PAGES: readonly Page[] = ['posts', 'team', 'activity', 'account'];
const OWNER_PAGES: readonly Page[] = ['team', 'activity'];

/** Whether this user may see the page (the menu shows only these). */
export const mayOpen = (m: Me | null, p: Page): boolean => !!m && (m.role === 'owner' || !OWNER_PAGES.includes(p));

export const me = writable<Me | null>(null);

/** The role whose colours the app wears; null (the brand theme) before sign-in or for a role this app does not know. */
export const themeRole = (m: Me | null): Role | null =>
  m && (m.role === 'owner' || m.role === 'admin' || m.role === 'publisher') ? m.role : null;
/** The lock is an overlay above `screen`: what is under it stays mounted. */
export const locked = writable(false);
export const screen = writable<Screen>('loading');
/** A one-line notice for the sign-in screen (for example after being signed out). */
export const notice = writable<string>('');
/** The open editor's "save now" (Sign out tries it first); null when no editor is open. */
export const editorFlush = writable<(() => Promise<boolean>) | null>(null);

/** Shows the screen this user belongs on: sign-in without a user, setup until it is done, then the menu's page that
 * was open (Posts at first, or when the page is not this user's). */
export function route(m: Me | null): void {
  me.set(m);
  if (!m) return screen.set('signin');
  if (!isSetUp(m)) return screen.set('setup');
  const now = get(screen);
  screen.set(PAGES.includes(now as Page) && mayOpen(m, now as Page) ? now : 'posts');
}

/** Opens a page of the menu (refused for a page that is not this user's). */
export function openPage(p: Page): void {
  if (mayOpen(get(me), p)) screen.set(p);
}

export function signedOut(message = ''): void {
  locked.set(false);
  notice.set(message);
  route(null);
}

/** Reads the session's user again and routes; on a failure re-reads the app state (a 401 has already signed out). */
export async function reloadMe(): Promise<Me | null> {
  const r = await cms.call('me.get');
  if (r.ok) {
    const m = asMe(r.data);
    if (m) {
      route(m);
      return m;
    }
  }
  await syncState();
  return get(me);
}

/** After any failed sign-in, unlock or call: the session may already be gone without an app:signed-out event. */
export async function syncState(): Promise<void> {
  const st = await cms.state();
  if (!st.signedIn) {
    if (get(screen) !== 'signin' || get(me)) signedOut();
    return;
  }
  locked.set(st.locked);
}
