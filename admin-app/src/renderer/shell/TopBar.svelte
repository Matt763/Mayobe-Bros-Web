<script lang="ts">
  // The top bar (56 px, old panel): menu button, the site's logo, "CMS" in the role colour, the role badge (never
  // clipped: it never shrinks), then on the right the search button (opens the Ctrl+K palette), the connection state and
  // the alerts bell (a slot, filled by a later task).
  import type { Snippet } from 'svelte';
  import logo from '@siteimg/logo-500.webp';
  import Icon from '../ui/Icon.svelte';
  import { shortcutHint } from '../lib/shortcuts';
  import type { Connection } from '../lib/cms';

  let { role, menuLabel, menuExpanded, menuControls, onMenu, onSearch, connection, bell, menuButton = $bindable() }: {
    role: string;
    menuLabel: string;
    menuExpanded: boolean;
    menuControls: string;
    onMenu: () => void;
    onSearch?: () => void;
    connection: Connection;
    bell?: Snippet;
    menuButton?: HTMLButtonElement;
  } = $props();

  const BADGE: Record<string, string> = { owner: 'CEO', admin: 'ADMIN', publisher: 'PUBLISHER' };
  const badge = $derived(BADGE[role] ?? '');
</script>

<header class="topbar">
  <button bind:this={menuButton} type="button" class="icon-btn" aria-label={menuLabel} aria-expanded={menuExpanded}
    aria-controls={menuControls} title={menuLabel} onclick={onMenu}>
    <Icon name="menu" size={20} />
  </button>
  <span class="brand">
    <span class="logo"><img src={logo} alt="Mayobe Bros" width="122" height="24" /></span>
    <span class="cms">CMS</span>
    {#if badge}<span class="badge" data-testid="role-badge">{badge}</span>{/if}
  </span>
  <span class="grow"></span>
  {#if onSearch}
    <button type="button" class="search" onclick={onSearch} title="Go to a page, find a post, run an action ({shortcutHint('palette')})"><Icon name="search" size={16} /><span>Search</span><kbd>{shortcutHint('palette')}</kbd></button>
  {/if}
  {#if connection === 'live'}
    <span class="conn live" title="Last request reached the CMS server"><span class="dot" aria-hidden="true"></span>Live</span>
  {:else if connection === 'offline'}
    <span class="conn off" title="Last request failed"><span class="dot" aria-hidden="true"></span>Offline</span>
  {/if}
  {#if bell}{@render bell()}{/if}
</header>

<style>
  .topbar {
    position: sticky; top: 0; z-index: 40; height: var(--topbar-h); display: flex; align-items: center; gap: 0.75rem; padding: 0 1rem 0 0.6rem;
    background: var(--t-bar); backdrop-filter: blur(20px) saturate(180%); border-bottom: 1px solid var(--t-hairline);
  }
  .icon-btn {
    display: grid; place-items: center; width: 2.5rem; height: 2.5rem; flex: none; border: 0; border-radius: 10px; background: none;
    color: var(--t-text); cursor: pointer;
  }
  .icon-btn:hover { background: var(--t-accent-soft); }
  .icon-btn:focus-visible, .search:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .brand { display: flex; align-items: center; gap: 0.6rem; min-width: 0; flex: none; }
  .logo {
    display: grid; place-items: center; padding: 0.2rem 0.55rem; border-radius: 10px; background: var(--t-surface-strong);
    border: 1px solid var(--t-hairline);
  }
  .logo img { display: block; height: 24px; width: auto; }
  .cms { font-weight: 800; font-size: 0.9375rem; letter-spacing: 0.04em; color: var(--t-nav-active); }
  .badge {
    flex: none; white-space: nowrap; padding: 0.12rem 0.6rem; border-radius: 999px; font-size: 0.6875rem; font-weight: 800;
    letter-spacing: 0.08em; background: var(--t-badge); color: var(--t-accent-text);
  }
  .grow { flex: 1; min-width: 0; }
  .search {
    display: inline-flex; align-items: center; gap: 0.5rem; padding: 0.35rem 0.6rem 0.35rem 0.75rem; font: inherit; font-size: 0.875rem;
    color: var(--t-text-muted); background: var(--t-surface-strong); border: 1px solid var(--t-border); border-radius: 10px; cursor: pointer;
  }
  kbd { font: inherit; font-size: 0.75rem; padding: 0 0.35rem; border: 1px solid var(--t-hairline); border-radius: 5px; }
  .conn { display: inline-flex; align-items: center; gap: 0.4rem; font-size: 0.8125rem; font-weight: 600; white-space: nowrap; }
  .conn .dot { width: 0.5rem; height: 0.5rem; border-radius: 50%; background: currentColor; }
  .live { color: var(--t-ok); }
  .off { color: var(--t-danger); }
</style>
