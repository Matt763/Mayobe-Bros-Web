<script lang="ts">
  // The website the person works on, at the top of the menu: a button with the site's badge and name that opens the list of
  // websites (the WAI-ARIA menu button pattern: Enter, Space or Arrow Down opens it on the chosen site, the arrows, Home and End
  // move, Esc closes it and the focus returns to the button). Shown only when there is more than one website.
  // Each site has its own two letters and its own tint, so the wrong site is hard to work on by mistake.
  // Modes follow the sidebar: 'open' and 'drawer' show the name; the 64 px 'rail' shows the badge alone, with the name as its
  // accessible name and tooltip, and its list opens beside the rail.
  import { tick } from 'svelte';
  import Icon from '../ui/Icon.svelte';
  import { siteInitials, siteTint, SWITCH_TEXT, type SiteInfo } from '../lib/sites';
  import { siteLogo } from './siteLogos';

  let { id, sites, current, rail = false, busy = false, onChoose }: {
    id: string;
    sites: SiteInfo[];
    current: string | null;
    rail?: boolean;
    busy?: boolean;
    onChoose: (siteId: string) => void;
  } = $props();

  $effect(() => {
    void rail;
    open = false;
  });
  const now = $derived(sites.find((s) => s.id === current) ?? sites[0]);
  const host = (origin: string) => origin.replace(/^https:\/\/(www\.)?/, '');

  let open = $state(false);
  let button: HTMLButtonElement | undefined = $state();
  let list: HTMLElement | undefined = $state();

  const items = () => [...(list?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];

  // The rail is 64 px wide and cuts off what leaves it, so there the list is placed on the window itself, beside the button.
  let railAt = $state('');
  async function show(focus: 'current' | 'first' | 'last' = 'current') {
    if (busy) return;
    const r = button?.getBoundingClientRect();
    railAt = rail && r ? `top:${Math.round(r.top)}px;left:${Math.round(r.right + 12)}px` : '';
    open = true;
    await tick();
    const all = items();
    const el = focus === 'first' ? all[0] : focus === 'last' ? all[all.length - 1] : (all.find((x) => x.getAttribute('aria-checked') === 'true') ?? all[0]);
    el?.focus({ preventScroll: true });
  }
  function hide(returnFocus = true) {
    if (!open) return;
    open = false;
    if (returnFocus) button?.focus({ preventScroll: true });
  }
  function choose(siteId: string) {
    hide();
    if (siteId !== current) onChoose(siteId);
  }

  function onButtonKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      void show('current');
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      void show('last');
    }
  }
  function onListKey(e: KeyboardEvent) {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const move = (i: number) => all[(i + all.length) % all.length]?.focus({ preventScroll: true });
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // the drawer's own Esc must not also close the menu behind it
      hide();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(at + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(at - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      move(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      move(all.length - 1);
    } else if (e.key === 'Tab') {
      hide(false);
    } else if (e.key.length === 1 && /\S/.test(e.key)) {
      // a letter: the next site whose name starts with it
      const k = e.key.toLocaleLowerCase();
      const next = [...all.slice(at + 1), ...all.slice(0, at + 1)].find((x) => (x.dataset.name ?? '').toLocaleLowerCase().startsWith(k));
      next?.focus({ preventScroll: true });
    }
  }
  // a press anywhere else closes the list
  function onDocDown(e: PointerEvent) {
    if (!open) return;
    const t = e.target as Node | null;
    if (t && (button?.contains(t) || list?.contains(t))) return;
    hide(false);
  }
</script>

<svelte:document onpointerdown={onDocDown} />
<!-- the window changes size, or the sidebar changes mode: the list closes instead of staying where it no longer belongs -->
<svelte:window onresize={() => hide(false)} />

{#if sites.length > 1 && now}
  <!-- the website's round logo; a website the app has no logo for shows its initials on its own colour. Decoration: the name is beside it -->
  {#snippet mark(s: SiteInfo)}
    {#if siteLogo(s.id)}
      <span class="badge logo" data-site-logo={s.id} aria-hidden="true"><img src={siteLogo(s.id)} alt="" width="32" height="32" draggable="false" /></span>
    {:else}
      <span class="badge" style:--site-hue={siteTint(s.id)} aria-hidden="true">{siteInitials(s.name)}</span>
    {/if}
  {/snippet}
  <div class="sw" class:rail data-testid="site-switcher">
    <button bind:this={button} type="button" class="trigger" id="{id}-button" aria-haspopup="menu" aria-expanded={open}
      aria-controls={open ? `${id}-menu` : undefined} aria-label="{SWITCH_TEXT.label}: {now.name}. {SWITCH_TEXT.choose}"
      title={rail ? now.name : undefined} disabled={busy} onclick={() => (open ? hide() : void show('current'))} onkeydown={onButtonKey}>
      {@render mark(now)}
      <span class="text">
        <span class="kicker">{SWITCH_TEXT.label}</span>
        <span class="name" title={now.name}>{now.name}</span>
      </span>
      <span class="chev" aria-hidden="true"><Icon name="chevrons-up-down" size={16} /></span>
    </button>
    {#if open}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <ul bind:this={list} class="menu" style={railAt || undefined} id="{id}-menu" role="menu" aria-labelledby="{id}-button" onkeydown={onListKey}>
        {#each sites as s (s.id)}
          <li role="none">
            <button type="button" role="menuitemradio" aria-checked={s.id === current} data-name={s.name} data-site={s.id} tabindex="-1"
              onclick={() => choose(s.id)}>
              {@render mark(s)}
              <span class="text">
                <span class="name">{s.name}</span>
                <span class="host">{host(s.origin)}</span>
              </span>
              {#if s.id === current}<span class="tick" aria-hidden="true"><Icon name="check" size={16} /></span>{/if}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

<style>
  .sw { position: relative; flex: none; }
  .trigger {
    display: flex; align-items: center; gap: 0.625rem; width: 100%; min-height: 3rem; padding: 0.375rem 0.5rem; border: 1px solid var(--t-hairline);
    border-radius: 10px; background: var(--t-surface); color: var(--t-text); font: inherit; text-align: left; cursor: pointer;
  }
  .trigger:hover:not(:disabled) { background: var(--t-hover); }
  .trigger:focus-visible, .menu button:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 1px; }
  .trigger:disabled { opacity: 0.6; cursor: default; }
  .badge {
    flex: none; display: grid; place-items: center; width: 2rem; height: 2rem; border-radius: 50%; font-size: 0.75rem; font-weight: 500;
    letter-spacing: 0.02em; color: #fff; background: hsl(var(--site-hue) 55% 34%);
  }
  /* a logo: a white disc with a hairline, the picture inside it whole (white in both themes, as the logos are drawn for) */
  .badge.logo { overflow: hidden; background: #fff; box-shadow: 0 0 0 1px var(--t-hairline); }
  .badge.logo img { display: block; width: 100%; height: 100%; object-fit: contain; }
  .text { display: flex; flex-direction: column; min-width: 0; flex: 1; }
  .kicker { font-size: 0.6875rem; line-height: 1.2; color: var(--t-text-muted); }
  .name { font-size: 0.875rem; font-weight: 500; line-height: 1.3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .host { font-size: 0.75rem; line-height: 1.3; color: var(--t-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .chev { flex: none; display: grid; color: var(--t-text-muted); }
  .menu {
    position: absolute; z-index: 70; left: 0; right: 0; top: calc(100% + 4px); margin: 0; padding: 0.25rem; list-style: none; max-height: min(60vh, 22rem);
    overflow-y: auto; border: 1px solid var(--t-hairline); border-radius: 10px; background: var(--t-surface); box-shadow: var(--t-shadow-lg);
  }
  .menu button {
    display: flex; align-items: center; gap: 0.625rem; width: 100%; min-height: 2.75rem; padding: 0.375rem 0.5rem; border: 0; border-radius: var(--radius-sm);
    background: none; color: var(--t-text); font: inherit; text-align: left; cursor: pointer;
  }
  .menu button:hover, .menu button:focus-visible { background: var(--t-hover); }
  .tick { flex: none; display: grid; color: var(--t-text); }

  /* the 64 px rail: the badge alone; the list opens beside the rail, wide enough for names */
  .sw.rail .trigger { justify-content: center; padding: 0.375rem; border-color: transparent; background: none; }
  .sw.rail .trigger:hover:not(:disabled) { background: var(--t-hover); }
  .sw.rail .trigger .text, .sw.rail .trigger .chev { display: none; }
  .sw.rail .menu { position: fixed; right: auto; width: 16rem; max-width: calc(100vw - 5.5rem); }

  @media (prefers-reduced-motion: no-preference) {
    .menu { animation: sw-in var(--dur-small) var(--spring-soft) backwards; transform-origin: top left; }
    @keyframes sw-in { from { opacity: 0; transform: translateY(-6px) scale(0.97); } }
  }
</style>
