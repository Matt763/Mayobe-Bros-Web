// App-wide state of the renderer: who is signed in, whether the app is locked, and which screen shows.
// Never a password, key or token: those stay in the form that typed them (passwords) or in main (keys, token).
import { writable, get } from 'svelte/store';
import { cms } from './cms';
import { locked } from './lockState';
import { asMe, isSetUp, type Me } from './forms';
import { PAGES, mayOpen, DEFAULT_PAGE, BUILT, type Page } from './pages';
import type { PostRow } from './posts';
import { posts, postRows, postsState } from './postsStore';
import { publishAlert } from './lastPublish';
import { siteState, siteNow, siteOf, siteServes, loadSites, chooseSite, forgetSites, pickLanding, draftPrefix } from './sites';
import { setLiveOrigin } from './publish';
import { setDraftPrefix } from './autosave';

export type Screen = 'loading' | 'signin' | 'setup' | Page;
export { PAGES, mayOpen, DEFAULT_PAGE, BUILT, type Page };

/** A page this user may open now: allowed for the role and its screen exists. */
const opens = (m: Me | null, p: Page): boolean => BUILT.has(p) && mayOpen(m, p) && siteServes(siteNow(), p);

// Drafts kept on this computer belong to the website they were written for (lib/sites.ts draftPrefix).
siteState.subscribe((st) => setDraftPrefix(draftPrefix(st.site)));
// An address the server answers after a publish is kept only when it is on the website being worked on (lib/publish.ts).
siteState.subscribe((st) => setLiveOrigin(siteOf(st)?.origin));
/** Whether this session has asked the server which websites there are (once per sign-in). */
let sitesAsked = false;

/** Red count pills beside menu items (the old panel's badges); the Dashboard task fills it. */
export const badges = writable<Partial<Record<Page, number>>>({});
/** Whether the CMS server answered the last call: unknown at first, live once it answers, offline when it cannot be
 * reached (lib/cms.ts sets it from every call's result). */
export { connection } from './cms';

export const me = writable<Me | null>(null);
/** The lock is an overlay above `screen`: what is under it stays mounted. */
export { locked };
export const screen = writable<Screen>('loading');
/** A one-line notice for the sign-in screen (for example after being signed out). */
export const notice = writable<string>('');
/** Set when the last sign-in used a backup OTP: Account & Security offers a new authenticator. */
export const backupSignIn = writable(false);
/** The open editor's "save now" (Sign out tries it first); null when no editor is open. */
export const editorFlush = writable<(() => Promise<boolean>) | null>(null);

/** The one post list (lib/postsStore.ts): the Dashboard, Posts, the Calendar and the Ctrl+K palette read it. Emptied
 * on sign-out, so the next person never sees it. */
export { posts, postRows, postsState };
/** Whether the Ctrl+K palette is open (Shell shows it; the editor's text opens it with Ctrl+Shift+K). */
export const paletteOpen = writable(false);
/** A request from the palette to the Posts screen: open this row in the editor, or start a new post. */
export type PostRequest = { kind: 'edit'; row: PostRow } | { kind: 'new' };
export const postRequest = writable<PostRequest | null>(null);
/** A request from the Posts screen's "Stats" action to the Stats screen: open this post's own numbers (the slug), once. */
export const statsPostRequest = writable<string | null>(null);

/** Shows the screen this user belongs on: sign-in without a user, setup until it is done, then the menu's page that
 * was open (the first screen at first, or when the page is not this user's). */
export function route(m: Me | null): void {
  me.set(m);
  if (!m) return screen.set('signin');
  if (!isSetUp(m)) return screen.set('setup');
  const now = get(screen);
  screen.set(PAGES.includes(now as Page) && opens(m, now as Page) ? now : pickLanding(m, siteNow(), DEFAULT_PAGE));
  // the websites of this sign-in, asked once; the screen is looked at again when the list says the chosen site has no such screen
  if (!sitesAsked) {
    sitesAsked = true;
    void loadSites(cms).then(() => {
      const open = get(screen);
      const mNow = get(me);
      if (mNow && PAGES.includes(open as Page) && !opens(mNow, open as Page)) screen.set(pickLanding(mNow, siteNow(), DEFAULT_PAGE));
    });
  }
}

/** Changes the website the person works on. Everything shown from the other website is dropped first (the post list, the
 * failed-publish alert, the counts beside the menu), so nothing of one site is ever shown or sent under another. Answers false
 * when main refused, and changes nothing then. */
export async function switchSite(id: string): Promise<boolean> {
  if (get(siteState).site === id) return true;
  const forget = () => {
    posts.reset();
    publishAlert.set(null);
    badges.set({});
    paletteOpen.set(false);
    postRequest.set(null);
    statsPostRequest.set(null);
  };
  if (!(await chooseSite(cms, id, forget))) return false;
  const m = get(me);
  const open = get(screen);
  screen.set(pickLanding(m, siteNow(), PAGES.includes(open as Page) ? (open as Page) : DEFAULT_PAGE));
  return true;
}

/** Opens a page of the menu (refused for a page that is not this user's). */
export function openPage(p: Page): void {
  if (opens(get(me), p)) screen.set(p);
}

export function signedOut(message = ''): void {
  locked.set(false);
  sitesAsked = false;
  forgetSites();
  posts.reset();
  publishAlert.set(null);
  paletteOpen.set(false);
  postRequest.set(null);
  statsPostRequest.set(null);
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
