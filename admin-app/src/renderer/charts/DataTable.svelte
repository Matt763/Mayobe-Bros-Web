<script lang="ts" module>
  export interface Column {
    key: string;
    label: string;
    /** Right-aligned, tabular figures, sorted as numbers. */
    numeric?: boolean;
  }
  export type Cell = string | number | null;
  export type Row = Record<string, Cell>;
</script>

<script lang="ts">
  // The table behind a chart (and any stats table): sortable by any column (a button in each header, aria-sort on the
  // sorted one), numbers right-aligned and tabular. A null cell is a gap day and says "No data", never 0; no rows at
  // all is one row "No data for this range.". The scroll box is focusable (Tab to it, then the arrow keys scroll it).
  import { formatNumber } from '../lib/format';
  import { toCsv, csvName } from './csv';
  import { downloadText } from './download';

  let { columns, rows, caption }: { columns: Column[]; rows: Row[]; caption?: string } = $props();

  let sortKey = $state<string | null>(null);
  let dir = $state<'ascending' | 'descending'>('ascending');

  const sorted = $derived.by(() => {
    if (!sortKey) return rows;
    const col = columns.find((c) => c.key === sortKey);
    const k = sortKey;
    const sign = dir === 'ascending' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const x = a[k];
      const y = b[k];
      if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1; // gaps always last
      if (y === null || y === undefined) return -1;
      if (col?.numeric) {
        const nx = Number(x);
        const ny = Number(y);
        return ((Number.isFinite(nx) ? nx : 0) - (Number.isFinite(ny) ? ny : 0)) * sign; // "fewer than 5" sorts as 0
      }
      return String(x).localeCompare(String(y)) * sign;
    });
  });

  function sortBy(key: string) {
    if (sortKey === key) dir = dir === 'ascending' ? 'descending' : 'ascending';
    else {
      sortKey = key;
      dir = 'ascending';
    }
  }

  /** The CSV of what the table shows (every row, in the order on screen; a gap says "No data"). */
  function downloadCsv() {
    downloadText(csvName(caption ?? 'table'), toCsv(columns, sorted), 'text/csv;charset=utf-8');
  }

  const show = (c: Column, v: Cell | undefined) => (v === null || v === undefined ? 'No data' : c.numeric && typeof v === 'number' ? formatNumber(v) : String(v));
</script>

<div class="tools">
  <button type="button" class="csv" onclick={downloadCsv} data-testid="csv-download">Download CSV</button>
</div>
<!-- the scroll box is in the Tab order so a keyboard can scroll past the rows that fit (90 days do not) -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="wrap" role="region" aria-label={caption ?? 'Data table'} tabindex="0">
  <table class="dt">
    {#if caption}<caption>{caption}</caption>{/if}
    <thead>
      <tr>
        {#each columns as c (c.key)}
          <th scope="col" class:num={c.numeric} aria-sort={sortKey === c.key ? dir : undefined}>
            <button type="button" class="sort" onclick={() => sortBy(c.key)}>
              {c.label}<span class="arrow" aria-hidden="true">{sortKey === c.key ? (dir === 'ascending' ? '▲' : '▼') : ''}</span>
            </button>
          </th>
        {/each}
      </tr>
    </thead>
    <tbody>
      {#if rows.length === 0}
        <tr><td class="empty" colspan={columns.length}>No data for this range.</td></tr>
      {/if}
      {#each sorted as r, i (i)}
        <tr>
          {#each columns as c, j (c.key)}
            {#if j === 0}
              <th scope="row" class:num={c.numeric} class:gap={r[c.key] === null}>{show(c, r[c.key])}</th>
            {:else}
              <td class:num={c.numeric} class:gap={r[c.key] === null}>{show(c, r[c.key])}</td>
            {/if}
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
</div>

<style>
  .tools { display: flex; justify-content: flex-end; margin-bottom: 0; }
  .csv {
    min-height: 2.75rem; min-width: 2.75rem; padding: 0 0.75rem; font: inherit; font-size: 0.8125rem; font-weight: 400; border-radius: var(--radius-sm);
    color: var(--t-text-muted); background: none; border: 1px solid transparent; cursor: pointer;
  }
  .csv:hover { color: var(--t-text); background: var(--t-hover); border-color: var(--t-hairline); }
  .csv:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .wrap { max-height: 22rem; overflow: auto; border-radius: 10px; }
  .wrap:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .dt { width: 100%; border-collapse: collapse; font-size: 0.875rem; color: var(--t-text); }
  /* the table's name is the region's label and the panel's title above it: the caption stays for screen readers only */
  caption { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  th, td { padding: 0.4rem 0.6rem; text-align: left; border-bottom: 1px solid var(--t-grid); }
  /* the table keeps the WHOLE text of a long label (a 404 path, a campaign name): it wraps inside the cell, so the
     table never grows wider than its scroll box */
  td { overflow-wrap: break-word; }
  /* numbers and dates never break inside: "fewer than 5" and "13 December 2026" stay whole; only the first column (a
     label) may break anywhere, and it keeps room for a date so it is never squeezed to one letter per line */
  .num { white-space: nowrap; }
  tbody th { font-weight: 500; max-width: 26rem; min-width: 9rem; overflow-wrap: anywhere; }
  thead th { position: sticky; top: 0; background: var(--t-surface-strong); font-weight: 500; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .gap { color: var(--t-text-muted); font-style: italic; }
  .empty { color: var(--t-text-muted); padding: 1rem 0.6rem; }
  .sort {
    display: inline-flex; gap: 0.25rem; align-items: center; padding: 0.1rem 0.2rem; margin: -0.1rem -0.2rem;
    font: inherit; font-weight: 500; color: inherit; background: none; border: 0; border-radius: 4px; cursor: pointer;
  }
  .num .sort { flex-direction: row-reverse; }
  .sort:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 1px; }
  .arrow { font-size: 0.65rem; color: var(--t-text-muted); min-width: 0.65rem; }
</style>
