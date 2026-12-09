<script lang="ts">
  // "Link to a post" (spec 5.10): a dialog over the editor with a search field and a list of published posts, the
  // related ones first (lib/links.ts related: same label, same category, shared title words), then every other
  // published post. The field is a combobox and the list a listbox (focus stays in the field; Up and Down move,
  // Enter or a click picks). Picking closes the dialog and the editor puts [title](/post/.../) at the cursor, or makes
  // the selected words the link's text. Esc closes it and the editor takes the focus back. Opened from the toolbar's
  // "Link to a post" button or Ctrl+Shift+L (lib/shortcuts.ts).
  import Dialog from '../../ui/Dialog.svelte';
  import Icon from '../../ui/Icon.svelte';
  import { related, searchLive, linkPath } from '../../lib/links';
  import type { PostRow } from '../../lib/posts';

  let { draft, rows, onPick, onCancel }: {
    draft: { slug: string; category: string | null; label: string | null; title: string };
    rows: readonly PostRow[];
    onPick: (row: PostRow) => void;
    onCancel: () => void;
  } = $props();

  /** The most rows of "All published posts" drawn at once; typing narrows the list. */
  const SHOW_MAX = 50;
  const uid = `lh-${Math.random().toString(36).slice(2, 8)}`;
  let dlg: Dialog | undefined = $state();
  let input: HTMLInputElement | undefined = $state();
  let list: HTMLDivElement | undefined = $state();
  let query = $state('');
  let active = $state(0);

  // svelte-ignore state_referenced_locally
  const near = related(draft, rows);
  const matches = $derived(searchLive(query, rows).filter((r) => !draft.slug || r.slug !== draft.slug));
  const nearShown = $derived(near.filter((r) => matches.includes(r)));
  const rest = $derived(matches.filter((r) => !near.includes(r)));
  const restShown = $derived(rest.slice(0, SHOW_MAX));
  const order = $derived([...nearShown, ...restShown]);
  const optId = (i: number) => `${uid}-o${i}`;
  const announce = $derived(order.length === 0 ? 'No published post matches.' : order.length === 1 ? '1 post' : `${matches.length} posts`);

  $effect(() => {
    void query;
    active = 0;
  });
  $effect(() => {
    // the active option stays in view
    const el = list?.querySelector<HTMLElement>(`#${optId(active)}`);
    el?.scrollIntoView({ block: 'nearest' });
  });

  function pickAt(i: number) {
    const r = order[i];
    if (!r) return;
    dlg?.close(false);
    onPick(r);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!order.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : order.length - 1)) % order.length;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pickAt(active);
    } else if ((e.key === 'Home' || e.key === 'End') && e.ctrlKey && order.length) {
      e.preventDefault();
      active = e.key === 'Home' ? 0 : order.length - 1;
    }
  }
</script>

<Dialog bind:this={dlg} title="Link to a post" class="links-dialog" describedBy="{uid}-help" {onCancel} initial={() => input}>
  <p class="help" id="{uid}-help">Pick a published post. Enter puts the link at the cursor; selected words become its text.</p>
  <div class="field">
    <label for="{uid}-q" class="visually-hidden">Search published posts</label>
    <Icon name="search" size={17} />
    <input id="{uid}-q" bind:this={input} bind:value={query} type="text" role="combobox" aria-expanded={order.length > 0}
      aria-controls="{uid}-list" aria-autocomplete="list" aria-activedescendant={order.length ? optId(active) : undefined}
      placeholder="Search by title or slug" autocomplete="off" spellcheck="false" onkeydown={onKey} />
  </div>
  <div class="results" bind:this={list}>
    <div id="{uid}-list" role="listbox" aria-label="Published posts">
      {#if nearShown.length}
        <div role="group" aria-labelledby="{uid}-g-near">
          <div class="group" id="{uid}-g-near" role="presentation">Related posts</div>
          {#each nearShown as r, k (r.slug)}
            {@render opt(r, k)}
          {/each}
        </div>
      {/if}
      {#if restShown.length}
        <div role="group" aria-labelledby="{uid}-g-all">
          <div class="group" id="{uid}-g-all" role="presentation">{nearShown.length ? 'Other published posts' : 'Published posts'}</div>
          {#each restShown as r, k (r.slug)}
            {@render opt(r, nearShown.length + k)}
          {/each}
        </div>
      {/if}
    </div>
    {#if order.length === 0}<p class="none">No published post matches. Try other words.</p>{/if}
    {#if rest.length > SHOW_MAX}<p class="more">Showing {SHOW_MAX} of {rest.length}. Type to narrow the list.</p>{/if}
  </div>
  <p class="visually-hidden" role="status" aria-live="polite">{announce}</p>
  <p class="foot" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> insert</span><span><kbd>Esc</kbd> close</span></p>
</Dialog>

{#snippet opt(r: PostRow, i: number)}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div id={optId(i)} role="option" tabindex="-1" class="opt" aria-selected={i === active} title={r.title || r.slug}
    onmousedown={(e) => e.preventDefault()} onclick={() => pickAt(i)} onpointermove={() => (active = i)}>
    <span class="label">{r.title || r.slug}</span>
    <span class="path">{linkPath(r)}</span>
  </div>
{/snippet}

<style>
  :global(.ui-dialog.links-dialog) { width: min(40rem, calc(100vw - 2rem)); max-height: min(38rem, calc(100vh - 4rem)); display: none; flex-direction: column; overflow: hidden; }
  :global(.ui-dialog.links-dialog[open]) { display: flex; }
  .help { margin: 0 0 0.75rem; font-size: 0.875rem; color: var(--t-text-muted); }
  .field { display: flex; align-items: center; gap: 0.55rem; color: var(--t-text-muted); }
  .field input { flex: 1; min-width: 0; }
  .field input::placeholder { color: var(--t-text-muted); opacity: 1; }
  .results { flex: 1; min-height: 6rem; overflow-y: auto; margin-top: 0.6rem; overscroll-behavior: contain; }
  .group {
    padding: 0.6rem 0.6rem 0.3rem; font-size: 0.6875rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase;
    color: var(--t-text-muted);
  }
  .opt {
    position: relative; display: grid; gap: 0.1rem; padding: 0.5rem 0.7rem 0.5rem 0.85rem; min-width: 0; color: var(--t-text);
    border-radius: 10px; cursor: pointer;
  }
  .opt[aria-selected='true'] { color: var(--t-nav-active); background: var(--t-nav-active-bg); }
  .opt[aria-selected='true']::before {
    content: ''; position: absolute; left: 0; top: 0.45rem; bottom: 0.45rem; width: 3px; border-radius: 3px; background: var(--t-accent);
  }
  .label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; font-size: 0.9375rem; }
  .path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.8125rem; color: var(--t-text-muted); }
  .opt[aria-selected='true'] .path { color: inherit; }
  .none, .more { margin: 0; padding: 1rem 0.75rem; text-align: center; color: var(--t-text-muted); font-size: 0.875rem; }
  .foot {
    display: flex; flex-wrap: wrap; gap: 0.4rem 1.1rem; margin: 0.6rem 0 0; padding-top: 0.55rem; font-size: 0.8125rem; color: var(--t-text-muted);
    border-top: 1px solid var(--t-hairline);
  }
  .foot span { display: inline-flex; align-items: center; gap: 0.3rem; }
  kbd { font: inherit; font-size: 0.75rem; line-height: 1.4; padding: 0 0.35rem; color: var(--t-text-muted); border: 1px solid var(--t-border); border-radius: 5px; }
</style>
