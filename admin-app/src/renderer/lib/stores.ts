// App-wide state of the renderer: who is signed in, whether the app is locked, and which screen shows.
// Never a password, key or token: those stay in the form that typed them (passwords) or in main (keys, token).
import { writable, get } from 'svelte/store';
import { cms, setSiteTurn } from './cms';
import { locked } from './lockState';
import { asMe, isSetUp, type Me } from './forms';
import { PAGES, mayOpen, DEFAULT_PAGE, BUILT, type Page } from './pages';
import type { PostRow } from './posts';
import { posts, postRows, postsState } from './postsStore';
import { publishAlert } from './lastPublish';
import { siteState, siteNow, siteOf, siteServes, loadSites, chooseSite, forgetSites, ofOneSite, pickLanding, draftPrefix } from './sites';
import { setLiveOrigin } from './publish';
import { setDraftPrefix } from './autosave';

export type Screen = 'loading' | 'signin' | 'setup' | Page;
export { PAGES, mayOpen, DEFAULT_PAGE, BUILT, type Page };

/** A page this user may open now: allowed for the role and its screen exists. */
const opens = (m: Me | null, p: Page): boolean => BUILT.has(p) && mayOpen(m, p) && siteServes(siteNow(), p);

// The turn of the website the page is shown goes with every call from now on (lib/cms.ts): the FIRST thing that follows the
// website, before any screen hears of it, so no call of a new screen can carry the turn of the website before.
siteState.subscribe((st) => setSiteTurn(st.turn));
// Drafts kept on this computer belong to the website they were written for (lib/sites.ts draftPrefix).
siteState.subscribe((st) => setDraftPrefix(draftPrefix(st.site)));
// An address the server answers after a publish is kept only when it is on the website being worked on (lib/publish.ts).
siteState.subscribe((st) => setLiveOrigin(siteOf(st)?.origin));

// Which websites this sign-in has is asked once, and NO screen of a website is shown before the answer is there: a screen that
// opened at once would ask and show the first website, also for someone who works on another one (or was last on another one).
let sitesKnown = false;
let sitesAsk: Promise<void> | null = null;
let signIns = 0; // goes up on sign-out: an answer for the person before is ignored
let wanted: Page | null = null; // a page asked for (openPage) while the websites were not known yet
let retry: (() => void) | null = null;
/** True while the list of websites could not be asked (no answer from the server): the loading screen says so and offers
 * "Try again" and "Sign out". */
export const sitesWaiting = writable(false);
/** True when the server said this account works on no website (none was given, or the one it had is gone): the loading
 * screen says so. It is asked again only when the person says "Try again" (the Administrator has to give a website first). */
export const sitesNone = writable(false);
/** How long before the list is asked again after no answer: 1 s, then twice as long each time, at most 15 s. */
export const sitesRetryMs = (tries: number): number => Math.min(15_000, 1000 * 2 ** Math.max(0, Math.min(tries, 10)));
/** "Try again" on the loading screen: asks now. */
export function retrySites(): void {
  retry?.();
}

async function askSites(mine: number): Promise<void> {
  for (let tries = 0; ; tries++) {
    const st = await loadSites(cms);
    if (mine !== signIns) return;
    if (st && st !== 'none') break;
    const none = st === 'none';
    sitesNone.set(none);
    sitesWaiting.set(!none);
    await new Promise<void>((done) => {
      const t = none ? null : setTimeout(done, sitesRetryMs(tries)); // no website: asked again only when the person says so
      retry = () => {
        if (t) clearTimeout(t);
        done();
      };
    });
    retry = null;
    if (mine !== signIns) return;
  }
  sitesWaiting.set(false);
  sitesNone.set(false);
  sitesKnown = true;
  sitesAsk = null;
  const m = get(me);
  if (m) place(m);
}

/** The screen for a signed-in person once the websites are known: setup until it is done, then the page that was open or
 * asked for (when this person and this website have it), else the first one. */
function place(m: Me): void {
  if (!isSetUp(m)) return screen.set('setup');
  const want = wanted;
  wanted = null;
  const now = get(screen);
  const keep = want && opens(m, want) ? want : PAGES.includes(now as Page) && opens(m, now as Page) ? (now as Page) : null;
  screen.set(keep ?? pickLanding(m, siteNow(), DEFAULT_PAGE));
}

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
/** Closes what covers the Posts list (an open editor, the page after a removal) and shows the list; null when the list is
 * on screen. The menu's Posts uses it, after the open editor has saved. */
export const postsBack = writable<(() => Promise<void>) | null>(null);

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
 * was open (the first screen at first, or when the page is not this user's). After a sign-in the websites are asked first
 * and the loading screen shows until they are known (see sitesKnown above). */
export function route(m: Me | null): void {
  me.set(m);
  if (!m) return screen.set('signin');
  if (sitesKnown) return place(m);
  // Someone who has not finished setting up (a new invitation) goes to setup first: the server lists no website for them
  // yet, and the setup steps ask only addresses of the account. The websites are asked when setup is done (route again).
  if (!isSetUp(m)) return screen.set('setup');
  screen.set('loading');
  sitesAsk ??= askSites(signIns);
}

// What the page keeps of ONE website, forgotten before another is shown and on sign-out (lib/sites.ts ofOneSite). The modules
// that keep more hand in their own: the quality report (lib/qualityRun.ts) and the waiting-comment counts (lib/commentStore.ts).
ofOneSite(() => {
  posts.reset();
  publishAlert.set(null);
  badges.set({});
  paletteOpen.set(false);
  postRequest.set(null);
  statsPostRequest.set(null);
});

/** Changes the website the person works on. Everything kept of the other website is forgotten first (ofOneSite: the post
 * list, the failed-publish alert, the counts beside the menu, the quality report, the comment counts), so nothing of one site
 * is ever shown or sent under another. Answers false when main refused, and changes nothing then. */
export async function switchSite(id: string): Promise<boolean> {
  if (get(siteState).site === id) return true;
  if (!(await chooseSite(cms, id))) return false;
  const m = get(me);
  const open = get(screen);
  screen.set(pickLanding(m, siteNow(), PAGES.includes(open as Page) ? (open as Page) : DEFAULT_PAGE));
  return true;
}

/** Opens a page of the menu (refused for a page that is not this user's). */
export function openPage(p: Page): void {
  if (get(me) && !sitesKnown) {
    wanted = p; // the websites are still being asked: the page opens when they are known (place)
    return;
  }
  if (opens(get(me), p)) screen.set(p);
}

export function signedOut(message = ''): void {
  locked.set(false);
  signIns += 1;
  sitesKnown = false;
  sitesAsk = null;
  wanted = null;
  retry?.(); // a wait for the list ends now (its answer is for the person before and is ignored)
  sitesWaiting.set(false);
  sitesNone.set(false);
  forgetSites(); // everything kept of the website is forgotten (ofOneSite) and the page has none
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
