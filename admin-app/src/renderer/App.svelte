<script lang="ts">
  // The app's screens: sign-in, first-login setup, then the menu's pages (Shell: top bar, role sidebar, the open page). The lock is an overlay above the open screen, which
  // stays mounted (inert) underneath so nothing typed is lost.
  import { onMount, tick } from 'svelte';
  import { cms, safe } from './lib/cms';
  import { MESSAGES } from './lib/forms';
  import { isSetUp } from './lib/forms';
  import { locked, screen, me, reloadMe, route, signedOut, sitesWaiting, sitesNone, retrySites, PAGES, type Page } from './lib/stores';
  import { applyTheme, effectiveMode, themePref, themeRoleFor } from './theme/apply';
  import { watchSplash } from './lib/splash';
  import SignIn from './screens/SignIn.svelte';
  import Setup from './screens/Setup.svelte';
  import Shell from './screens/Shell.svelte';
  import Unlock from './screens/Unlock.svelte';
  import Toast from './ui/Toast.svelte';
  import Loader from './ui/Loader.svelte';
  import Button from './ui/Button.svelte';

  // Where the reader was when the app locked: the focused element and, in a text field, the caret or selection.
  type Spot = { el: HTMLElement; start: number | null; end: number | null; dir: 'forward' | 'backward' | 'none' | null };
  let spot: Spot | null = null;

  /** "Sign out" on the loading screen, when the server gives no answer: main forgets the session whatever the server says.
   * Text kept on this computer stays (it belongs to its writer and is offered again only to them). */
  async function leaveWaiting(): Promise<void> {
    await safe(() => cms.call('auth.logout'));
    signedOut();
  }

  function remember(): void {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || el === document.body || el.closest('.lock')) {
      spot = null;
      return;
    }
    const text = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null;
    let start: number | null = null;
    let end: number | null = null;
    let dir: Spot['dir'] = null;
    try {
      start = text?.selectionStart ?? null;
      end = text?.selectionEnd ?? null;
      dir = text?.selectionDirection ?? null;
    } catch {
      /* an input type without a selection (email, number) */
    }
    spot = { el, start, end, dir };
  }

  /** After unlocking: focus goes back where it was (without scrolling), else to the screen's heading. */
  async function restore(): Promise<void> {
    await tick();
    const s = spot;
    spot = null;
    if (s && s.el.isConnected && !s.el.closest('[inert]')) {
      s.el.focus({ preventScroll: true });
      if (s.start != null && s.end != null && (s.el instanceof HTMLInputElement || s.el instanceof HTMLTextAreaElement)) {
        try {
          s.el.setSelectionRange(s.start, s.end, s.dir ?? undefined);
        } catch {
          /* no selection on this input type */
        }
      }
      if (document.activeElement === s.el) return;
    }
    const h1 = document.querySelector<HTMLElement>('.under h1');
    if (h1) {
      if (!h1.hasAttribute('tabindex')) h1.setAttribute('tabindex', '-1');
      h1.focus({ preventScroll: true });
    }
  }

  // Colours: the role's once signed in, set up and unlocked (the brand before that), in Light, Dark or System; System
  // follows the computer live.
  const scheme = window.matchMedia('(prefers-color-scheme: dark)');
  let systemDark = $state(scheme.matches);
  $effect(() => {
    const follow = () => (systemDark = scheme.matches);
    scheme.addEventListener('change', follow);
    return () => scheme.removeEventListener('change', follow);
  });
  $effect(() => applyTheme(themeRoleFor($me, $locked, !!$me && isSetUp($me)), effectiveMode($themePref, systemDark)));

  // the shell rises in when it follows the sign-in or setup screen (not at launch, where the splash reveals it)
  let afterSignIn = $state(false);
  $effect.pre(() => {
    if ($screen === 'signin' || $screen === 'setup') afterSignIn = true;
  });

  let wasLocked = false;
  $effect(() => {
    const now = $locked;
    if (wasLocked && !now) void restore();
    wasLocked = now;
  });

  onMount(() => {
    // the splash at launch (index.html) leaves once the first screen is there: sign-in, setup, a page, or the lock
    // ...or the line that says the server cannot be reached (the list of websites is asked before any page shows)
    watchSplash(() => $screen !== 'loading' || $locked || $sitesWaiting || $sitesNone);
    const out = (message: string) => () => {
      spot = null;
      signedOut(message);
    };
    const offOut = cms.on('app:signed-out', out(MESSAGES.signedOut));
    const offOff = cms.on('app:account-off', out(MESSAGES.accountOff));
    const offRemoved = cms.on('app:device-removed', out(MESSAGES.deviceRemoved));
    const offDaily = cms.on('app:session-daily', out(MESSAGES.sessionDaily));
    const offUnlock = cms.on('app:session-unlock', out(MESSAGES.sessionUnlock));
    const offLock = cms.on('app:locked', () => {
      if (!$locked) remember();
      locked.set(true);
    });
    void (async () => {
      let st;
      try {
        st = await cms.state();
      } catch {
        route(null); // main could not answer: the sign-in screen, never an endless wait
        return;
      }
      if (!st.signedIn) route(null);
      else if (st.locked) locked.set(true); // a remembered session starts locked; me is read after unlocking
      else await reloadMe();
    })();
    return () => {
      offOut();
      offOff();
      offRemoved();
      offDaily();
      offUnlock();
      offLock();
    };
  });
</script>

<div class="under" inert={$locked}>
  {#if $screen === 'signin'}
    <SignIn />
  {:else if $screen === 'setup' && $me}
    <Setup />
  {:else if PAGES.includes($screen as Page) && $me}
    <Shell rise={afterSignIn} />
  {:else if !$locked}
    <!-- under the splash; the line shows only if the splash had to leave first (its 8 s watchdog). Not under the lock
         (a remembered session starts locked): the opaque lock covers it, and its swirl would turn unseen until unlock -->
    <main class="screen boot" aria-busy={!$sitesWaiting && !$sitesNone}>
      {#if $sitesNone}
        <!-- the server answered: this account works on no website (none was given, or the one it had is gone). Not asked
             again by itself: the Administrator has to give a website first -->
        <div class="boot-stuck" data-testid="sites-none">
          <p role="status">This account has no website to work on. Ask the Administrator to give it one.</p>
          <div class="boot-actions">
            <Button size="sm" onclick={retrySites}>Try again</Button>
            <Button size="sm" variant="ghost" onclick={leaveWaiting}>Sign out</Button>
          </div>
        </div>
      {:else if $sitesWaiting}
        <!-- after a sign-in the websites are asked before any page shows (lib/stores.ts); the server gave no answer -->
        <div class="boot-stuck" data-testid="sites-waiting">
          <p role="status">The server cannot be reached. Trying again.</p>
          <div class="boot-actions">
            <Button size="sm" onclick={retrySites}>Try again now</Button>
            <Button size="sm" variant="ghost" onclick={leaveWaiting}>Sign out</Button>
          </div>
        </div>
      {:else}
        <Loader class="boot-wait" label="Loading…" size="lg" />
      {/if}
    </main>
  {/if}
</div>
{#if $locked}
  <Unlock />
{/if}
<Toast />

<style>
  .boot-stuck { display: grid; justify-items: center; gap: 12px; max-width: 28rem; text-align: center; }
  .boot-stuck p { margin: 0; color: var(--t-text-muted); }
  .boot-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
</style>
