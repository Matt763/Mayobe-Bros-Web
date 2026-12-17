<script lang="ts">
  // The row of figures at the top of a screen: one flat panel, the figures divided by hairlines (not four separate
  // cards). Four across when there is room, two across below 34rem. `cols` is the count of figures in the first row.
  import type { Snippet } from 'svelte';

  let { cols = 4, testid, flat = false, children }: { cols?: 2 | 3 | 4; testid?: string; /** Inside a panel that already has its edge: no second border, only the hairlines between the figures. */ flat?: boolean; children: Snippet } = $props();
</script>

<div class="wrap" data-testid={testid}>
  <div class="strip" class:flat style:--cols={cols}>{@render children()}</div>
</div>

<style>
  .wrap { container-type: inline-size; min-width: 0; }
  .strip {
    display: grid; grid-template-columns: repeat(var(--cols), minmax(0, 1fr)); gap: 1px; min-width: 0;
    background: var(--t-hairline); border: 1px solid var(--t-hairline); border-radius: var(--radius); overflow: hidden;
  }
  .strip.flat { border: 0; border-radius: 0; margin-top: 0.25rem; }
  @container (max-width: 34rem) {
    .strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .strip > :global(*:last-child:nth-child(odd)) { grid-column: 1 / -1; }
  }
</style>
