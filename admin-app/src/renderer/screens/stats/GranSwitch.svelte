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
  .gran { display: inline-flex; gap: 2px; padding: 2px; border-radius: 10px; border: 1px solid var(--t-hairline); }
  .gran-btn {
    min-height: 1.75rem; min-width: 2.5rem; padding: 0.15rem 0.7rem; font: inherit; font-size: 0.8125rem; font-weight: 400;
    color: var(--t-text-muted); background: transparent; border: 0; border-radius: var(--radius-sm); cursor: pointer;
    transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
  }
  .gran-btn:hover { color: var(--t-text); background: var(--t-hover); }
  .gran-btn[aria-pressed='true'] { color: var(--t-text); background: var(--t-selected); }
  .gran-btn:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { .gran-btn { transition: none; } }
</style>
