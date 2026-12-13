<script lang="ts">
  // A sparkline: the same days as the chart beside it, a gap left blank, estimated days dashed, today so far dotted,
  // an end dot. A picture only (aria-hidden): the card's own text carries the value, so nothing here needs reading.
  import { sparkGeometry } from './spark';

  let { points, est = [], partial = [], width = 120, height = 32 }: {
    points: (number | null)[];
    est?: boolean[];
    partial?: boolean[];
    width?: number;
    height?: number;
  } = $props();

  const g = $derived(sparkGeometry(points, est, partial, width, height));
</script>

{#if g.count > 0}
  <svg class="spark" {width} {height} viewBox="0 0 {width} {height}" aria-hidden="true" focusable="false" data-testid="sparkline">
    <g class="ink">
      <path d={g.solid} class="line" />
      <path d={g.dashed} class="line dashed" />
      <path d={g.dotted} class="line dotted" />
      {#each g.dots as d (d.i)}<circle cx={d.x} cy={d.y} r="2" class:hollow={d.est} />{/each}
      {#if g.end}<circle cx={g.end.x} cy={g.end.y} r="3" class="end" class:hollow={g.end.est || g.end.partial} />{/if}
    </g>
  </svg>
{/if}

<style>
  .spark { display: block; overflow: visible; max-width: 100%; }
  .ink { stroke: var(--t-series1); fill: var(--t-series1); }
  .line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
  .dashed { stroke-dasharray: 4 3; stroke-linecap: butt; }
  .dotted { stroke-dasharray: 1 3.5; }
  circle { stroke: none; }
  .hollow { fill: var(--t-surface-strong); stroke: var(--t-series1); stroke-width: 2; }
</style>
