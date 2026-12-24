<script lang="ts">
  // A button that opens a short menu (APG menu button): used by the toolbar's paragraph style and "More", the bubble's
  // "Turn into" and the block handle. Down or Enter opens it and takes the first (or the checked) item, Up and Down move,
  // Home and End jump, Esc closes and gives the focus back to the button, Tab or a press outside closes. Items of a
  // choice (checked is true or false) are menuitemradio; the others menuitem.
  import { tick } from 'svelte';
  import Icon from '../../ui/Icon.svelte';
  import type { IconName } from '../../ui/icons';

  export interface MenuEntry {
    id: string;
    label: string;
    icon?: IconName;
    /** A choice: true for the one that is current. */
    checked?: boolean;
    danger?: boolean;
    disabled?: boolean;
    /** Shortcut, shown at the right. */
    hint?: string;
  }

  let {
    label, items, onpick, text, icon, tabindex = 0, align = 'start', up = false, title, rv, class: cls = '', open = $bindable(false), onclosed,
  }: {
    label: string;
    items: MenuEntry[];
    onpick: (id: string) => void;
    text?: string;
    icon?: IconName;
    tabindex?: number;
    align?: 'start' | 'end';
    /** Open above the button. */
    up?: boolean;
    title?: string;
    /** The toolbar's roving id for the trigger (data-rv). */
    rv?: string;
    class?: string;
    open?: boolean;
    /** The menu closed without a choice (Esc, Tab, a press outside). */
    onclosed?: () => void;
  } = $props();

  let root: HTMLElement | undefined = $state();
  let trigger: HTMLButtonElement | undefined = $state();
  let list: HTMLElement | undefined = $state();

  const live = () => (list ? [...list.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])')] : []);

  export function focusTrigger() {
    trigger?.focus({ preventScroll: true });
  }

  async function show() {
    open = true;
    await tick();
    const all = live();
    (all.find((x) => x.getAttribute('aria-checked') === 'true') ?? all[0])?.focus({ preventScroll: true });
  }
  function close(refocus: boolean, picked = false) {
    open = false;
    if (refocus) trigger?.focus({ preventScroll: true });
    if (!picked) onclosed?.();
  }
  function pick(id: string) {
    close(true, true);
    onpick(id);
  }
  function key(e: KeyboardEvent) {
    if (!open) return;
    const all = live();
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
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
    } else if (e.key === 'Tab') close(false);
  }
  function triggerKey(e: KeyboardEvent) {
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      e.stopPropagation(); // the toolbar's own arrow keys move between buttons; Left and Right only
      void show();
    }
  }
  function outside(e: PointerEvent) {
    if (open && root && !root.contains(e.target as Node)) close(false);
  }
</script>

<svelte:window onpointerdown={outside} />

<span class="tm {cls}" bind:this={root} onkeydown={key} role="presentation">
  <button bind:this={trigger} type="button" class="tm-btn" data-rv={rv} class:has-text={!!text} {tabindex} aria-haspopup="menu" aria-expanded={open} aria-label={label} title={title ?? label}
    onclick={() => (open ? close(true) : show())} onkeydown={triggerKey}
    onmousedown={(e) => e.preventDefault()}>
    {#if icon}<Icon name={icon} size={16} />{/if}
    {#if text}<span class="tm-text">{text}</span><Icon name="chevron-down" size={16} />{/if}
  </button>
  {#if open}
    <div class="tm-list" class:end={align === 'end'} class:up role="menu" aria-label={label} bind:this={list}>
      {#each items as it (it.id)}
        <button type="button" role={it.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={it.checked === undefined ? undefined : it.checked}
          class:danger={it.danger} disabled={it.disabled} tabindex="-1" onclick={() => pick(it.id)} onmousedown={(e) => e.preventDefault()}>
          <span class="tm-ico">{#if it.icon}<Icon name={it.icon} size={16} />{:else if it.checked}<Icon name="check" size={16} />{/if}</span>
          <span class="tm-lab">{it.label}</span>
          {#if it.hint}<span class="tm-hint">{#each it.hint.split("+") as k}<kbd>{k}</kbd>{/each}</span>{/if}
        </button>
      {/each}
    </div>
  {/if}
</span>

<style>
  .tm { position: relative; display: inline-flex; flex: none; }
  .tm-btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 0.25rem; min-width: 2.25rem; height: 2.25rem; padding: 0 0.5rem; font: inherit; font-size: 0.875rem;
    color: var(--t-text); background: transparent; border: 1px solid transparent; border-radius: var(--radius-sm); cursor: pointer;
  }
  .tm-btn.has-text { min-width: 8.25rem; justify-content: space-between; border-color: var(--t-hairline); }
  .tm-btn:hover, .tm-btn[aria-expanded='true'] { background: var(--t-hover); }
  .tm-btn:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 1px; }
  .tm-list {
    position: absolute; top: calc(100% + 4px); left: 0; z-index: 70; display: grid; min-width: 13rem; padding: 4px;
    background: var(--t-surface-strong); border: 1px solid var(--t-border); border-radius: var(--radius); box-shadow: var(--t-shadow-lg);
  }
  @media (prefers-reduced-motion: no-preference) { .tm-list { animation: ed-pop 120ms ease-out; } }
  @keyframes ed-pop { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
  .tm-list.end { left: auto; right: 0; }
  .tm-list.up { top: auto; bottom: calc(100% + 4px); }
  .tm-list button {
    display: grid; grid-template-columns: 1.25rem minmax(0, 1fr) auto; align-items: center; gap: 0.5rem; min-height: 2.25rem; padding: 0 0.5rem; font: inherit; font-size: 0.875rem;
    text-align: left; color: var(--t-text); background: none; border: 0; border-radius: var(--radius-sm); cursor: pointer;
  }
  .tm-list button:hover, .tm-list button:focus-visible { background: var(--t-hover); outline: none; }
  .tm-list button:focus-visible { box-shadow: inset 0 0 0 2px var(--t-focus); }
  .tm-list button.danger { color: var(--t-danger); }
  .tm-list button:disabled { opacity: 0.55; cursor: not-allowed; }
  .tm-ico { display: grid; place-items: center; color: var(--t-text-muted); }
  .tm-hint { display: inline-flex; gap: 4px; }
  .tm-hint kbd { min-width: 1.25rem; padding: 0 4px; font: inherit; font-size: 0.75rem; line-height: 1.25rem; text-align: center; color: var(--t-text-muted); background: var(--t-surface); border: 1px solid var(--t-border); border-radius: 4px; }
</style>
