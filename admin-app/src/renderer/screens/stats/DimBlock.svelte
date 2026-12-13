<script lang="ts">
  // One list of a panel (channels, countries, devices, sections...): a chart frame with the bars (named rows, whole-percent
  // shares) and the table behind them (with the "vs previous" column and CSV), then the notes that keep the figures honest.
  // A part that did not load says so in its own words; the server's refusal shows no figure at all.
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import BarList from '../../charts/BarList.svelte';
  import { failedCard, sourceLabel, clampedNote, type Loaded } from '../../lib/stats';
  import { dimView, DAYS_FOOTER, type DimName } from '../../lib/statsPanels';
  import type { StatsRange } from '../../lib/statsView';

  let { title, loaded, dim, range, note, lead }: {
    title: string;
    loaded: Loaded | null;
    dim: DimName;
    range: StatsRange;
    /** One sentence that explains this list (shown under the bars). */
    note?: string;
    /** A sentence above the bars (for example the Tanzania share). */
    lead?: string | null;
  } = $props();

  const fail = $derived(failedCard(loaded));
  const data = $derived(loaded?.state === 'ok' ? loaded.data : null);
  const v = $derived(data ? dimView(data, dim, range) : null);
  const clamp = $derived(data ? clampedNote(data) : null);
  const src = $derived(sourceLabel(typeof data?.source === 'string' ? data.source : 'counter'));
</script>

<section class="card glass" data-testid="dim-{dim}">
  {#if fail}
    <h3 class="t">{title}</h3>
    <p class="none" role="status">{fail.value}</p>
  {:else if v && data}
    {#if clamp}<p class="clamp" data-testid="part-clamp">{clamp}</p>{/if}
    {#if lead}<p class="lead" data-testid="dim-lead">{lead}</p>{/if}
    <ChartFrame {title} source={src} note={v.estNote ?? undefined} footer={DAYS_FOOTER} table={v.table}>
      <BarList rows={v.bars} />
    </ChartFrame>
    <div class="notes">
      {#if note}<p>{note}</p>{/if}
      {#if v.shareNote}<p data-testid="share-note">{v.shareNote}</p>{/if}
      <p data-testid="vs-note">{v.vsNote}</p>
      {#if v.moreNote}<p>{v.moreNote}</p>{/if}
      {#if v.otherNote}<p>{v.otherNote}</p>{/if}
    </div>
  {:else}
    <h3 class="t">{title}</h3>
  {/if}
</section>

<style>
  .card { padding: 1.25rem; border-radius: var(--radius); min-width: 0; color: var(--t-text); display: grid; gap: 0.6rem; }
  .t { margin: 0; font-size: 1rem; font-weight: 700; }
  .clamp { margin: 0; font-size: 0.8125rem; font-weight: 600; color: var(--t-text); }
  .lead { margin: 0; font-size: 1.125rem; font-weight: 700; }
  .none { margin: 0; font-size: 0.9375rem; font-weight: 600; color: var(--t-text-muted); }
  .notes { display: grid; gap: 0.25rem; }
  .notes p { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
</style>
