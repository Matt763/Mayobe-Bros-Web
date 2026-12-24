<script lang="ts">
  // A small action menu behind one "more" button (menu button pattern): the button opens a list of menu items, the first
  // item takes focus, Up and Down (and Home and End) move between items, Escape closes and gives the focus back to the
  // button, Tab or a click outside closes. The caller writes the items as role="menuitem" buttons and calls the `close`
  // it is given first, so the focus is back on the button before an item opens a dialog (the dialog then returns to it).
  import { tick, type Snippet } from 'svelte';
  import Icon from './Icon.svelte';

  let { label, children, class: cls = '' }: { label: string; children: Snippet<[() => void]>; class?: string } = $props();

  let open = $state(false);
  let root: HTMLElement | undefined = $state();
  let trigger: HTMLButtonElement | undefined = $state();
  let list: HTMLElement | undefined = $state();

  const items = (): HTMLElement[] => (list ? [...list.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])')] : []);

  function close(refocus = true) {
    open = false;
    if (refocus) trigger?.focus({ preventScroll: true });
  }
  async function show() {
    open = true;
    await tick();
    items()[0]?.focus({ preventScroll: true });
  }
  function key(e: KeyboardEvent) {
    if (!open) return;
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      all[(at + 1) % all.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      all[(at - 1 + all.length) % all.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      all[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      all[all.length - 1]?.focus();
    } else if (e.key === 'Tab') {
      close(false);
    }
  }
  function outside(e: PointerEvent) {
    if (open && root && !root.contains(e.target as Node)) close(false);
  }
</script>

<svelte:window onpointerdown={outside} />

<span class="menu {cls}" bind:this={root} onkeydown={key} role="presentation">
  <button bind:this={trigger} type="button" class="more" aria-haspopup="menu" aria-expanded={open} aria-label={label} onclick={() => (open ? close() : show())}>
    <Icon name="ellipsis" size={18} />
  </button>
  {#if open}
    <div class="list" role="menu" aria-label={label} bind:this={list}>
      {@render children(() => close())}
    </div>
  {/if}
</span>

<style>
  .menu { position: relative; display: inline-flex; }
  .more {
    display: grid; place-items: center; width: 2.75rem; height: 2.75rem; padding: 0; color: var(--t-text-muted); background: none;
    border: 1px solid transparent; border-radius: var(--radius-sm); cursor: pointer;
  }
  .more:hover, .more[aria-expanded='true'] { color: var(--t-text); background: var(--t-hover); }
  .more:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .list {
    position: absolute; top: calc(100% + 4px); right: 0; z-index: 20; display: grid; min-width: 12rem; padding: 4px;
    background: var(--t-surface-strong); border: 1px solid var(--t-border); border-radius: var(--radius-sm); box-shadow: var(--t-shadow-lg);
  }
  .list :global([role='menuitem']) {
    display: flex; align-items: center; min-height: 2.5rem; padding: 0 0.75rem; font: inherit; font-size: 0.875rem; text-align: left; white-space: nowrap;
    color: var(--t-text); background: none; border: 0; border-radius: 6px; cursor: pointer;
  }
  .list :global([role='menuitem']:hover) { background: var(--t-hover); }
  /* the keyboard's place is the ring alone: a faint fill next to it is not an indicator anyone can see (WCAG 1.4.11) */
  .list :global([role='menuitem']:focus-visible) { outline: 2px solid var(--t-focus); outline-offset: -2px; }
  .list :global([role='menuitem'].danger) { color: var(--t-danger); }
  .list :global([role='menuitem']:disabled) { opacity: 0.55; cursor: not-allowed; }
  @media (prefers-reduced-motion: no-preference) {
    .list { animation: menu-in var(--dur-small) var(--spring-soft); transform-origin: top right; }
  }
  @keyframes menu-in { from { opacity: 0; transform: translateY(-6px) scale(0.96); } }
</style>
