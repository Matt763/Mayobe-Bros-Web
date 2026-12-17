<script lang="ts">
  // Horizontal bars (countries, sources, pages): the label, a bar in the first series colour, and the value as text in
  // the text colour. An estimated part sits hatched at the end of the bar and is named in words ("of which N
  // estimated"): never colour alone. A plain list, so it reads in order without the table. No rows: "No data for this
  // range." Keys must be distinct (Svelte throws on a repeated key): give "(other pages)" rows their section in the key.
  import { barWidths, isEmptyBars, type BarRow } from './scale';
  import { formatNumber } from '../lib/format';
  import Trunc from '../ui/Trunc.svelte';

  let { rows, max, empty = 'No data for this range.' }: { rows: BarRow[]; max?: number; /** What an empty list says (a live window says "No views yet."). */ empty?: string } = $props();
  const widths = $derived(barWidths(rows, max));
</script>

{#if isEmptyBars(rows)}
  <p class="empty">{empty}</p>
{:else}
<ul class="bar-list">
  {#each rows as r, i (r.key)}
    <li class="row">
      <span class="label"><Trunc text={r.label} full={r.title ?? r.label} /></span>
      <span class="value">
        {r.display ?? formatNumber(r.value)}{#if r.est && r.est > 0}{' '}<span class="est-note">(of which {formatNumber(Math.min(r.est, r.value))} estimated)</span>{/if}
      </span>
      <span class="track" aria-hidden="true">
        <span class="bar" data-mark style:width="{widths[i].whole}%">
          {#if widths[i].est > 0}<span class="est" style:width="{(widths[i].est / widths[i].whole) * 100}%"></span>{/if}
        </span>
      </span>
    </li>
  {/each}
</ul>
{/if}

<style>
  /* a ranked list: the label and the value on one line, a thin bar under them (the bar is the share of the largest row) */
  .bar-list { display: grid; gap: 0.7rem; margin: 0; padding: 0; list-style: none; font-size: 0.875rem; color: var(--t-text); }
  .row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: baseline; gap: 0.25rem 0.75rem; min-width: 0; }
  .label { min-width: 0; }
  .track { position: relative; grid-column: 1 / -1; height: 4px; min-width: 2rem; background: var(--t-hairline); border-radius: 2px; }
  .bar {
    position: absolute; inset: 0 auto 0 0; display: flex; justify-content: flex-end; overflow: hidden;
    background: var(--t-series1); border-radius: 2px; animation: mbc-bar 0.32s ease-out both; transition: width 280ms var(--ease); /* a 4 px bar: the one width transition */
  }
  .est {
    height: 100%; border-left: 2px solid var(--t-surface-strong);
    background: repeating-linear-gradient(45deg, var(--t-surface-strong) 0 2px, transparent 2px 5px);
  }
  .value { font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
  .est-note { color: var(--t-text-muted); }
  .empty { margin: 0; padding: 0.5rem 0; color: var(--t-text-muted); font-size: 0.875rem; }
  .row { animation: mbc-row 280ms var(--ease) both; }
  @keyframes mbc-bar { from { opacity: 0; } to { opacity: 1; } }
  @keyframes mbc-row { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) { .bar, .row { animation: none; } .bar { transition: none; } }
</style>
