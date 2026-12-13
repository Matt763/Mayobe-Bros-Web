<script lang="ts">
  // Horizontal bars (countries, sources, pages): the label, a bar in the first series colour, and the value as text in
  // the text colour. An estimated part sits hatched at the end of the bar and is named in words ("of which N
  // estimated"): never colour alone. A plain list, so it reads in order without the table. No rows: "No data for this
  // range." Keys must be distinct (Svelte throws on a repeated key): give "(other pages)" rows their section in the key.
  import { barWidths, isEmptyBars, type BarRow } from './scale';
  import { formatNumber } from '../lib/format';
  import Trunc from '../ui/Trunc.svelte';

  let { rows, max }: { rows: BarRow[]; max?: number } = $props();
  const widths = $derived(barWidths(rows, max));
</script>

{#if isEmptyBars(rows)}
  <p class="empty">No data for this range.</p>
{:else}
<ul class="bar-list">
  {#each rows as r, i (r.key)}
    <li class="row">
      <span class="label"><Trunc text={r.label} full={r.title ?? r.label} /></span>
      <span class="track" aria-hidden="true">
        <span class="bar" data-mark style:width="{widths[i].whole}%">
          {#if widths[i].est > 0}<span class="est" style:width="{(widths[i].est / widths[i].whole) * 100}%"></span>{/if}
        </span>
      </span>
      <span class="value">
        {r.display ?? formatNumber(r.value)}{#if r.est && r.est > 0}{' '}<span class="est-note">(of which {formatNumber(Math.min(r.est, r.value))} estimated)</span>{/if}
      </span>
    </li>
  {/each}
</ul>
{/if}

<style>
  .bar-list { display: grid; gap: 0.45rem; margin: 0; padding: 0; list-style: none; font-size: 0.875rem; color: var(--t-text); }
  .row { display: grid; grid-template-columns: minmax(8rem, 42%) minmax(3rem, 1fr) auto; align-items: center; gap: 0.75rem; min-width: 0; }
  .label { min-width: 0; }
  .track { position: relative; height: 0.75rem; min-width: 2rem; }
  .bar {
    position: absolute; inset: 0 auto 0 0; display: flex; justify-content: flex-end; overflow: hidden;
    background: var(--t-series1); border-radius: 0 4px 4px 0; animation: mbc-bar 0.32s ease-out both;
  }
  .est {
    height: 100%; border-left: 2px solid var(--t-surface-strong);
    background: repeating-linear-gradient(45deg, var(--t-surface-strong) 0 2px, transparent 2px 5px);
  }
  .value { font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
  .est-note { color: var(--t-text-muted); }
  .empty { margin: 0; padding: 1rem 0; color: var(--t-text-muted); font-size: 0.875rem; }
  @keyframes mbc-bar { from { opacity: 0; } to { opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { .bar { animation: none; } }
</style>
