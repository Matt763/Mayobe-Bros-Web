<script lang="ts">
  // The frame of every chart: the title with an "i" that holds where the numbers come from (no number without its
  // source: the text is in the page and drawn on hover and focus), one short note when the chart has something to
  // say about itself (sampled hours, missing days), and a "Show table" / "Show chart" toggle (aria-pressed) that swaps
  // the chart for its data table, one press away. The screen prints its day convention once, in its own footer; a
  // chart whose days differ from the screen's says so in the "i" (the `footer` text).
  import type { Snippet } from 'svelte';
  import DataTable, { type Column, type Row } from './DataTable.svelte';
  import Info from '../screens/stats/Info.svelte';

  let { title, source, note, footer, about, table, actions, children }: {
    title: string;
    /** Where the numbers come from, e.g. "our counter" (kept as "Source: our counter" in the "i"). */
    source: string;
    /** One short line under the title (what is estimated or missing). */
    note?: string;
    /** The day convention of this chart (kept in the "i"). */
    footer?: string;
    /** More lines for the "i": what the chart means. */
    about?: string[];
    table: { columns: Column[]; rows: Row[] };
    /** Controls drawn before the table toggle (the Day / Week switch). */
    actions?: Snippet;
    children?: Snippet;
  } = $props();

  const id = $props.id();
  let showTable = $state(false);
  const tip = $derived([`Source: ${source}`, ...(footer ? [footer] : []), ...(about ?? [])]);
</script>

<figure class="chart-frame" aria-labelledby="{id}-title">
  <header class="head">
    <h3 id="{id}-title" class="title"><span>{title}</span><Info text={tip} cls="source" label="About {title}" /></h3>
    <div class="tools">
      {@render actions?.()}
      <button type="button" class="toggle" aria-pressed={showTable} aria-controls="{id}-body" onclick={() => (showTable = !showTable)}>
        {showTable ? 'Show chart' : 'Show table'}
      </button>
    </div>
    {#if note}<p class="note" data-testid="chart-note">{note}</p>{/if}
  </header>
  <div id="{id}-body" class="body">
    {#if showTable}
      <DataTable columns={table.columns} rows={table.rows} caption="{title}. Source: {source}" />
    {:else}
      {@render children?.()}
    {/if}
  </div>
</figure>

<style>
  .chart-frame { margin: 0; min-width: 0; display: grid; gap: 0.75rem; }
  .head { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 0.35rem 0.75rem; }
  .tools { display: flex; align-items: center; justify-content: flex-end; gap: 0.5rem; flex-wrap: wrap; }
  .title { margin: 0; display: flex; align-items: center; gap: 0.4rem; min-width: 0; font-size: 0.9375rem; font-weight: 500; color: var(--t-text); }
  .note { grid-column: 1 / -1; margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .toggle {
    min-height: 1.75rem; padding: 0.15rem 0.6rem; font: inherit; font-size: 0.8125rem; font-weight: 400; border-radius: var(--radius-sm);
    color: var(--t-text-muted); background: none; border: 1px solid var(--t-hairline); cursor: pointer;
    transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
  }
  .toggle:hover { color: var(--t-text); background: var(--t-hover); }
  .toggle[aria-pressed='true'] { color: var(--t-text); background: var(--t-selected); }
  .toggle:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .body { min-width: 0; }
  @media (prefers-reduced-motion: reduce) { .toggle { transition: none; } }
</style>
