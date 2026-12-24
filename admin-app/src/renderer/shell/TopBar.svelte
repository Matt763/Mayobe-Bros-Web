<script lang="ts">
  // The top bar (56 px): menu button, the logo of the website being worked on (the first website's wordmark, or another
  // website's round logo and name, so someone who works on one website only sees that one), "CMS", the role (a quiet tag that never shrinks, so it is never
  // clipped), then on the right the search button (opens the Ctrl+K palette), the connection state when it is lost, and
  // the alerts bell.
  import type { Snippet } from 'svelte';
  import logo from '@siteimg/logo-500.webp';
  import Icon from '../ui/Icon.svelte';
  import { shortcutHint } from '../lib/shortcuts';
  import type { Connection } from '../lib/cms';
  import { siteLogo } from './siteLogos';

  let { role, site = null, menuLabel, menuExpanded, menuControls, onMenu, onSearch, connection, bell, menuButton = $bindable() }: {
    role: string;
    /** The website being worked on; null (a server without a list) or the first website: the wordmark. */
    site?: { id: string; name: string } | null;
    menuLabel: string;
    menuExpanded: boolean;
    menuControls: string;
    onMenu: () => void;
    onSearch?: () => void;
    connection: Connection;
    bell?: Snippet;
    menuButton?: HTMLButtonElement;
  } = $props();

  const BADGE: Record<string, string> = { owner: 'CEO', admin: 'Admin', publisher: 'Publisher' };
  const badge = $derived(BADGE[role] ?? '');
  const other = $derived(site && site.id !== 'mayobe' ? site : null);
  const mark = $derived(other ? siteLogo(other.id) : null);
</script>

<header class="topbar">
  <button bind:this={menuButton} type="button" class="icon-btn" aria-label={menuLabel} aria-expanded={menuExpanded}
    aria-controls={menuControls} title={menuLabel} onclick={onMenu}>
    <Icon name="menu" size={18} />
  </button>
  <span class="brand">
    {#if other}
      <span class="site" data-testid="topbar-site">{#if mark}<img class="round" src={mark} alt="" width="24" height="24" />{/if}<span class="site-name">{other.name}</span></span>
    {:else}
      <span class="logo"><img src={logo} alt="Mayobe Bros" width="122" height="24" /></span>
    {/if}
    <span class="cms">CMS</span>
    {#if badge}<span class="badge" data-testid="role-badge">{badge}</span>{/if}
  </span>
  <span class="grow"></span>
  {#if onSearch}
    <button type="button" class="search" onclick={onSearch} title="Go to a page, find a post, run an action ({shortcutHint('palette')})"><Icon name="search" size={16} /><span>Search</span><kbd>{shortcutHint('palette')}</kbd></button>
  {/if}
  {#if connection === 'offline'}
    <span class="conn off" title="Last request failed"><span class="dot" aria-hidden="true"></span>Offline</span>
  {/if}
  {#if bell}{@render bell()}{/if}
</header>

<style>
  .topbar {
    position: sticky; top: 0; z-index: 40; height: var(--topbar-h); display: flex; align-items: center; gap: 0.75rem; padding: 0 1rem 0 0.75rem;
    background: var(--t-bar); border-bottom: 1px solid var(--t-hairline);
  }
  .icon-btn {
    display: grid; place-items: center; width: 2.5rem; height: 2.5rem; flex: none; border: 0; border-radius: var(--radius-sm); background: none;
    color: var(--t-text); cursor: pointer;
  }
  .icon-btn:hover { background: var(--t-hover); }
  .icon-btn:focus-visible, .search:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .brand { display: flex; align-items: center; gap: 0.5rem; min-width: 0; flex: none; }
  .logo { display: grid; place-items: center; padding: 0 0.25rem; }
  .logo img { display: block; height: 24px; width: auto; }
  .site { display: flex; align-items: center; gap: 0.5rem; min-width: 0; padding: 0 0.25rem; }
  .round { display: block; width: 24px; height: 24px; border-radius: 50%; flex: none; }
  .site-name { font-family: var(--font-display); font-weight: 500; font-size: 1.125rem; letter-spacing: -0.01em; color: var(--t-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 16rem; }
  @media (max-width: 30rem) { .site-name { display: none; } }
  .cms { font-weight: 500; font-size: 0.9375rem; color: var(--t-text); }
  .badge {
    flex: none; white-space: nowrap; padding: 0 0.5rem; border-radius: 6px; font-size: 0.75rem; font-weight: 500; line-height: 1.25rem;
    color: var(--t-text-muted); border: 1px solid var(--t-hairline);
  }
  .grow { flex: 1; min-width: 0; }
  .search {
    display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.25rem; padding: 0.25rem 0.5rem 0.25rem 0.75rem; font: inherit; font-size: 0.875rem;
    color: var(--t-text-muted); background: var(--t-surface); border: 1px solid var(--t-border); border-radius: var(--radius-sm); cursor: pointer;
  }
  .search:hover { color: var(--t-text); }
  kbd { font: inherit; font-size: 0.75rem; padding: 0 0.375rem; border: 1px solid var(--t-hairline); border-radius: 4px; }
  .conn { display: inline-flex; align-items: center; gap: 0.5rem; font-size: 0.8125rem; font-weight: 500; white-space: nowrap; }
  .conn .dot { width: 0.5rem; height: 0.5rem; border-radius: 50%; background: currentColor; }
  .off { color: var(--t-danger); }
</style>
