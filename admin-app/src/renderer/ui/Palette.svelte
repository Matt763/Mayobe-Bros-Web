<script lang="ts">
  // The Ctrl+K command palette (spec 5.8): a modal dialog (native <dialog>, the app behind is inert) holding one search
  // field in the combobox pattern: the field keeps the focus, Up and Down move through the results (they wrap) and
  // aria-activedescendant names the one chosen, Enter runs it, a click runs it, Esc closes and gives the focus back
  // to what had it. At most 8 results under their group headings; the count is read out politely. It opens and closes
  // with a short rise (transform and opacity, 220 ms in, 200 ms out), nothing under reduced motion. The commands come
  // from lib/palette.ts (what this person may run); a command runs only after the palette has closed and the focus is
  // back, so a command that opens a dialog or a page puts the focus where it belongs.
  import { onMount, tick } from 'svelte';
  import { locked } from '../lib/stores';
  import { rank, grouped, type Command } from '../lib/palette';
  import Icon from './Icon.svelte';
  import Loader from './Loader.svelte';

  /** `note`: how complete the post list is ("Loading posts", or "Showing posts loaded so far" after a failed load). */
  let { commands, onClose, note = '' }: { commands: Command[]; onClose: () => void; note?: string } = $props();

  const uid = `pal-${Math.random().toString(36).slice(2, 8)}`;
  let dialog: HTMLDialogElement | undefined = $state();
  let input: HTMLInputElement | undefined = $state();
  let list: HTMLElement | undefined = $state();
  let query = $state('');
  let active = $state(0);
  let closing = false;
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const results = $derived(rank(commands, query));
  const groups = $derived(grouped(results));
  const order = $derived(groups.flatMap((g) => g.items));
  const optId = (i: number) => `${uid}-opt-${i}`;
  const announce = $derived(order.length === 0 ? 'No match.' : order.length === 1 ? '1 result' : `${order.length} results`);

  // a new query starts at the first result
  $effect(() => {
    void query;
    active = 0;
  });

  // the chosen option stays in view inside the list (never the page's own scroll)
  $effect(() => {
    const el = list?.querySelector<HTMLElement>(`#${optId(active)}`);
    if (!el || !list) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top - 28; // room for the group heading above it
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  });

  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** Whether it is on its way out (the shell then asks it to hurry and opens a fresh one). */
  export function isClosing(): boolean {
    return closing;
  }
  let skip: (() => void) | null = null;
  /** Ends the closing now (Ctrl+K pressed again while it falls away). */
  export function hurry(): void {
    skip?.();
  }

  /** Closes (the short fall, then the dialog shuts), puts the focus back, then runs `then` (a chosen command). */
  async function close(then?: () => void) {
    if (closing) return;
    closing = true;
    if (dialog && !reduced()) {
      dialog.classList.add('out');
      await new Promise<void>((r) => {
        skip = r;
        setTimeout(r, 200);
      });
    }
    if (dialog?.open) dialog.close();
    if (before?.isConnected) before.focus({ preventScroll: true });
    onClose();
    await tick();
    then?.();
  }

  function runAt(i: number) {
    const c = order[i];
    if (c) void close(() => c.run());
  }

  function onKey(e: KeyboardEvent) {
    if (closing) {
      if (e.key !== 'Tab') return; // on its way out: nothing more runs (Ctrl+K reaches the shell)
      e.preventDefault();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!order.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : order.length - 1)) % order.length;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runAt(active);
    } else if (e.key === 'Tab') {
      e.preventDefault(); // the field is the only stop: the focus stays in the palette
    }
  }

  // the count's live region starts empty and is filled a moment after the dialog opens: a region mounted already
  // filled is often not read out, so the first count would be lost
  let counted = $state(false);

  onMount(() => {
    dialog?.showModal();
    input?.focus();
    const off = locked.subscribe((v) => {
      if (v) void close();
    });
    const fill = setTimeout(() => (counted = true), 150);
    return () => {
      clearTimeout(fill);
      off();
      if (dialog?.open) dialog.close();
    };
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog bind:this={dialog} class="palette" aria-labelledby="{uid}-title"
  oncancel={(e) => { e.preventDefault(); void close(); }} onclose={() => { if (!closing) void close(); }}
  onclick={(e) => { if (e.target === dialog) void close(); }} onkeydown={onKey}>
  <h2 id="{uid}-title" class="visually-hidden">Command palette</h2>
  <div class="field">
    <Icon name="search" size={18} />
    <input bind:this={input} bind:value={query} type="text" role="combobox" aria-label="Search pages, posts and actions"
      aria-expanded={order.length > 0} aria-controls="{uid}-list" aria-autocomplete="list"
      aria-activedescendant={order.length ? optId(active) : undefined} placeholder="Go to a page, find a post, run an action"
      autocomplete="off" spellcheck="false" />
  </div>
  {#if note === 'Loading posts'}
    <div class="note" data-testid="palette-note"><Loader label={note} size="sm" inline /></div>
  {:else if note}<p class="note" role="status" data-testid="palette-note">{note}</p>{/if}
  <div class="results" bind:this={list}>
    <div id="{uid}-list" role="listbox" aria-label="Results">
      {#each groups as g (g.group)}
        <div role="group" aria-labelledby="{uid}-g-{g.group.replace(' ', '')}">
          <div class="group" id="{uid}-g-{g.group.replace(' ', '')}" role="presentation">{g.group}</div>
          {#each g.items as c (c.id)}
            {@const i = order.indexOf(c)}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div id={optId(i)} role="option" tabindex="-1" class="opt" aria-selected={i === active} title={c.label}
              onmousedown={(e) => e.preventDefault()} onclick={() => runAt(i)} onpointermove={() => (active = i)}>
              {#if c.icon}<Icon name={c.icon} size={16} />{/if}
              <span class="label">{c.label}</span>
              {#if c.hint}<span class="hint">{c.hint}</span>{/if}
            </div>
          {/each}
        </div>
      {/each}
    </div>
    {#if order.length === 0}<p class="none">No match.</p>{/if}
  </div>
  <p class="visually-hidden" role="status" aria-live="polite">{counted ? announce : ''}</p>
  <p class="foot" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></p>
</dialog>

<style>
  .palette {
    width: min(38rem, calc(100vw - 2rem)); max-height: min(34rem, calc(100vh - 6rem)); margin: 12vh auto auto; padding: 0;
    display: none; flex-direction: column; overflow: hidden; color: var(--t-text); background: var(--t-surface-strong);
    border: 1px solid var(--t-border); border-radius: var(--radius-lg); box-shadow: var(--t-shadow-lg);
  }
  .palette[open] { display: flex; }
  .palette::backdrop { background: var(--t-scrim); }
  .field { display: flex; align-items: center; gap: 0.6rem; padding: 0.85rem 1rem; border-bottom: 1px solid var(--t-hairline); color: var(--t-text-muted); }
  /* the app's own field (forms.css): its edge and focus ring pass 3:1 */
  .field input { flex: 1; min-width: 0; font-size: 1rem; }
  .field input::placeholder { color: var(--t-text-muted); opacity: 1; }
  kbd {
    flex: none; font: inherit; font-size: 0.75rem; line-height: 1.4; padding: 0 0.35rem; color: var(--t-text-muted);
    border: 1px solid var(--t-border); border-radius: 5px;
  }
  .results { flex: 1; min-height: 0; overflow-y: auto; padding: 0.35rem 0.5rem 0.5rem; overscroll-behavior: contain; }
  .group {
    padding: 0.7rem 0.6rem 0.3rem; font-size: 0.6875rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase;
    color: var(--t-text-muted);
  }
  .opt {
    position: relative; display: flex; align-items: center; gap: 0.65rem; padding: 0.55rem 0.7rem 0.55rem 0.8rem; min-width: 0;
    font-size: 0.9375rem; color: var(--t-text); border-radius: 10px; cursor: pointer;
  }
  .opt[aria-selected='true'] { color: var(--t-nav-active); background: var(--t-nav-active-bg); font-weight: 600; }
  .opt[aria-selected='true']::before {
    content: ''; position: absolute; left: 0; top: 0.45rem; bottom: 0.45rem; width: 3px; border-radius: 3px; background: var(--t-accent);
  }
  .opt :global(svg) { flex: none; }
  .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hint { flex: none; font-size: 0.8125rem; font-weight: 500; color: var(--t-text-muted); }
  .note { margin: 0; padding: 0.45rem 1rem; font-size: 0.8125rem; color: var(--t-text-muted); border-bottom: 1px solid var(--t-hairline); }
  .none { margin: 0; padding: 1.5rem 0.75rem; text-align: center; color: var(--t-text-muted); }
  .foot {
    display: flex; flex-wrap: wrap; gap: 0.4rem 1.1rem; margin: 0; padding: 0.55rem 1rem; font-size: 0.8125rem; color: var(--t-text-muted);
    border-top: 1px solid var(--t-hairline);
  }
  .foot span { display: inline-flex; align-items: center; gap: 0.3rem; }
  @media (prefers-reduced-motion: no-preference) {
    .palette[open] { animation: pal-in 0.22s ease-out; }
    .palette[open]::backdrop { animation: pal-fade 0.22s ease-out; }
    .palette:global(.out) { animation: pal-out 0.2s ease-in forwards; }
    .palette:global(.out)::backdrop { animation: pal-fade 0.2s ease-in reverse forwards; }
  }
  @keyframes pal-in { from { opacity: 0; transform: translateY(-10px) scale(0.98); } }
  @keyframes pal-out { to { opacity: 0; transform: translateY(-6px) scale(0.98); } }
  @keyframes pal-fade { from { opacity: 0; } }
</style>
