// App-wide state of the renderer: who is signed in, whether the app is locked, and which screen shows.
// Never a password, key or token: those stay in the form that typed them (passwords) or in main (keys, token).
import { writable, get } from 'svelte/store';
import { cms } from './cms';
import { asMe, isSetUp, type Me } from './forms';

export type Screen = 'loading' | 'signin' | 'setup' | 'posts';

export const me = writable<Me | null>(null);
/** The lock is an overlay above `screen`: what is under it stays mounted. */
export const locked = writable(false);
export const screen = writable<Screen>('loading');
/** A one-line notice for the sign-in screen (for example after being signed out). */
export const notice = writable<string>('');

/** Shows the screen this user belongs on: sign-in without a user, setup until it is done, then Posts. */
export function route(m: Me | null): void {
  me.set(m);
  screen.set(m ? (isSetUp(m) ? 'posts' : 'setup') : 'signin');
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
