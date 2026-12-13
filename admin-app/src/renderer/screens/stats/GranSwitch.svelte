<script lang="ts">
  // Day / Week for the Overview chart: offered on Month, Year and All time only (Week is Monday to Sunday).
  import { canGroupByWeek } from '../../lib/statsCompare';
  import type { StatsRange } from '../../lib/statsView';

  let { range, value, onchange }: { range: StatsRange; value: 'day' | 'week'; onchange: (v: 'day' | 'week') => void } = $props();
</script>

{#if canGroupByWeek(range)}
  <div class="gran" role="group" aria-label="Group the chart by" data-testid="chart-gran">
    <button type="button" class="gran-btn" aria-pressed={value === 'day'} onclick={() => onchange('day')}>Day</button>
    <button type="button" class="gran-btn" aria-pressed={value === 'week'} onclick={() => onchange('week')}>Week</button>
  </div>
{/if}

<style>
  .gran { display: inline-flex; gap: 0.25rem; padding: 0.2rem; border-radius: 10px; background: var(--t-surface-strong); border: 1px solid var(--t-border); }
  .gran-btn {
    min-height: 2.75rem; min-width: 2.75rem; padding: 0.3rem 0.85rem; font: inherit; font-size: 0.875rem; font-weight: 600;
    color: var(--t-text); background: transparent; border: 0; border-radius: 8px; cursor: pointer;
  }
  .gran-btn[aria-pressed='true'] { background: var(--t-accent-soft); box-shadow: inset 0 0 0 2px var(--t-text); }
  .gran-btn:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
</style>
