<script lang="ts">
  // One figure of a StatStrip: a label (with its "i" for the source and the explanation), the number, and whatever
  // the screen puts under it (a comparison chip, one short note). Numbers only: no sparkline, no icon.
  import type { Snippet } from 'svelte';
  import Info from './Info.svelte';

  let { label, value, tip, testid, none = false, small = false, tipClass = 'source', children }: {
    label: string; value: string; tip?: string | string[]; testid?: string; none?: boolean; small?: boolean; tipClass?: string; children?: Snippet;
  } = $props();
  const id = $props.id();
</script>

<section class="fig" aria-labelledby="{id}-l" data-testid={testid}>
  <h3 id="{id}-l" class="label"><span>{label}</span>{#if tip}<Info text={tip} cls={tipClass} />{/if}</h3>
  <p class="value" class:none class:small>{value}</p>
  {@render children?.()}
</section>

<style>
  .fig { min-width: 0; padding: 1rem 1.1rem 0.95rem; display: grid; align-content: start; gap: 0.25rem; background: var(--t-surface); color: var(--t-text); }
  .label { margin: 0; display: flex; align-items: center; gap: 0.4rem; font-size: 0.875rem; font-weight: 400; color: var(--t-text-muted); }
  .value { margin: 0; font-size: 1.75rem; font-weight: 500; line-height: 1.15; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .value.small { font-size: 1.25rem; }
  .value.none { font-size: 0.9375rem; font-weight: 400; color: var(--t-text-muted); }
  .fig :global(.note) { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
</style>
