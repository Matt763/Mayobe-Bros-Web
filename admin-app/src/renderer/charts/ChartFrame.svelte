<script lang="ts">
  // The frame of every chart: the title, its source under it (no number without its source), an optional note, and
  // a "Show table" / "Show chart" toggle (aria-pressed) that swaps the chart for its data table, one press away.
  import type { Snippet } from 'svelte';
  import DataTable, { type Column, type Row } from './DataTable.svelte';

  let { title, source, note, footer, table, children }: {
    title: string;
    /** Where the numbers come from, e.g. "our counter" (shown as "Source: our counter"). */
    source: string;
    note?: string;
    /** A line under the chart (for example the time zone of the days). */
    footer?: string;
    table: { columns: Column[]; rows: Row[] };
    children?: Snippet;
  } = $props();

  const id = $props.id();
  let showTable = $state(false);
</script>

<figure class="chart-frame" aria-labelledby="{id}-title">
  <header class="head">
    <div class="titles">
      <h3 id="{id}-title" class="title">{title}</h3>
      <p class="source">Source: {source}</p>
      {#if note}<p class="note">{note}</p>{/if}
    </div>
    <button type="button" class="toggle" aria-pressed={showTable} aria-controls="{id}-body" onclick={() => (showTable = !showTable)}>
      {showTable ? 'Show chart' : 'Show table'}
    </button>
  </header>
  <div id="{id}-body" class="body">
    {#if showTable}
      <DataTable columns={table.columns} rows={table.rows} caption="{title}. Source: {source}" />
    {:else}
      {@render children?.()}
    {/if}
  </div>
  {#if footer}<p class="footer" data-testid="chart-footer">{footer}</p>{/if}
</figure>

<style>
  .chart-frame { margin: 0; min-width: 0; display: grid; gap: 0.75rem; }
  .head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap; }
  .titles { min-width: 0; }
  .title { margin: 0; font-size: 1rem; font-weight: 700; color: var(--t-text); }
  .source, .note { margin: 0.15rem 0 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .toggle {
    min-height: 2rem; padding: 0.3rem 0.75rem; font: inherit; font-size: 0.875rem; font-weight: 600; border-radius: 8px;
    color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-border); cursor: pointer;
    transition: background-color 0.2s;
  }
  .toggle:hover { background: var(--t-accent-soft); }
  .toggle[aria-pressed='true'] { background: var(--t-accent-soft); }
  .toggle:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .body { min-width: 0; }
  .footer { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  @media (prefers-reduced-motion: reduce) { .toggle { transition: none; } }
</style>
