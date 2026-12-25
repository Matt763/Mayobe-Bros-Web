<script lang="ts">
  // One part of the Ads screen: a card with its title, one line about it, and whatever the last check said about it at its head.
  // The title takes the focus when a link leads here ("Add an ad", "Show me").
  import type { Snippet } from 'svelte';

  let { id, title, lead = '', errors = [], children, side }: {
    id: string;
    title: string;
    lead?: string;
    errors?: string[];
    children: Snippet;
    /** at the right of the title: the part's own button */
    side?: Snippet;
  } = $props();
</script>

<section class="part flat" class:bad={errors.length > 0} id="ads-{id}" aria-labelledby="ads-{id}-title" data-testid="ads-{id}">
  <header>
    <div class="words">
      <h2 id="ads-{id}-title" tabindex="-1">{title}</h2>
      {#if lead}<p class="lead">{lead}</p>{/if}
    </div>
    {#if side}<div class="side">{@render side()}</div>{/if}
  </header>
  {#if errors.length}
    <ul class="errors" data-testid="ads-{id}-errors">{#each errors as e (e)}<li class="field-error">{e}</li>{/each}</ul>
  {/if}
  {@render children()}
</section>

<style>
  .part { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.25rem; padding: 1.5rem 1.75rem 1.75rem; border-radius: var(--radius-lg); min-width: 0; scroll-margin-top: calc(var(--topbar-h) + 1rem); }
  .bad { border-color: var(--t-danger); }
  header { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 0.75rem 1.5rem; }
  .words { flex: 1 1 16rem; min-width: 0; }
  .words h2 { margin: 0; }
  h2:focus { outline: none; }
  .lead { margin: 0.25rem 0 0; max-width: 42rem; font-size: 0.875rem; color: var(--t-text-muted); }
  .errors { list-style: none; margin: -0.25rem 0 0; padding: 0.75rem 1rem; display: grid; gap: 0.25rem; border-radius: var(--radius-sm); background: var(--t-danger-bg); }
  @media (max-width: 40rem) { .part { padding: 1.25rem 1.125rem 1.375rem; } }
</style>
