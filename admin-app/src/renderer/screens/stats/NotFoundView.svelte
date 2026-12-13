<script lang="ts">
  // Stats > 404 pages: addresses readers asked for that do not exist, how often, and the first and last day they were
  // asked for within the chosen range. A path opens on the site (the browser, through the app's allow-list: only
  // https://mayobebros.com paths, built by siteLink) so the owner can see what the reader saw; "(other paths)" has no link.
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import Trunc from '../../ui/Trunc.svelte';
  import { failedCard, sourceLabel, clampedNote, type Loaded } from '../../lib/stats';
  import { notFoundRows, DAYS_FOOTER } from '../../lib/statsPanels';
  import type { StatsRange } from '../../lib/statsView';

  let { loaded }: { loaded: Loaded | null; range: StatsRange } = $props();
  const fail = $derived(failedCard(loaded));
  const data = $derived(loaded?.state === 'ok' ? loaded.data : null);
  const rows = $derived(data ? notFoundRows(data) : []);
  const table = $derived({
    columns: [
      { key: 'path', label: 'Address' }, { key: 'n', label: 'Counted', numeric: true }, { key: 'est', label: 'Estimated', numeric: true },
      { key: 'first', label: 'First seen' }, { key: 'last', label: 'Last seen' },
    ],
    rows: rows.map((r) => ({ path: r.path, n: r.n >= 5 || r.n === 0 ? r.n : r.count, est: r.est, first: r.first, last: r.last })),
  });
  const clamp = $derived(data ? clampedNote(data) : null);
  const src = $derived(sourceLabel(typeof data?.source === 'string' ? data.source : 'counter'));
</script>

<section class="card glass" data-testid="notfound-list">
  {#if fail}
    <p class="none" role="status">{fail.value}</p>
  {:else if data}
    {#if clamp}<p class="clamp" data-testid="part-clamp">{clamp}</p>{/if}
    <ChartFrame title="Addresses that were not found" source={src} footer={DAYS_FOOTER} {table}>
      {#if rows.length === 0}
        <p class="none">No data for this range.</p>
      {:else}
        <ul class="rows">
          {#each rows as r (r.key)}
            <li class="row" data-testid="notfound-row">
              <span class="path">
                {#if r.href}
                  <Trunc text={r.path} own>
                    <a href={r.href} target="_blank" rel="noopener noreferrer">{r.path}<span class="visually-hidden"> (opens the page on the site in the browser)</span></a>
                  </Trunc>
                {:else}<Trunc text={r.path} />{/if}
              </span>
              <span class="n">{r.count}</span>
              <span class="days">{#if r.first}First seen {r.first}. Last seen {r.last}.{:else}No days given.{/if}</span>
            </li>
          {/each}
        </ul>
      {/if}
    </ChartFrame>
    <div class="notes">
      <p>First seen and last seen are days within the range you chose, not the first time the address was ever asked for.</p>
      <p>"(other paths)" groups the addresses beyond the most asked for of each day.</p>
      {#if data.truncated}<p>Only the first addresses are listed.</p>{/if}
    </div>
  {/if}
</section>

<style>
  .card { padding: 1.25rem; border-radius: var(--radius); min-width: 0; color: var(--t-text); display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.6rem; }
  .clamp { margin: 0; font-size: 0.8125rem; font-weight: 600; }
  .none { margin: 0; font-size: 0.9375rem; font-weight: 600; color: var(--t-text-muted); }
  .rows { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.35rem; margin: 0; padding: 0; list-style: none; font-size: 0.875rem; }
  .row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.1rem 0.75rem; min-width: 0; align-items: center; }
  .path { min-width: 0; }
  .path a { position: relative; color: var(--t-text); text-decoration: underline; display: inline-block; min-height: 2.75rem; line-height: 2.75rem; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: middle; }
  .path a:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .n { font-variant-numeric: tabular-nums; font-weight: 600; text-align: right; }
  .days { grid-column: 1 / -1; font-size: 0.8125rem; color: var(--t-text-muted); }
  .notes { display: grid; gap: 0.25rem; }
  .notes p { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
</style>
