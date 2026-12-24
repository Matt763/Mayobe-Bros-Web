<script lang="ts">
  // Columns in time order (Real time: views per minute, 30 columns, oldest on the left, the current minute last and
  // dotted because it is still counting). SVG by hand, y from 0, whole-number ticks, a recessive grid. The plot is an
  // image with a text alternative (the summary) and the table is one press away in ChartFrame. A zero is drawn as no
  // column (a real count of 0); no minutes at all says "No data for this range.".
  // Live updates move in place with transform and opacity only: each minute is a slot that slides to its place
  // (translateX), its column is scaled from the baseline (scaleY), and a new minute fades in. Nothing moves under reduced motion.
  import { niceTicks } from './scale';
  import { formatNumber, formatTick } from '../lib/format';
  import { columnSummary, minuteAxisLabel, type Column } from '../lib/statsCompare';

  let { rows, height = 180 }: { rows: Column[]; height?: number } = $props();

  let width = $state(640);
  const PAD = { top: 10, bottom: 26, left: 42, right: 8 };
  const plotW = $derived(Math.max(60, width - PAD.left - PAD.right));
  const plotH = $derived(Math.max(40, height - PAD.top - PAD.bottom));
  const maxVal = $derived(Math.max(0, ...rows.map((r) => r.value)));
  const ticks = $derived(niceTicks(0, maxVal, 3, { integer: true }));
  const yMax = $derived(ticks[ticks.length - 1] || 1);
  const slot = $derived(rows.length ? plotW / rows.length : plotW);
  const bw = $derived(Math.max(2, slot * 0.7));
  const x = (i: number) => PAD.left + i * slot + (slot - bw) / 2;
  const y = (v: number) => PAD.top + plotH * (1 - v / yMax);
  const grow = (v: number) => Math.min(1, Math.max(1 / plotH, v / yMax));
  const summary = $derived(columnSummary(rows));
</script>

<div class="columns" bind:clientWidth={width} data-testid="column-chart">
  {#if rows.length === 0}
    <p class="empty">No data for this range.</p>
  {:else}
    <div class="plot" role="img" aria-label={summary}>
      <svg class="svg" {width} {height} viewBox="0 0 {width} {height}" aria-hidden="true" focusable="false">
        {#each ticks as t (t)}
          <line x1={PAD.left} x2={PAD.left + plotW} y1={y(t)} y2={y(t)} class={t === 0 ? 'axis' : 'grid'} />
          <text x={PAD.left - 6} y={y(t)} class="tick tick-y">{formatTick(t)}</text>
        {/each}
        {#each rows as r, i (r.key)}
          {#if r.value > 0}
            <g class="slot" style:transform="translateX({x(i)}px)">
              <rect x="0" y={PAD.top} width={bw} height={plotH} class="col" class:partial={r.partial} style:transform="scaleY({grow(r.value)})">
                <title>{`${r.label}: ${formatNumber(r.value)} ${r.value === 1 ? 'view' : 'views'}${r.partial ? ', still counting' : ''}`}</title>
              </rect>
            </g>
          {/if}
        {/each}
        {#each rows as r, i (r.key)}
          {@const l = minuteAxisLabel(i, rows.length)}
          {#if l}
            <text x={x(i) + bw / 2} y={PAD.top + plotH + 17} class="tick tick-x" text-anchor={i === 0 ? 'start' : i === rows.length - 1 ? 'end' : 'middle'}>{l}</text>
          {/if}
        {/each}
      </svg>
    </div>
    {#if rows.some((r) => r.partial && r.value > 0)}
      <ul class="legend">
        <li><span class="key key-dotted" data-mark-edge aria-hidden="true"></span>Dotted: this minute, still counting</li>
      </ul>
    {/if}
  {/if}
</div>

<style>
  .columns { min-width: 0; }
  .empty { margin: 0; padding: 1.5rem 0; color: var(--t-text-muted); font-size: 0.875rem; }
  .plot { border-radius: var(--radius-sm); }
  .svg { display: block; overflow: hidden; animation: mbc-in 0.32s ease-out both; }
  .grid { stroke: var(--t-grid); stroke-width: 1; }
  .axis { stroke: var(--t-axis); stroke-width: 1; }
  .tick { fill: var(--t-text-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
  .tick-y { text-anchor: end; dominant-baseline: middle; }
  .slot { transition: transform 280ms var(--ease); animation: mbc-slot 280ms var(--ease) both; }
  .col { fill: var(--t-series1); transform-box: fill-box; transform-origin: 50% 100%; transition: transform 280ms var(--ease); }
  .col.partial { fill: color-mix(in srgb, var(--t-series1) 22%, transparent); stroke: var(--t-series1); stroke-width: 2; stroke-dasharray: 2 3; vector-effect: non-scaling-stroke; }
  .legend { display: flex; flex-wrap: wrap; gap: 0.35rem 1rem; margin: 0.6rem 0 0; padding: 0; list-style: none; font-size: 0.8125rem; color: var(--t-text); }
  .legend li { display: inline-flex; align-items: center; gap: 0.4rem; }
  .key { width: 12px; height: 12px; border-radius: 2px; display: inline-block; }
  .key-dotted { border: 2px dotted var(--t-series1); background: color-mix(in srgb, var(--t-series1) 22%, transparent); }
  @keyframes mbc-in { from { opacity: 0; } to { opacity: 1; } }
  @keyframes mbc-slot { from { opacity: 0; } to { opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { .svg, .slot { animation: none; } .slot, .col { transition: none; } }
</style>
