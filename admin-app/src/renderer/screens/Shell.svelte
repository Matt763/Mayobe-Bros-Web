<script lang="ts">
  // The app once setup is done (spec 5.2): the top bar, the role sidebar (beside the page from 1100 px, as a 64 px rail
  // when collapsed, a slide-in drawer below 1100 px) and the open page. Only pages this person may open and whose screen
  // exists are in the menu (shell/nav.ts); the server refuses the rest anyway.
  import { tick, untrack } from 'svelte';
  import { get } from 'svelte/store';
  import { cms, safe } from '../lib/cms';
  import { me, screen, locked, signedOut, openPage, switchSite, editorFlush, postsBack, badges, connection, posts, postRows, postsState, paletteOpen, postRequest, type Page, type PostRequest } from '../lib/stores';
  import { siteState, currentSite, SWITCH_TEXT } from '../lib/sites';
  import { publishAlert } from '../lib/lastPublish';
  import { findPost, type PostWant } from '../lib/postsLoader';
  import { AUTOSAVE_TEXT, clearAllDrafts, hasUnsaved } from '../lib/autosave';
  import { hasUnsavedPage, UNSAVED_TEXT } from '../lib/unsaved';
  import { themePref } from '../theme/apply';
  import { navFor } from '../shell/nav';
  import TopBar from '../shell/TopBar.svelte';
  import Sidebar from '../shell/Sidebar.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import Posts from './Posts.svelte';
  import Dashboard from './Dashboard.svelte';
  import Calendar from './Calendar.svelte';
  import Stats from './stats/Stats.svelte';
  import WildAudience from './WildAudience.svelte';
  import Quality from './Quality.svelte';
  import Readiness from './Readiness.svelte';
  import Bell from '../ui/Bell.svelte';
  import Team from './Team.svelte';
  import ShareApp from './ShareApp.svelte';
  import Activity from './Activity.svelte';
  import Settings from './Settings.svelte';
  import Account from './Account.svelte';
  import Profile from './Profile.svelte';
  import Site from './Site.svelte';
  import WildSite from './WildSite.svelte';
  import WildMedia from './WildMedia.svelte';
  import Library from './Library.svelte';
  import Pages from './Pages.svelte';
  import Comments from './Comments.svelte';
  import Subscribers from './Subscribers.svelte';
  import NectaResults from './NectaResults.svelte';
  import Ads from './Ads.svelte';
  import SubscriberMoment from '../ui/SubscriberMoment.svelte';
  import { subscriberCounts, watchSubscriberCounts, clearSubscriberCounts, arrivalToShow } from '../lib/subscriberStore';
  import { commentCounts, watchCommentCounts, clearCommentCounts } from '../lib/commentStore';
  import { waiting } from '../lib/comments';
  import Palette from '../ui/Palette.svelte';
  import ShortcutsHelp from '../ui/ShortcutsHelp.svelte';
  import { commandsFor } from '../lib/palette';
  import { matchShortcut } from '../lib/shortcuts';
  import Loader from '../ui/Loader.svelte';
  import { reveal } from '../lib/reveal';
  import UpdateBanner from '../shell/UpdateBanner.svelte';
  import { answerRestart, restartAsk, UPDATE_TEXT, watchUpdates } from '../lib/updates';

  // rise: the shell comes in right after a sign-in (or setup): the sidebar, the top bar, then the page rise in once.
  // Not at launch with a remembered session (the splash reveals the app then) and never after an unlock (the shell
  // stays mounted under the lock).
  let { rise = false }: { rise?: boolean } = $props();
  // the sidebar is left out when it is the drawer (its own transform keeps it out of view)
  const RISE = ['aside.side:not(.drawer)', 'header.topbar', 'main.page'];

  const sections = $derived(navFor($me, undefined, $currentSite));
  const siteHome = $derived(`${$currentSite?.origin ?? 'https://mayobebros.com'}/`);

  // Another website: an open editor saves first (text the server has not taken stays on this computer, under that website, and
  // the person is asked before leaving it); then everything shown from the old website is dropped and the new one loads.
  let switching = $state(false);
  let siteSaid = $state(''); // read out by screen readers: which website the app works on now, or that the change failed
  async function changeSite(id: string) {
    if (switching || id === $siteState.site) return;
    if (mode === 'drawer') drawerOpen = false;
    await leaveThen(async () => {
      switching = true;
      siteSaid = '';
      try {
        const ok = await switchSite(id);
        siteSaid = ok ? SWITCH_TEXT.switched($currentSite?.name ?? '') : SWITCH_TEXT.failed;
        await tick();
        if (ok) document.querySelector<HTMLElement>('.page h1')?.focus({ preventScroll: true });
      } finally {
        switching = false;
      }
    });
  }

  // Sidebar: 'open' or 'rail' on wide windows (remembered under mb-admin-sidebar), a drawer below 1100 px.
  const SIDEBAR_KEY = 'mb-admin-sidebar';
  const SIDE_ID = 'app-sidebar';
  function readSide(): 'open' | 'rail' {
    try {
      return localStorage.getItem(SIDEBAR_KEY) === 'rail' ? 'rail' : 'open';
    } catch {
      return 'open';
    }
  }
  let side = $state<'open' | 'rail'>(readSide());
  const wideQuery = window.matchMedia('(min-width: 1100px)');
  let wide = $state(wideQuery.matches);
  let drawerOpen = $state(false);
  let menuButton: HTMLButtonElement | undefined = $state();
  $effect(() => {
    const follow = () => {
      wide = wideQuery.matches;
      if (wide) drawerOpen = false;
    };
    wideQuery.addEventListener('change', follow);
    return () => wideQuery.removeEventListener('change', follow);
  });
  const mode = $derived<'open' | 'rail' | 'drawer'>(wide ? side : 'drawer');
  const menuLabel = $derived(mode === 'drawer' ? (drawerOpen ? 'Close menu' : 'Open menu') : side === 'open' ? 'Collapse menu' : 'Expand menu');

  function toggleMenu() {
    if (mode === 'drawer') {
      if (drawerOpen) closeDrawer();
      else drawerOpen = true;
      return;
    }
    side = side === 'open' ? 'rail' : 'open';
    try {
      localStorage.setItem(SIDEBAR_KEY, side);
    } catch {
      /* storage off: the choice lasts this session */
    }
  }

  function closeDrawer() {
    if (!drawerOpen) return;
    drawerOpen = false;
    menuButton?.focus({ preventScroll: true });
  }

  // The avatar: the author photo when there is one (read from the server as bytes), else the initial.
  let avatar = $state<string | null>(null);
  $effect(() => {
    const m = $me;
    if (!m?.profile) {
      avatar = null;
      return;
    }
    let live = true;
    void safe(() => cms.call('me.photoGet')).then((r) => {
      if (!live) return;
      avatar = r.ok && r.data instanceof Uint8Array && r.data.byteLength ? dataUrl(r.data) : null;
    });
    return () => {
      live = false;
    };
  });
  function dataUrl(bytes: Uint8Array): string {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:image/webp;base64,${btoa(s)}`;
  }

  // Another page of the menu: an open editor saves first; text the server has not taken stays on this computer, and
  // the person is asked before leaving it (never dropped silently).
  let askLeave = $state<(() => Promise<void>) | null>(null);
  let askPage = $state(false); // the question is about a page whose text is kept nowhere (lib/unsaved.ts)
  async function go(p: Page) {
    if (mode === 'drawer') drawerOpen = false;
    if (p === 'posts' && $screen === p && get(postsBack)) {
      // an editor covers the list: Posts means the list, after the same questions as for any other page
      // the way back can be gone by the time the save is done (another menu item was pressed meanwhile): then Posts is just opened
      await leaveThen(async () => (get(postsBack) ?? (() => show('posts')))());
      return;
    }
    if ($screen === p) {
      // the drawer closed under the focused item: focus goes to the page's heading (never to <body>)
      if (mode === 'drawer') {
        await tick();
        document.querySelector<HTMLElement>('.page h1')?.focus({ preventScroll: true });
      }
      return;
    }
    await leaveThen(() => show(p));
  }

  /** Runs `next` once an open editor has saved; when text is still waiting, asks before leaving it. */
  async function leaveThen(next: () => Promise<void>) {
    const flush = get(editorFlush);
    if (flush && !(await flush().catch(() => false))) {
      askPage = false;
      askLeave = next;
      return;
    }
    if (hasUnsavedPage()) {
      askPage = true;
      askLeave = next;
      return;
    }
    await next();
  }

  // ---------- the Ctrl+K palette and the shortcuts list (spec 5.8) ----------
  let helpOpen = $state(false);
  let pal: ReturnType<typeof Palette> | undefined = $state();
  let reopen = false;
  function paletteClosed() {
    paletteOpen.set(false);
    if (reopen) {
      reopen = false;
      void tick().then(() => paletteOpen.set(true));
    }
  }
  const commands = $derived(
    $paletteOpen
      ? commandsFor($me, $postRows, {
          open: (p) => void go(p),
          edit: (row) => void toPosts({ kind: 'edit', row }),
          newPost: () => void toPosts({ kind: 'new' }),
          setTheme: (p) => themePref.set(p),
          visitSite: () => void window.open(siteHome, '_blank', 'noopener,noreferrer'),
          signOut: () => void signOut(),
          shortcuts: () => (helpOpen = true),
        }, undefined, $currentSite)
      : [],
  );

  // The palette searches the one post list: opened before anything loaded it (or after a failed load), it asks for it.
  $effect(() => {
    if ($paletteOpen && !$postRows.length && ($postsState === 'idle' || $postsState === 'error')) void posts.load();
  });
  const paletteNote = $derived($postsState === 'loading' ? 'Loading posts' : $postsState === 'error' ? 'Showing posts loaded so far' : '');

  // The failed-publish alert (lib/lastPublish.ts): the bell's one item and the red count on Posts while it stands.
  $effect(() => {
    const on = !!$publishAlert;
    badges.update((b) => {
      const { posts: _drop, ...rest } = b;
      return on ? { ...rest, posts: 1 } : rest;
    });
  });

  // Comments from the website: main keeps the counts and says when they move; the Comments item and the bell show them. A notice
  // pressed in the operating system opens the screen. Only owner and admin have the item (a publisher's counts stay none).
  const mayOpenComments = $derived($me?.role === 'owner' || $me?.role === 'admin');
  $effect(() => {
    const stop = watchCommentCounts(cms);
    const open = cms.on('app:open-comments', () => {
      if (mayOpenComments) void go('comments');
    });
    return () => {
      stop();
      open();
      clearCommentCounts();
    };
  });
  $effect(() => {
    const n = mayOpenComments && $commentCounts.state === 'ok' ? waiting($commentCounts) : 0;
    badges.update((b) => {
      const { comments: _drop, ...rest } = b;
      return n > 0 ? { ...rest, comments: n } : rest;
    });
  });

  // New subscribers of the website being worked on (the owner only): the menu's number, the bell's line, and a short moment
  // at the top of the window for each arrival. Main numbers the arrivals, so each is shown once; another website starts afresh.
  const maySeeSubscribers = $derived($me?.role === 'owner');
  let moment = $state<{ arrived: number; total: number; key: number; site: string } | null>(null);
  let shownSeq = 0;
  $effect(() => {
    const stop = watchSubscriberCounts(cms);
    const open = cms.on('app:open-subscribers', () => {
      if (maySeeSubscribers) void go('subscribers');
    });
    return () => {
      stop();
      open();
      clearSubscriberCounts();
    };
  });
  $effect(() => {
    const c = $subscriberCounts;
    if (c.state === 'none') { // signed out, locked away or another website: nothing of before stays
      shownSeq = 0;
      moment = null;
      return;
    }
    const a = maySeeSubscribers ? arrivalToShow(c, shownSeq) : null;
    shownSeq = c.seq;
    if (a) moment = { ...a, key: c.seq, site: untrack(() => $currentSite?.name ?? '') };
  });
  $effect(() => {
    const n = maySeeSubscribers && $subscriberCounts.state === 'ok' ? $subscriberCounts.fresh : 0;
    badges.update((b) => {
      const { subscribers: _drop, ...rest } = b;
      return n > 0 ? { ...rest, subscribers: n } : rest;
    });
  });

  // A pressed notice of NECTA Results opens its screen (the owner, on the website that has it)
  $effect(() => cms.on('app:open-necta', () => {
    if (sections.some((s) => s.items.some((i) => i.id === 'necta'))) void go('necta');
  }));

  // App updates: main tells when the state moves (a new version found, a download done); the banner and the Account card read it.
  $effect(() => watchUpdates(cms));
  const appVersion = (window as unknown as { mayobe?: { version?: string } }).mayobe?.version ?? '';

  /** A post by its slug (the Dashboard, the Calendar, the bell): opened in the editor when it can be; otherwise Posts. */
  // "Open post" (bell, Dashboard, Calendar): waits for the shared list when it is not loaded yet, then opens the post
  let openingPost = $state(false);
  async function openPostBySlug(slug: PostWant) {
    // the post is one of the website shown NOW. If the person changes website while the list is still on its way, the request
    // ends there: the same address on the other website is another post, and must not open in its place.
    const asked = $siteState.turn;
    const row = await findPost(posts, slug, (w) => (openingPost = w));
    if ($siteState.turn !== asked) {
      openingPost = false;
      return;
    }
    if (row) void toPosts({ kind: 'edit', row });
    else void go('posts');
  }

  /** A post (or a new one) from the palette: the open editor saves first (or the person is asked), then Posts opens it. */
  async function toPosts(req: PostRequest) {
    if (mode === 'drawer') drawerOpen = false;
    // also on the Posts screen itself: an open editor saves, closes, and the one asked for opens
    await leaveThen(() => openPosts(req));
  }

  async function openPosts(req: PostRequest) {
    postRequest.set(req);
    if ($screen !== 'posts') openPage('posts');
    await tick();
  }

  function shellKeys(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing) return; // handled already (the editor's text keeps Ctrl+K for its link)
    const id = matchShortcut(e, 'everywhere');
    if (!id) return;
    // Ctrl+K again while the palette falls away: it ends at once and a fresh one opens
    if (id === 'palette' && $paletteOpen && pal?.isClosing()) {
      e.preventDefault();
      reopen = true;
      pal.hurry();
      return;
    }
    // another dialog open (a question, the publish dialog, the lock): it keeps the keyboard
    if (document.querySelector('dialog[open]') || $paletteOpen || helpOpen) return;
    e.preventDefault();
    if (id === 'palette') paletteOpen.set(true);
    else if (id === 'help') helpOpen = true;
  }

  async function show(p: Page) {
    openPage(p);
    await tick();
    document.querySelector<HTMLElement>('.page h1')?.focus({ preventScroll: true });
  }

  let asking = $state(false);
  let leaving = $state(false);

  // Sign out: the open editor saves first; text the server could not take is kept on this computer only after a
  // warning, and on yes every stored draft text is cleared (the next person on this computer must not get it).
  async function signOut() {
    if (leaving) return;
    leaving = true;
    try {
      const flush = get(editorFlush);
      // false: text is still waiting (a new post the server never took has no stored copy to look for)
      const done = flush ? await flush().catch(() => false) : true;
      if (!done || hasUnsaved() || hasUnsavedPage()) {
        asking = true;
        return;
      }
      await finish();
    } finally {
      leaving = false;
    }
  }

  async function finish() {
    clearAllDrafts();
    await safe(() => cms.call('auth.logout'));
    signedOut();
  }

  function answer(yes: boolean) {
    asking = false;
    if (yes) void finish();
  }
</script>

<svelte:window onkeydown={shellKeys} />

<div class="shell" use:reveal={{ off: !rise, pick: RISE, step: 60 }}>
  <TopBar role={$me?.role ?? ''} site={$currentSite} {menuLabel} menuExpanded={mode === 'drawer' ? drawerOpen : side === 'open'} menuControls={SIDE_ID}
    onMenu={toggleMenu} onSearch={() => paletteOpen.set(true)} connection={$connection} bind:menuButton>
    {#snippet bell()}<Bell items={$publishAlert ? [$publishAlert] : []} onOpen={openPostBySlug} comments={mayOpenComments && $commentCounts.state === 'ok' ? $commentCounts : null} onComments={() => void go('comments')}
      subscribers={maySeeSubscribers && $subscriberCounts.state === 'ok' ? $subscriberCounts.fresh : 0} onSubscribers={() => void go('subscribers')} />{/snippet}
  </TopBar>
  <div class="body {mode}">
    <Sidebar id={SIDE_ID} {sections} current={$screen} {mode} {drawerOpen} badges={$badges} role={$me?.role ?? ''}
      name={$me?.profile?.name ?? $me?.name ?? ''} {avatar} pref={$themePref} {leaving} version={appVersion}
      sites={$siteState.sites} site={$siteState.site} siteBusy={switching} {siteHome} onSite={(s) => void changeSite(s)}
      onGo={(p) => void go(p)} onClose={closeDrawer} onPref={(p) => themePref.set(p)} onSignOut={signOut} />
    <p class="visually-hidden" role="status" data-testid="site-said">{siteSaid}</p>
    <main class="page">
      {#if $connection === 'offline'}
        <p class="offline" role="status">Offline. The CMS server cannot be reached.</p>
      {/if}
      <!-- not a second "Loading posts" status where the page's own loader already says it (both wait for the same list) -->
      {#if openingPost}<Loader class="opening" label="Loading posts" size="sm" inline data-testid="opening-post"
        status={$screen !== 'dashboard' && $screen !== 'calendar'} />{/if}
      <!-- another website: the open screen starts again, so nothing it loaded from the other website stays on show. The key is
           the turn (main's number for this choice of website, lib/sites.ts): every screen below takes its own bridge for that
           turn as it is made (lib/cms.ts siteCms), so a screen must never live through a change of turn. -->
      {#key `${$siteState.site ?? ''}@${$siteState.turn}`}
      {#if $screen === 'dashboard'}
        <Dashboard onGo={(p) => void go(p)} onNewPost={() => void toPosts({ kind: 'new' })} onOpenPost={openPostBySlug} />
      {:else if $screen === 'calendar'}
        <Calendar onOpenPost={openPostBySlug} />
      {:else if $screen === 'stats'}
        {#if $currentSite && !$currentSite.features.includes('stats')}<WildAudience />{:else}<Stats />{/if}
      {:else if $screen === 'quality'}
        <Quality onOpenPost={openPostBySlug} />
      {:else if $screen === 'readiness'}
        <Readiness onGo={(p) => void go(p)} />
      {:else if $screen === 'team'}
        <Team />
      {:else if $screen === 'share'}
        <ShareApp />
      {:else if $screen === 'activity'}
        <Activity />
      {:else if $screen === 'settings'}
        <Settings />
      {:else if $screen === 'account'}
        <Account />
      {:else if $screen === 'site'}
        <!-- a website of the "wildlife" kind has its own settings (its own files and groups) -->
        {#if $currentSite?.kind === 'wildlife'}<WildSite />{:else}<Site />{/if}
      {:else if $screen === 'media'}
        <WildMedia />
      {:else if $screen === 'library'}
        <Library />
      {:else if $screen === 'pages'}
        <Pages />
      {:else if $screen === 'comments'}
        <Comments />
      {:else if $screen === 'subscribers'}
        <Subscribers />
      {:else if $screen === 'necta'}
        <NectaResults />
      {:else if $screen === 'ads'}
        <Ads />
      {:else if $screen === 'profile'}
        <Profile />
      {:else}
        <Posts />
      {/if}
      {/key}
    </main>
  </div>
</div>
<UpdateBanner />
{#if $restartAsk}
  <ConfirmDialog title={UPDATE_TEXT.unsavedTitle} text={UPDATE_TEXT.unsaved} confirmLabel={UPDATE_TEXT.restartAnyway} onConfirm={() => void answerRestart(cms, true)} onCancel={() => void answerRestart(cms, false)} />
{/if}
{#if askLeave}
  <ConfirmDialog title={askPage ? UNSAVED_TEXT.title : 'Leave?'} text={askPage ? UNSAVED_TEXT.text : AUTOSAVE_TEXT.leave} confirmLabel={UNSAVED_TEXT.leave} onConfirm={() => { const next = askLeave; askLeave = null; if (next) void next(); }} onCancel={() => (askLeave = null)} />
{/if}
{#if $paletteOpen}
  <Palette bind:this={pal} {commands} note={paletteNote} onClose={paletteClosed} />
{/if}
{#if helpOpen}
  <ShortcutsHelp onClose={() => (helpOpen = false)} />
{/if}
{#if asking}
  <ConfirmDialog title="Sign out?" text={AUTOSAVE_TEXT.signOut} confirmLabel="Sign out" onConfirm={() => answer(true)} onCancel={() => answer(false)} />
{/if}

{#if moment && !$locked}
  {#key moment.key}
    <SubscriberMoment arrived={moment.arrived} total={moment.total} site={moment.site} onOpen={() => void go('subscribers')} onDone={() => (moment = null)} />
  {/key}
{/if}

<style>
  .shell { min-height: 100vh; }
  .body { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; }
  .body.drawer { grid-template-columns: minmax(0, 1fr); }
  /* inside the page column, so the sidebar (and Sign out) keeps its height */
  .offline {
    margin: -1rem 0 1.25rem; padding: 0.5rem 1rem; font-size: 0.875rem; font-weight: 500; text-align: center; color: var(--t-text);
    background: var(--t-danger-bg); border: 1px solid var(--t-hairline); border-radius: var(--radius-sm);
  }
  .page > :global(.mbl-loader.opening) { display: flex; justify-content: flex-start; margin: -1rem 0 1.25rem; }
  .page { min-width: 0; padding: 2.25rem 2.75rem 3.5rem; }
  @media (prefers-reduced-motion: no-preference) {
    /* the parts of a page arrive one after another, top first (the fifth and later ones together) */
    .page > :global(*) { animation: shell-rise var(--dur-enter) var(--ease) backwards; animation-delay: calc((min(sibling-index(), 5) - 1) * 24ms); }
  }
  @keyframes shell-rise { from { opacity: 0; transform: translateY(10px); } }
  .page :global(h1) { margin: 0 0 0.25rem; font-family: var(--font-display); font-size: var(--fs-title); font-weight: 500; line-height: var(--lh-tight); letter-spacing: -0.015em; }
  .page :global(h1:focus) { outline: none; }
  .page :global(h2) { margin: 0 0 0.75rem; font-size: var(--fs-section); font-weight: 600; line-height: var(--lh-snug); letter-spacing: -0.005em; }
  /* cards: the card colour, a hairline and soft depth. A default with no weight of its own (:where), so a screen's own
     rule for its card (no padding for a list that runs edge to edge) always wins, whatever order the styles load in. */
  :global(:where(.page .card)) {
    padding: 1.5rem; min-width: 0; border-radius: var(--radius);
    background: var(--t-surface); border: 1px solid var(--t-hairline); box-shadow: var(--shadow-rest);
  }
  .page :global(.table) { width: 100%; border-collapse: collapse; font-size: 0.9375rem; }
  .page :global(.table th) {
    text-align: left; font-size: 0.8125rem; font-weight: 500; color: var(--t-text-muted);
    padding: 0.75rem 0.75rem; border-bottom: 1px solid var(--t-hairline);
  }
  .page :global(.table td) { padding: 0.75rem 0.75rem; border-bottom: 1px solid var(--t-hairline); vertical-align: top; color: var(--t-text); overflow-wrap: break-word; }
  .page :global(.table tbody tr:last-child td) { border-bottom: 0; }
  .page :global(.muted) { color: var(--text-3); font-size: 0.875rem; }
  .page :global(.tag) { display: inline-block; padding: 0.125rem 0.5rem; border-radius: 6px; font-size: 0.8125rem; font-weight: 500; background: var(--bg-alt); color: var(--text-2); border: 1px solid var(--line-soft); }
  .page :global(.tag.on) { color: var(--ok); }
  .page :global(.tag.off) { color: var(--err); }
  .page :global(.btn-sm) { min-height: 2rem; padding: 0.25rem 0.75rem; font-size: 0.875rem; white-space: nowrap; }
  .page :global(.nowrap) { white-space: nowrap; }
  .page :global(.btn-danger) { background: var(--surface); color: var(--err); border-color: var(--err); }
  .page :global(.btn-danger:hover:not(:disabled)) { background: var(--bg-alt); }
</style>
