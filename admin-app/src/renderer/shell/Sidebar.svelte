<script lang="ts">
  // The role sidebar: sections with quiet sentence-case labels, 36 px items (the open page: a neutral step and a 2 px
  // accent bar), counts in plain figures, and the footer (avatar, name, role, Light / Dark / System, Visit site, Sign out).
  // Modes: 'open' (256 px, beside the page), 'rail' (64 px, icons with a tooltip and an accessible name), 'drawer'
  // (below 1100 px: slides in over a scrim, focus kept inside, Esc or the scrim closes it; Shell returns the focus).
  import { tick } from 'svelte';
  import Icon from '../ui/Icon.svelte';
  import type { IconName } from '../ui/icons';
  import type { NavSection } from './nav';
  import type { Page } from '../lib/pages';
  import type { Pref } from '../theme/tokens';
  import SiteSwitcher from './SiteSwitcher.svelte';
  import type { SiteInfo } from '../lib/sites';

  let {
    id, sections, current, mode, drawerOpen, badges, role, name, avatar, pref, leaving, version = '',
    sites = [], site = null, siteBusy = false, siteHome = 'https://mayobebros.com/', onSite = () => {},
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
    /** The websites of this sign-in and the chosen one (the switcher shows only when there is more than one). */
    sites?: SiteInfo[];
    site?: string | null;
    siteBusy?: boolean;
    /** The chosen website's front page ("Visit site"). */
    siteHome?: string;
    onSite?: (siteId: string) => void;
    onGo: (p: Page) => void;
    onClose: () => void;
    onPref: (p: Pref) => void;
    onSignOut: () => void;
  } = $props();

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

  // The open page's mark is ONE shape that glides from the item it was on to the item now open (transform only), so a
  // change of page reads as a move, not as one row going off and another coming on. It is placed from the open item's
  // own box and put right again whenever the menu's layout changes (a count appears, the menu becomes a rail, a resize).
  let navEl: HTMLElement | undefined = $state();
  let glide = $state<{ y: number; h: number } | null>(null);
  let glideMoves = $state(false); // the first placement (and every one after a layout change) is not animated
  function placeGlide(move: boolean) {
    const el = navEl?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || el.offsetParent === null) {
      glide = null;
      return;
    }
    const next = { y: el.offsetTop, h: el.offsetHeight };
    glideMoves = move && glide !== null;
    if (!glide || glide.y !== next.y || glide.h !== next.h) glide = next;
  }
  let lastOpen = '';
  $effect(() => {
    const open = current;
    void sections;
    void mode;
    void drawerOpen;
    const moved = open !== lastOpen && lastOpen !== '';
    lastOpen = open;
    void tick().then(() => placeGlide(moved));
  });
  $effect(() => {
    if (!navEl) return;
    const ro = new ResizeObserver(() => placeGlide(false));
    ro.observe(navEl);
    return () => ro.disconnect();
  });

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
  <SiteSwitcher id="{id}-site" {sites} current={site} {rail} busy={siteBusy} onChoose={onSite} />
  <nav aria-label="Main" class="nav" bind:this={navEl}>
    {#if glide}<span class="glide" class:moves={glideMoves} aria-hidden="true" style="transform: translateY({glide.y}px); height: {glide.h}px"></span>{/if}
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

  <div class="foot">
    <div class="who">
      {#if avatar}
        <img class="avatar" src={avatar} alt="" width="36" height="36" />
      {:else}
        <span class="avatar initial" aria-hidden="true">{initial}</span>
      {/if}
      <div class="who-text">
        <p class="who-name" title={name}>{name}</p>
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
            <Icon name={p.icon} size={16} /><span>{p.label}</span>
          </label>
        {/each}
      </fieldset>
    {/if}
    <div class="tools">
      <a class="tool" href={siteHome} target="_blank" rel="noopener noreferrer" aria-label={rail ? 'Visit site' : undefined}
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
    padding: 1rem 0.75rem 0.75rem; background: var(--t-side); border-right: 1px solid var(--t-hairline); overflow: hidden;
    /* open <-> rail snaps (no width animation: motion is transform and opacity only); the words fade in instead */
  }
  .side.rail { width: 64px; padding-inline: 0.5rem; }
  .side.drawer {
    position: fixed; left: 0; top: 0; bottom: 0; height: 100vh; z-index: 60; padding-top: 1rem; box-shadow: var(--t-shadow-lg);
    background: var(--t-surface); transition: transform var(--dur-enter) var(--ease);
  }
  .side.drawer.shut { transform: translateX(-100%); visibility: hidden; transition: transform var(--dur-enter) var(--ease), visibility 0s linear var(--dur-enter); }
  .drawer-head { display: flex; align-items: center; justify-content: space-between; flex: none; padding-left: 0.75rem; }
  .drawer-title { font-size: 0.8125rem; font-weight: 500; color: var(--t-text-muted); }
  .close {
    display: grid; place-items: center; width: 2.25rem; height: 2.25rem; border: 0; border-radius: var(--radius-sm); background: none;
    color: var(--t-text); cursor: pointer;
  }
  .close:hover { background: var(--t-hover); }
  .close:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 1px; }
  .scrim { position: fixed; inset: 0; z-index: 55; background: var(--t-scrim); }
  .ver { margin: 0.5rem 0 0; font-size: 0.75rem; color: var(--t-text-muted); text-align: center; }

  @media (prefers-reduced-motion: no-preference) {
    .side:not(.rail) .label, .side:not(.rail) .sec span, .side:not(.rail) .who-text { animation: sb-label-in 0.2s var(--ease) backwards; }
  }
  @keyframes sb-label-in { from { opacity: 0; } }

  .nav { position: relative; flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; scrollbar-width: thin; }
  /* the open page's mark: one neutral step with the 2 px accent bar, behind the items; it glides between them */
  .glide { position: absolute; left: 0; right: 0; top: 0; border-radius: var(--radius-sm); background: var(--t-selected); pointer-events: none; }
  .glide::before { content: ''; position: absolute; left: 0; top: 0.5rem; bottom: 0.5rem; width: 2px; border-radius: 2px; background: var(--t-accent); }
  @media (prefers-reduced-motion: no-preference) {
    .glide.moves { transition: transform var(--dur-enter) var(--spring-soft); }
  }
  /* a section label: sentence case, muted, closer to its own items (4 below) than to the section above (20 above) */
  .sec { display: block; margin: 1.25rem 0 0.25rem; padding: 0 0.75rem; font-size: 0.75rem; font-weight: 500; line-height: 1rem; color: var(--t-text-muted); white-space: nowrap; }
  .sec:first-child { margin-top: 0; }
  .rail .sec { height: 1px; margin: 0.75rem 0.5rem; padding: 0; background: var(--t-hairline); }
  .rail .sec span { display: none; }
  ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 2px; }
  .item {
    position: relative; width: 100%; display: flex; align-items: center; gap: 0.5rem; min-height: 2.25rem; padding: 0.375rem 0.75rem;
    font: inherit; font-size: 0.875rem; font-weight: 400; color: var(--t-text-muted); background: none; border: 0; border-radius: var(--radius-sm);
    cursor: pointer; text-align: left;
  }
  .item:hover { color: var(--t-text); background: var(--t-hover); }
  /* the open page: its mark is .glide (behind); the item only changes its words */
  .item[aria-current='page'] { color: var(--t-text); font-weight: 500; }
  .item[aria-current='page']:hover { background: none; }
  .item:focus-visible, .tool:focus-visible, .seg label:focus-within { outline: 2px solid var(--t-focus); outline-offset: 1px; }
  .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .count { flex: none; min-width: 1rem; font-size: 0.75rem; font-weight: 500; font-variant-numeric: tabular-nums; text-align: right; color: var(--t-danger); }
  .rail .item { justify-content: center; padding-inline: 0; }
  .rail .item .label { display: none; }
  /* in the rail a count is a small dot on the icon (the figure is read from the item's description) */
  .rail .count { position: absolute; top: 0.5rem; right: 0.75rem; width: 0.5rem; height: 0.5rem; min-width: 0; border-radius: 50%; background: var(--t-danger); font-size: 0; }

  .foot { flex: none; display: grid; gap: 0.5rem; padding: 0.75rem 0 0; border-top: 1px solid var(--t-hairline); min-width: 0; }
  .who { display: flex; align-items: center; gap: 0.5rem; min-width: 0; padding: 0 0.25rem; }
  .avatar { width: 32px; height: 32px; border-radius: 50%; flex: none; object-fit: cover; }
  .initial { display: grid; place-items: center; background: var(--t-avatar); color: var(--t-accent-text); font-size: 0.875rem; font-weight: 500; }
  .who-text { min-width: 0; flex: 1; }
  .who-name { margin: 0; font-weight: 500; font-size: 0.875rem; line-height: 1.25rem; color: var(--t-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rail .foot { padding-top: 0.5rem; justify-items: center; }
  .rail .who { padding: 0; }
  .rail .who-text { display: none; }
  .seg { display: grid; grid-template-columns: repeat(3, 1fr); gap: 2px; margin: 0; padding: 2px; border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); min-width: 0; }
  .seg label {
    display: flex; align-items: center; justify-content: center; gap: 0.25rem; padding: 0.25rem 0.25rem; border-radius: 6px;
    font-size: 0.75rem; font-weight: 500; color: var(--t-text-muted); cursor: pointer; min-width: 0;
  }
  .seg label:hover { color: var(--t-text); }
  .seg label.on { background: var(--t-selected); color: var(--t-text); }
  .seg input { position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none; }
  .tools { display: flex; gap: 0.375rem; }
  .rail .tools { flex-direction: column; }
  .tool {
    display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem; flex: 1; min-width: 0; min-height: 2rem; padding: 0.25rem 0.5rem;
    font: inherit; font-size: 0.8125rem; font-weight: 500; color: var(--t-text-muted); text-decoration: none; background: none;
    border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); cursor: pointer;
  }
  .tool:hover { color: var(--t-text); background: var(--t-hover); }
  .tool.out:hover:not(:disabled) { color: var(--t-danger); background: var(--t-danger-bg); }
  .tool:disabled { opacity: 0.55; cursor: not-allowed; }
  .rail .tool { padding: 0.5rem; }
  .rail .tool .label { display: none; }
  @media (prefers-reduced-motion: reduce) {
    .side, .side.drawer, .side.drawer.shut, .item, .glide { transition: none; }
  }
</style>
