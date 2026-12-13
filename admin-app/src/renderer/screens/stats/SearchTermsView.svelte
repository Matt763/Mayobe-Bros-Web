<script lang="ts">
  // Stats > Site search: what readers typed into the site's search, as the counter stored it. "No results" is a word on
  // the row (never colour alone). "(rare terms)" and "(number or address removed)" are shown literally and explained.
  // Counts under 5 say "fewer than 5". The server gives no earlier-period figure for this list, so it has no change column.
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import BarList from '../../charts/BarList.svelte';
  import { failedCard, sourceLabel, clampedNote, type Loaded } from '../../lib/stats';
  import { termRows, TERM_NOTES, DAYS_FOOTER } from '../../lib/statsPanels';
  import type { StatsRange } from '../../lib/statsView';
  import type { BarRow } from '../../charts/scale';

  let { loaded }: { loaded: Loaded | null; range: StatsRange } = $props();
  const fail = $derived(failedCard(loaded));
  const data = $derived(loaded?.state === 'ok' ? loaded.data : null);
  const rows = $derived(data ? termRows(data) : []);
  const bars = $derived<BarRow[]>(rows.map((r) => ({ key: r.key, label: r.label, value: r.n, display: r.count, title: `${r.term}: ${r.mark}` })));
  const table = $derived({
    columns: [{ key: 'name', label: 'Search' }, { key: 'result', label: 'Result' }, { key: 'count', label: 'Searches', numeric: true }, { key: 'est', label: 'Estimated', numeric: true }],
    rows: rows.map((r) => ({ name: r.term, result: r.mark, count: r.n >= 5 || r.n === 0 ? r.n : r.count, est: r.est })),
  });
  const hasRare = $derived(rows.some((r) => r.term === '(rare terms)'));
  const hasRemoved = $derived(rows.some((r) => r.term === '(number or address removed)'));
  const clamp = $derived(data ? clampedNote(data) : null);
  const src = $derived(sourceLabel(typeof data?.source === 'string' ? data.source : 'counter'));
</script>

<section class="card glass" data-testid="search-terms">
  {#if fail}
    <p class="none" role="status">{fail.value}</p>
  {:else if data}
    {#if clamp}<p class="clamp" data-testid="part-clamp">{clamp}</p>{/if}
    <ChartFrame title="What readers searched for" source={src} footer={DAYS_FOOTER} {table}>
      <BarList rows={bars} />
      {#if rows.some((r) => r.none)}<p class="mark-note">A row that ends with "(no results)" is a search that found nothing.</p>{/if}
    </ChartFrame>
    <div class="notes">
      <p>Each search is counted once for a term and a result: the same words can appear twice, once with results and once with none.</p>
      {#if hasRare}<p data-testid="note-rare">{TERM_NOTES.rare}</p>{/if}
      {#if hasRemoved}<p data-testid="note-removed">{TERM_NOTES.removed}</p>{/if}
      {#if data.truncated}<p>Only the first terms are listed.</p>{/if}
    </div>
  {/if}
</section>

<style>
  .card { padding: 1.25rem; border-radius: var(--radius); min-width: 0; color: var(--t-text); display: grid; gap: 0.6rem; }
  .clamp { margin: 0; font-size: 0.8125rem; font-weight: 600; }
  .none { margin: 0; font-size: 0.9375rem; font-weight: 600; color: var(--t-text-muted); }
  .notes { display: grid; gap: 0.25rem; }
  .notes p, .mark-note { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .mark-note { margin-top: 0.5rem; }
</style>
