<script lang="ts">
  // A search box that finds a post by its title or slug and hands the chosen one to the caller (the home page lists and a
  // slide's button of a "wildlife" website). A combobox with a list: typing filters, Down and Up walk the matches, Enter takes
  // the marked one, Escape closes the list; a click takes one too. Nothing is dragged.
  import { findPosts, WILD_TEXT as T, type PostOption } from '../lib/wildSite';
  import Icon from '../ui/Icon.svelte';

  let { id, label, posts, exclude = [], disabled = false, onPick }: {
    id: string;
    label: string;
    posts: readonly PostOption[];
    /** Slugs that are chosen already: not offered again. */
    exclude?: readonly string[];
    disabled?: boolean;
    onPick: (p: PostOption) => void;
  } = $props();

  let q = $state('');
  let open = $state(false);
  let active = $state(0);
  const found = $derived(open ? findPosts(posts, q, exclude) : []);

  function take(p: PostOption | undefined) {
    if (!p) return;
    onPick(p);
    q = '';
    active = 0;
    open = false;
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        open = true;
        active = 0;
        return;
      }
      if (found.length) active = (active + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length;
    } else if (e.key === 'Enter') {
      e.preventDefault(); // never a form's submit
      if (open) take(found[active]);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      open = false;
    }
  }
</script>

<div class="pc" class:off={disabled}>
  <label class="visually-hidden" for={id}>{label}</label>
  <Icon name="search" size={16} />
  <input {id} type="text" role="combobox" autocomplete="off" spellcheck="false" placeholder={label} {disabled} bind:value={q}
    aria-expanded={open && !disabled} aria-controls="{id}-list" aria-autocomplete="list"
    aria-activedescendant={open && found[active] ? `${id}-o-${active}` : undefined}
    oninput={() => { open = true; active = 0; }} onfocus={() => (open = true)} onblur={() => (open = false)} onkeydown={key} />
  {#if open && !disabled}
    <ul class="list" id="{id}-list" role="listbox" aria-label={label}>
      {#each found as p, i (p.slug)}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li id="{id}-o-{i}" role="option" aria-selected={i === active} class:on={i === active}
          onpointerdown={(e) => e.preventDefault()} onclick={() => take(p)} onpointermove={() => (active = i)}>
          <span class="t">{p.title}</span><span class="s">{p.slug}</span>
        </li>
      {:else}
        <li class="none" role="option" aria-selected="false" aria-disabled="true">{T.noPost}</li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .pc { position: relative; color: var(--t-text-muted); }
  .pc > :global(svg) { position: absolute; left: 0.75rem; top: 1.25rem; translate: 0 -50%; pointer-events: none; }
  .pc input { padding-left: 2.25rem; }
  .pc.off { opacity: 0.6; }
  .list {
    position: absolute; z-index: 5; left: 0; right: 0; top: calc(100% + 0.25rem); margin: 0; padding: 0.25rem; list-style: none; max-height: 16rem; overflow: auto;
    background: var(--t-surface-strong); border: 1px solid var(--t-border); border-radius: var(--radius-sm); box-shadow: var(--shadow-raised); color: var(--t-text);
  }
  li { display: grid; gap: 0.0625rem; padding: 0.5rem 0.625rem; border-radius: calc(var(--radius-sm) - 2px); cursor: pointer; min-width: 0; }
  li.on { background: var(--t-selected); }
  li.none { cursor: default; color: var(--t-text-muted); }
  .t { font-weight: 500; overflow-wrap: anywhere; }
  .s { font-size: var(--fs-small); color: var(--t-text-muted); overflow-wrap: anywhere; }
  @media (prefers-reduced-motion: no-preference) {
    .list { animation: pc-in var(--dur-small) var(--ease) backwards; }
  }
  @keyframes pc-in { from { opacity: 0; transform: translateY(-4px); } }
</style>
