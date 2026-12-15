<script lang="ts">
  // The role sidebar (old panel drawer, look-report "(a)"): the owner's FULL ACCESS strip, sections with 11 px labels and
  // a hairline, items with a 3 px accent bar when active and red count pills, and the footer card (avatar, name, role
  // chip, Light / Dark / System, Visit site, Sign out).
  // Modes: 'open' (256 px, beside the page), 'rail' (64 px, icons with a tooltip and an accessible name), 'drawer'
  // (below 1100 px: slides in over a scrim, focus kept inside, Esc or the scrim closes it; Shell returns the focus).
  import { tick } from 'svelte';
  import Icon from '../ui/Icon.svelte';
  import type { IconName } from '../ui/icons';
  import type { NavSection } from './nav';
  import type { Page } from '../lib/pages';
  import type { Pref } from '../theme/tokens';

  let {
    id, sections, current, mode, drawerOpen, badges, role, name, avatar, pref, leaving, version = '',
    onGo, onClose, onPref, onSignOut,
  }: {
    id: string;
    sections: NavSection[];
    current: string;
    mode: 'open' | 'rail' | 'drawer';
    drawerOpen: boolean;
    badges: Partial<Record<Page, number>>;
    role: string;
    name: string;
    avatar: string | null;
    pref: Pref;
    leaving: boolean;
    /** The app's version, shown small at the foot of the menu. */
    version?: string;
    onGo: (p: Page) => void;
    onClose: () => void;
    onPref: (p: Pref) => void;
    onSignOut: () => void;
  } = $props();

  const ROLE: Record<string, { word: string; icon: IconName }> = {
    owner: { word: 'CEO', icon: 'crown' },
    admin: { word: 'Admin', icon: 'shield' },
    publisher: { word: 'Publisher', icon: 'pen-line' },
  };
  const roleLook = $derived(ROLE[role] ?? { word: role, icon: 'circle-user' as IconName });
  const PREFS: { id: Pref; label: string; icon: IconName }[] = [
    { id: 'light', label: 'Light', icon: 'sun' },
    { id: 'dark', label: 'Dark', icon: 'moon' },
    { id: 'system', label: 'System', icon: 'monitor' },
  ];
  const prefNow = $derived(PREFS.find((p) => p.id === pref) ?? PREFS[2]);
  const prefNext = $derived(PREFS[(PREFS.indexOf(prefNow) + 1) % PREFS.length]);
  const initial = $derived(([...name.trim()][0] ?? '?').toUpperCase());

  const rail = $derived(mode === 'rail');
  const drawer = $derived(mode === 'drawer');
  const hidden = $derived(drawer && !drawerOpen);

  let aside: HTMLElement | undefined = $state();
  const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled])';

  // the drawer opens: focus goes to the open page's item (or the first one)
  $effect(() => {
    if (drawer && drawerOpen) {
      void tick().then(() => {
        const el = aside?.querySelector<HTMLElement>('[aria-current="page"]') ?? aside?.querySelector<HTMLElement>(FOCUSABLE);
        el?.focus({ preventScroll: true });
      });
    }
  });

  function onKey(e: KeyboardEvent) {
    if (!drawer || !drawerOpen || !aside) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const f = [...aside.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!f.length) return;
    const first = f[0];
    const last = f[f.length - 1];
    if (e.shiftKey && (document.activeElement === first || !aside.contains(document.activeElement))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || !aside.contains(document.activeElement))) {
      e.preventDefault();
      first.focus();
    }
  }
</script>

{#if drawer && drawerOpen}
  <div class="scrim" aria-hidden="true" onclick={onClose}></div>
{/if}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<aside bind:this={aside} {id} class="side {mode}" class:shut={hidden} inert={hidden} aria-label="Menu"
  role={drawer ? 'dialog' : undefined} aria-modal={drawer && drawerOpen ? 'true' : undefined} onkeydown={onKey}>
  {#if drawer}
    <div class="drawer-head">
      <span class="drawer-title" aria-hidden="true">Menu</span>
      <button type="button" class="close" aria-label="Close menu" title="Close menu" onclick={onClose}><Icon name="x" size={18} /></button>
    </div>
  {/if}
  {#if role === 'owner'}
    <p class="full" title="Full access"><span class="fdot" aria-hidden="true"></span><span class="ftext">Full access</span></p>
  {/if}

  <nav aria-label="Main" class="nav">
    {#each sections as s (s.label)}
      <p class="sec" aria-hidden="true"><span>{s.label}</span></p>
      <ul aria-label={s.label}>
        {#each s.items as i (i.id)}
          {@const n = badges[i.id] ?? 0}
          <li>
            <button type="button" class="item" aria-current={current === i.id ? 'page' : undefined} aria-label={i.label}
              aria-describedby={n > 0 ? `${id}-n-${i.id}` : undefined} title={rail ? i.label : undefined} onclick={() => onGo(i.id)}>
              <Icon name={i.icon} size={16} />
              <span class="label">{i.label}</span>
              {#if n > 0}<span class="count" aria-hidden="true">{n > 99 ? '99+' : n}</span><span id="{id}-n-{i.id}" hidden>{n} new</span>{/if}
            </button>
          </li>
        {/each}
      </ul>
    {/each}
  </nav>

  <div class="foot glass">
    <div class="who">
      {#if avatar}
        <img class="avatar" src={avatar} alt="" width="36" height="36" />
      {:else}
        <span class="avatar initial" aria-hidden="true">{initial}</span>
      {/if}
      <div class="who-text">
        <p class="who-name" title={name}>{name}</p>
        <p class="role-chip"><Icon name={roleLook.icon} size={12} />{roleLook.word}</p>
      </div>
    </div>
    {#if rail}
      <button type="button" class="tool" aria-label="Theme: {prefNow.label}. Switch to {prefNext.label}" title="Theme: {prefNow.label}"
        onclick={() => onPref(prefNext.id)}><Icon name={prefNow.icon} size={16} /></button>
    {:else}
      <fieldset class="seg">
        <legend class="visually-hidden">Theme</legend>
        {#each PREFS as p (p.id)}
          <label class:on={pref === p.id}>
            <input type="radio" name="{id}-theme" value={p.id} checked={pref === p.id} onchange={() => onPref(p.id)} />
            <Icon name={p.icon} size={14} /><span>{p.label}</span>
          </label>
        {/each}
      </fieldset>
    {/if}
    <div class="tools">
      <a class="tool" href="https://mayobebros.com/" target="_blank" rel="noopener noreferrer" aria-label={rail ? 'Visit site' : undefined}
        title={rail ? 'Visit site' : undefined}><Icon name="house" size={16} /><span class="label">Visit site</span></a>
      <button type="button" class="tool out" onclick={onSignOut} disabled={leaving} aria-label={rail ? 'Sign out' : undefined}
        title={rail ? 'Sign out' : undefined}><Icon name="log-out" size={16} /><span class="label">Sign out</span></button>
    </div>
    {#if version && !rail}<p class="ver" data-testid="app-version">Version {version}</p>{/if}
  </div>
</aside>

<style>
  .side {
    position: sticky; top: var(--topbar-h); height: calc(100vh - var(--topbar-h)); width: 256px; display: flex; flex-direction: column; gap: 0.75rem;
    padding: 0.85rem 0.75rem 0.85rem; background: var(--t-side); border-right: 1px solid var(--t-hairline); overflow: hidden;
    /* open <-> rail snaps (no width animation: motion is transform and opacity only); the words fade in instead */
  }
  .side.rail { width: 64px; padding-inline: 0.5rem; }
  .side.drawer {
    position: fixed; left: 0; top: 0; bottom: 0; height: 100vh; z-index: 60; padding-top: 1rem; box-shadow: var(--t-shadow-lg);
    backdrop-filter: blur(20px) saturate(180%); transition: transform 0.3s ease;
  }
  .side.drawer.shut { transform: translateX(-100%); visibility: hidden; transition: transform 0.3s ease, visibility 0s linear 0.3s; }
  .drawer-head { display: flex; align-items: center; justify-content: space-between; flex: none; padding-left: 0.7rem; }
  .drawer-title { font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--t-text-muted); }
  .close {
    display: grid; place-items: center; width: 2.25rem; height: 2.25rem; border: 0; border-radius: 9px; background: none;
    color: var(--t-text); cursor: pointer;
  }
  .close:hover { background: var(--t-accent-soft); }
  .close:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 1px; }
  .scrim { position: fixed; inset: 0; z-index: 55; background: var(--t-scrim); }
  .ver { margin: 0.5rem 0 0; font-size: 0.75rem; color: var(--t-text-muted); text-align: center; }

  .full {
    display: flex; align-items: center; gap: 0.5rem; margin: 0; padding: 0.45rem 0.7rem; border-radius: 8px; flex: none;
    background: var(--t-accent-soft); color: var(--t-nav-active); font-size: 11px; font-weight: 800; letter-spacing: 0.12em;
    text-transform: uppercase; white-space: nowrap; overflow: hidden;
  }
  .fdot { width: 0.45rem; height: 0.45rem; border-radius: 50%; background: var(--t-accent); flex: none; }
  .rail .full { justify-content: center; padding-inline: 0; }
  .rail .ftext { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  @media (prefers-reduced-motion: no-preference) {
    .full { animation: sb-full-in 0.45s ease-out both; }
    .fdot { animation: sb-full-pulse 0.45s ease-in-out 0.45s 1; }
    .side:not(.rail) .label, .side:not(.rail) .sec span, .side:not(.rail) .who-text { animation: sb-label-in 0.2s ease-out backwards; }
  }
  @keyframes sb-full-in { from { opacity: 0; transform: translateY(-6px); } }
  @keyframes sb-label-in { from { opacity: 0; } }
  @keyframes sb-full-pulse { 50% { transform: scale(1.8); opacity: 0.55; } }

  .nav { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; scrollbar-width: thin; }
  .sec {
    display: flex; align-items: center; gap: 0.6rem; margin: 0.9rem 0 0.3rem; padding: 0 0.7rem; font-size: 11px; font-weight: 700;
    letter-spacing: 0.12em; text-transform: uppercase; color: var(--t-text-muted); white-space: nowrap;
  }
  .sec:first-child { margin-top: 0.2rem; }
  .sec::after { content: ''; flex: 1; height: 1px; background: var(--t-hairline); }
  .rail .sec { padding: 0; height: 1px; margin: 0.6rem 0.4rem; }
  .rail .sec span { display: none; }
  ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 2px; }
  .item {
    position: relative; width: 100%; display: flex; align-items: center; gap: 0.65rem; padding: 0.5rem 0.65rem 0.5rem 0.75rem;
    font: inherit; font-size: 0.875rem; font-weight: 500; color: var(--t-nav-text); background: none; border: 0; border-radius: 10px;
    cursor: pointer; text-align: left; /* no colour transition: motion is transform and opacity only */
  }
  .item:hover { color: var(--t-nav-hover); background: var(--t-accent-soft); }
  .item[aria-current='page'] { color: var(--t-nav-active); background: var(--t-nav-active-bg); font-weight: 600; }
  .item[aria-current='page']::before {
    content: ''; position: absolute; left: 0; top: 0.4rem; bottom: 0.4rem; width: 3px; border-radius: 3px; background: var(--t-accent);
  }
  .item:focus-visible, .tool:focus-visible, .seg label:focus-within { outline: 2px solid var(--t-focus); outline-offset: 1px; }
  .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .count {
    flex: none; min-width: 1.25rem; padding: 0 0.35rem; border-radius: 999px; font-size: 0.6875rem; font-weight: 700; text-align: center;
    color: var(--t-danger); background: var(--t-danger-bg);
  }
  .rail .item { justify-content: center; padding-inline: 0; }
  .rail .item .label { display: none; }
  .rail .count { position: absolute; top: 0; right: 0; }

  .foot { flex: none; display: grid; gap: 0.55rem; padding: 0.7rem; border-radius: 14px; min-width: 0; }
  .who { display: flex; align-items: center; gap: 0.6rem; min-width: 0; }
  .avatar { width: 36px; height: 36px; border-radius: 50%; flex: none; object-fit: cover; }
  .initial { display: grid; place-items: center; background: var(--t-avatar); color: var(--t-accent-text); font-weight: 700; }
  .who-text { min-width: 0; flex: 1; }
  .who-name { margin: 0; font-weight: 700; font-size: 0.875rem; color: var(--t-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .role-chip {
    display: inline-flex; align-items: center; gap: 0.25rem; margin: 0.15rem 0 0; padding: 0 0.45rem; border-radius: 999px;
    font-size: 0.75rem; font-weight: 700; color: var(--t-nav-active); background: var(--t-nav-active-bg); white-space: nowrap;
  }
  .rail .foot { padding: 0.45rem 0.25rem; justify-items: center; }
  .rail .who-text { display: none; }
  .seg { display: grid; grid-template-columns: repeat(3, 1fr); gap: 2px; margin: 0; padding: 2px; border: 1px solid var(--t-border); border-radius: 9px; min-width: 0; }
  .seg label {
    display: flex; align-items: center; justify-content: center; gap: 0.25rem; padding: 0.25rem 0.2rem; border-radius: 7px;
    font-size: 0.75rem; font-weight: 600; color: var(--t-text-muted); cursor: pointer; min-width: 0;
  }
  .seg label.on { background: var(--t-accent-soft); color: var(--t-nav-active); }
  .seg input { position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none; }
  .tools { display: flex; gap: 0.35rem; }
  .rail .tools { flex-direction: column; }
  .tool {
    display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; flex: 1; min-width: 0; padding: 0.4rem 0.5rem;
    font: inherit; font-size: 0.8125rem; font-weight: 600; color: var(--t-text-muted); text-decoration: none; background: none;
    border: 1px solid var(--t-hairline); border-radius: 9px; cursor: pointer;
  }
  .tool:hover { color: var(--t-text); background: var(--t-accent-soft); }
  .tool.out:hover:not(:disabled) { color: var(--t-danger); background: var(--t-danger-bg); }
  .tool:disabled { opacity: 0.55; cursor: not-allowed; }
  .rail .tool { padding: 0.45rem; }
  .rail .tool .label { display: none; }
  @media (prefers-reduced-motion: reduce) {
    .side, .side.drawer, .side.drawer.shut, .item { transition: none; }
  }
</style>
