<script lang="ts">
  // The app once setup is done: a left menu (Posts, Team, Activity, Account, Sign out) and the open page beside it.
  // Team and Activity are in the menu only for the owner (the server refuses them to everyone else anyway).
  import { tick } from 'svelte';
  import { get } from 'svelte/store';
  import { cms, safe } from '../lib/cms';
  import { me, screen, signedOut, openPage, mayOpen, editorFlush, type Page } from '../lib/stores';
  import { AUTOSAVE_TEXT, clearAllDrafts, hasUnsaved } from '../lib/autosave';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import Posts from './Posts.svelte';
  import Team from './Team.svelte';
  import Activity from './Activity.svelte';
  import Account from './Account.svelte';

  const ITEMS: { id: Page; label: string }[] = [
    { id: 'posts', label: 'Posts' },
    { id: 'team', label: 'Team' },
    { id: 'activity', label: 'Activity' },
    { id: 'account', label: 'Account' },
  ];
  const items = $derived(ITEMS.filter((i) => mayOpen($me, i.id)));

  // Another page of the menu: an open editor saves first; text the server has not taken stays on this computer, and
  // the person is asked before leaving it (never dropped silently).
  let askLeave = $state<Page | null>(null);
  async function go(p: Page) {
    if ($screen === p) return;
    const flush = get(editorFlush);
    if (flush && !(await flush().catch(() => false))) {
      askLeave = p;
      return;
    }
    await show(p);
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
      if (!done || hasUnsaved()) {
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

<div class="app">
  <aside class="side">
    <p class="brand">Mayobe Bros Admin</p>
    <nav aria-label="Main">
      <ul>
        {#each items as i (i.id)}
          <li>
            <button type="button" class="nav-item" aria-current={$screen === i.id ? 'page' : undefined} onclick={() => go(i.id)}>{i.label}</button>
          </li>
        {/each}
      </ul>
    </nav>
    <div class="who">
      <p class="who-name">{$me?.profile?.name ?? $me?.name ?? ''}</p>
      <p class="who-role">{$me?.role ?? ''}</p>
      <button type="button" class="btn btn-secondary btn-block" onclick={signOut} disabled={leaving}>Sign out</button>
    </div>
  </aside>
  <main class="page">
    {#if $screen === 'team'}
      <Team />
    {:else if $screen === 'activity'}
      <Activity />
    {:else if $screen === 'account'}
      <Account />
    {:else}
      <Posts />
    {/if}
  </main>
</div>
{#if askLeave}
  <ConfirmDialog title="Leave?" text={AUTOSAVE_TEXT.leave} confirmLabel="Leave" onConfirm={() => { const p = askLeave; askLeave = null; if (p) void show(p); }} onCancel={() => (askLeave = null)} />
{/if}
{#if asking}
  <ConfirmDialog title="Sign out?" text={AUTOSAVE_TEXT.signOut} confirmLabel="Sign out" onConfirm={() => answer(true)} onCancel={() => answer(false)} />
{/if}

<style>
  .app { display: grid; grid-template-columns: 14rem minmax(0, 1fr); min-height: 100vh; }
  .side {
    position: sticky; top: 0; height: 100vh; display: flex; flex-direction: column; gap: 1.5rem;
    padding: 1.5rem 1rem; background: var(--surface); border-right: 1px solid var(--line-soft);
  }
  .side .brand { padding: 0 0.6rem; }
  nav ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 0.2rem; }
  .nav-item {
    width: 100%; text-align: left; padding: 0.55rem 0.75rem; font: inherit; font-weight: 600; color: var(--text-2);
    background: none; border: 0; border-radius: 8px; cursor: pointer;
  }
  .nav-item:hover { background: var(--bg-alt); color: var(--text); }
  .nav-item[aria-current='page'] { background: var(--soft); color: var(--text); }
  .who { margin-top: auto; display: grid; gap: 0.15rem; padding: 0 0.6rem; }
  .who-name { margin: 0; font-weight: 700; color: var(--text); overflow-wrap: anywhere; }
  .who-role { margin: 0 0 0.75rem; font-size: 0.8125rem; color: var(--text-3); text-transform: capitalize; }
  .page { min-width: 0; padding: 2rem 2.5rem 3rem; }
  .page :global(h1) { margin: 0 0 0.35rem; font-size: 1.6rem; line-height: 1.2; }
  .page :global(h1:focus) { outline: none; }
  .page :global(h2) { margin: 0 0 0.75rem; font-size: 1.15rem; line-height: 1.3; }
  .page :global(.card) { padding: 1.5rem; background: var(--surface); border: 1px solid var(--line-soft); border-radius: var(--radius); min-width: 0; }
  .page :global(.table) { width: 100%; border-collapse: collapse; font-size: 0.9375rem; }
  .page :global(.table th) { text-align: left; font-size: 0.8125rem; font-weight: 700; color: var(--text-3); padding: 0.5rem 0.75rem; border-bottom: 1px solid var(--line); }
  .page :global(.table td) { padding: 0.6rem 0.75rem; border-bottom: 1px solid var(--line-soft); vertical-align: top; color: var(--text-2); overflow-wrap: break-word; }
  .page :global(.muted) { color: var(--text-3); font-size: 0.875rem; }
  .page :global(.tag) { display: inline-block; padding: 0.1rem 0.5rem; border-radius: 999px; font-size: 0.8125rem; font-weight: 600; background: var(--bg-alt); color: var(--text-2); border: 1px solid var(--line-soft); }
  .page :global(.tag.on) { color: var(--ok); }
  .page :global(.tag.off) { color: var(--err); }
  .page :global(.btn-sm) { min-height: 2rem; padding: 0.3rem 0.75rem; font-size: 0.875rem; white-space: nowrap; }
  .page :global(.nowrap) { white-space: nowrap; }
  .page :global(.btn-danger) { background: var(--surface); color: var(--err); border-color: var(--err); }
  .page :global(.btn-danger:hover:not(:disabled)) { background: var(--bg-alt); }
</style>
