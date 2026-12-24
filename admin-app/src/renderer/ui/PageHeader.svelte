<script lang="ts">
  // The top of every screen: the H1 (focus lands here when a page opens), an optional one-line muted subtitle, and the
  // screen's actions on the right.
  import type { Snippet } from 'svelte';

  let { title, subtitle, actions }: { title: string; subtitle?: string; actions?: Snippet } = $props();
</script>

<header class="ph">
  <div class="words">
    <h1 tabindex="-1">{title}</h1>
    {#if subtitle}<p class="sub">{subtitle}</p>{/if}
  </div>
  {#if actions}<div class="actions">{@render actions()}</div>{/if}
</header>

<style>
  .ph { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 1rem 1.5rem; margin-bottom: 1.75rem; }
  .words { min-width: 0; flex: 1 1 20rem; }
  h1 { margin: 0; font-family: var(--font-display); font-size: var(--fs-title); font-weight: 500; line-height: var(--lh-tight); letter-spacing: -0.015em; overflow-wrap: anywhere; }
  h1:focus { outline: none; }
  .sub { margin: 0.25rem 0 0; font-size: 0.9375rem; color: var(--t-text-muted); overflow-wrap: anywhere; }
  .actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
</style>
