<script lang="ts">
  // The top of every screen (old panel): optional eyebrow with the accent tick, the H1 (focus lands here when a page
  // opens), a one-line muted subtitle, and the screen's actions on the right.
  import type { Snippet } from 'svelte';

  let { title, subtitle, eyebrow, actions }: { title: string; subtitle?: string; eyebrow?: string; actions?: Snippet } = $props();
</script>

<header class="ph">
  <div class="words">
    {#if eyebrow}<p class="eyebrow">{eyebrow}</p>{/if}
    <h1 tabindex="-1">{title}</h1>
    {#if subtitle}<p class="sub">{subtitle}</p>{/if}
  </div>
  {#if actions}<div class="actions">{@render actions()}</div>{/if}
</header>

<style>
  .ph { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 1rem 1.5rem; margin-bottom: 1.5rem; }
  .words { min-width: 0; flex: 1 1 20rem; }
  .eyebrow {
    display: flex; align-items: center; gap: 0.5rem; margin: 0 0 0.4rem; font-size: 11px; font-weight: 700; letter-spacing: 0.12em;
    text-transform: uppercase; color: var(--t-text-muted);
  }
  .eyebrow::before { content: ''; width: 3px; height: 0.95rem; border-radius: 2px; background: var(--t-accent); }
  h1 { margin: 0; font-size: 1.625rem; line-height: 1.2; overflow-wrap: anywhere; }
  h1:focus { outline: none; }
  .sub { margin: 0.3rem 0 0; color: var(--t-text-muted); overflow-wrap: anywhere; }
  .actions { display: flex; flex-wrap: wrap; gap: 0.6rem; }
</style>
