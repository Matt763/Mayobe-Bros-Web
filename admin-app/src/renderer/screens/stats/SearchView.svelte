<script lang="ts">
  // Stats > Google Search: how the site does in Google, from Search Console (saved daily by the server). Two lists, Words
  // (what people typed) and Pages, each with clicks, impressions, click rate and average position, sortable, with a CSV;
  // clicks and impressions as TWO charts (different units, never one chart with two scales); and the list "Good position,
  // few clicks". Every block names its source; the days are Pacific Time (Google's days) and about 3 days behind. A
  // day with no figures is a gap, never 0. Not connected: one plain card that says what is missing and that the owner
  // sets it up, with no figure and no chart. Search Console clicks are clicks on Google results, not visits to the site,
  // and no number here is added to the counter's views.
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import LineChart from '../../charts/LineChart.svelte';
  import DataTable from '../../charts/DataTable.svelte';
  import Trunc from '../../ui/Trunc.svelte';
  import Button from '../../ui/Button.svelte';
  import { rewriteCandidates, rewriteUnchecked, REWRITE_HINT, REWRITE_RULE, LOAD_FAILED, STATS_REFUSED, NOT_COLLECTED } from '../../lib/stats';
  import {
    googleState, GOOGLE_EMPTY, googleNotes, googleCards, googleChart, googleRows, googleTable, ctrText, GOOGLE_NOT_CONNECTED, GOOGLE_DAYS_FOOTER, GOOGLE_SOURCE,
    type GoogleBy, type GoogleLoad,
  } from '../../lib/statsGoogle';
  import { formatNumber } from '../../lib/format';
  import { tick } from 'svelte';

  let { load, by, onby, onretry }: { load: GoogleLoad; by: GoogleBy; onby: (b: GoogleBy) => void; onretry: () => void } = $props();

  const TABS: { id: GoogleBy; label: string }[] = [{ id: 'query', label: 'Words' }, { id: 'page', label: 'Pages' }];
  const loaded = $derived(by === 'query' ? load.words : load.pages);
  const st = $derived(googleState(loaded));
  const data = $derived(loaded?.state === 'ok' ? loaded.data : null);
  const notes = $derived(data ? googleNotes(data) : null);
  const cards = $derived(data ? googleCards(data) : []);
  const chart = $derived(data ? googleChart(data) : null);
  const rows = $derived(data ? googleRows(data) : []);
  const table = $derived(data ? googleTable(data, by) : null);
  const picks = $derived(rewriteCandidates(rows));
  const unchecked = $derived(rewriteUnchecked(rows));
  const what = $derived(by === 'page' ? 'page' : 'word');
  const hasDays = $derived(!!chart && chart.days.length > 0);

  let strip = $state<HTMLElement | null>(null);
  async function onKey(e: KeyboardEvent) {
    const i = TABS.findIndex((t) => t.id === by);
    const next = e.key === 'ArrowRight' ? (i + 1) % TABS.length : e.key === 'ArrowLeft' ? (i - 1 + TABS.length) % TABS.length : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    onby(TABS[next].id);
    await tick();
    strip?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }
</script>

<div class="gv" data-testid="google-view">
  <div class="tabs" role="tablist" aria-label="Google Search lists" tabindex="-1" bind:this={strip} onkeydown={onKey} data-testid="google-tabs">
    {#each TABS as t (t.id)}
      <button type="button" role="tab" id="gtab-{t.id}" aria-selected={by === t.id} aria-controls="gpanel" tabindex={by === t.id ? 0 : -1} onclick={() => onby(t.id)}>{t.label}</button>
    {/each}
  </div>

  <div id="gpanel" role="tabpanel" aria-labelledby="gtab-{by}" class="panel">
    {#if st === 'failed' || st === 'refused'}
      <div class="fail" role={st === 'failed' ? 'alert' : 'status'} data-testid="google-fail">
        <p class="none">{st === 'failed' ? LOAD_FAILED : STATS_REFUSED}</p>
        {#if st === 'failed'}<Button size="sm" icon="refresh-cw" onclick={onretry}>Retry</Button>{/if}
      </div>
    {:else if st === 'not-connected'}
      <section class="card glass" aria-labelledby="g-nc" data-testid="google-not-connected">
        <h3 id="g-nc">{GOOGLE_NOT_CONNECTED.title}</h3>
        <p class="body">{GOOGLE_NOT_CONNECTED.body}</p>
        <p class="source" data-source="search-console">Source: {GOOGLE_SOURCE}</p>
      </section>
    {:else if st === 'empty'}
      <section class="card glass" aria-labelledby="g-empty" data-testid="google-empty">
        <h3 id="g-empty">Google Search</h3>
        <p class="body">{GOOGLE_EMPTY}</p>
        <p class="source" data-source="search-console">Source: {GOOGLE_SOURCE}</p>
      </section>
    {:else if data && notes && chart && table}
      <div class="lines" data-testid="google-notes">
        {#if notes.range}<p data-testid="google-range">Days shown: {notes.range}. {notes.days}</p>{/if}
        <p>{notes.top}</p>
        <p>A click here is a click on a Google result. It is not a visit and is never added to the counter's views.</p>
        {#if notes.clamp}<p class="strong" data-testid="google-clamp">{notes.clamp}</p>{/if}
        {#if notes.gap}<p data-testid="google-gap">{notes.gap}</p>{/if}
      </div>

      <div class="cards" data-testid="google-cards">
        {#each cards as c (c.id)}
          <section class="card glass" aria-labelledby="g-{c.id}" data-testid="google-card-{c.id}">
            <h3 id="g-{c.id}">{c.label}</h3>
            <p class="value" class:none={c.value === NOT_COLLECTED}>{c.value}</p>
            {#if c.note}<p class="note">{c.note}</p>{/if}
            <p class="source" data-source="search-console">Source: {c.source}</p>
          </section>
        {/each}
      </div>

      <section class="card glass chart" data-testid="google-chart-clicks">
        <ChartFrame title="Clicks from Google per day" source={GOOGLE_SOURCE} footer={GOOGLE_DAYS_FOOTER} table={chart.clicks.table}>
          {#if hasDays}<LineChart series={chart.clicks.series} days={chart.days} integer />{:else}<p class="none">No data for this range.</p>{/if}
        </ChartFrame>
      </section>
      <section class="card glass chart" data-testid="google-chart-impressions">
        <ChartFrame title="Times shown in Google per day (impressions)" source={GOOGLE_SOURCE} footer={GOOGLE_DAYS_FOOTER} table={chart.impressions.table}>
          {#if hasDays}<LineChart series={chart.impressions.series} days={chart.days} integer />{:else}<p class="none">No data for this range.</p>{/if}
        </ChartFrame>
      </section>

      <section class="card glass" aria-labelledby="g-rewrite" data-testid="google-rewrite">
        <h3 id="g-rewrite">Good position, few clicks</h3>
        <p class="source" data-source="search-console">Source: {GOOGLE_SOURCE}</p>
        <p class="note">{REWRITE_RULE}</p>
        {#if picks.length}
          <ul class="picks">
            {#each picks as p (p.key)}
              <li data-testid="google-rewrite-row">
                <span class="key"><Trunc text={p.key} /></span>
                <span class="facts">position {formatNumber(p.position ?? 0)}, {formatNumber(p.impressions)} impressions, click rate {ctrText(p.ctr)}</span>
                <span class="hint">{REWRITE_HINT}</span>
              </li>
            {/each}
          </ul>
        {:else if unchecked === 0}
          <p class="none" data-testid="google-rewrite-none">No {what} in this range qualifies.</p>
        {/if}
        {#if unchecked > 0}
          <p class="note" data-testid="google-rewrite-unchecked">
            {unchecked === 1 ? `One ${what} ranks well and was shown often` : `${formatNumber(unchecked)} ${what}s rank well and were shown often`}, but there are fewer than 3 others near {unchecked === 1 ? 'its' : 'their'} position to compare with, so {unchecked === 1 ? 'it' : 'they'} could not be checked.
          </p>
        {/if}
        {#if notes.capped}<p class="note">Only the listed rows were checked. {notes.capped}</p>{/if}
      </section>

      <section class="card glass" aria-labelledby="g-table" data-testid="google-table">
        <h3 id="g-table">All {what}s</h3>
        <p class="source" data-source="search-console">Source: {GOOGLE_SOURCE}</p>
        {#if notes.capped}<p class="note">{notes.capped}</p>{/if}
        <DataTable columns={table.columns} rows={table.rows} caption="Google Search {what}s. Source: {GOOGLE_SOURCE}" />
        <p class="note">{GOOGLE_DAYS_FOOTER}</p>
      </section>
    {/if}
  </div>
</div>

<style>
  .gv { display: grid; gap: 0.9rem; min-width: 0; }
  .tabs { display: inline-flex; gap: 0.25rem; padding: 0.2rem; border: 1px solid var(--t-border); border-radius: 999px; width: fit-content; }
  .tabs:focus { outline: none; }
  [role='tab'] {
    min-height: 2.75rem; min-width: 2.75rem; padding: 0.3rem 1rem; font: inherit; font-size: 0.9375rem; font-weight: 600; color: var(--t-text-muted);
    background: none; border: 0; border-radius: 999px; cursor: pointer;
  }
  [role='tab'][aria-selected='true'] { color: var(--t-text); background: var(--t-surface-strong); }
  [role='tab']:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .panel { display: grid; gap: 1rem; min-width: 0; grid-template-columns: minmax(0, 1fr); }
  .lines { display: grid; gap: 0.15rem; }
  .lines p { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .lines .strong { font-weight: 600; color: var(--t-text); }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); gap: 1rem; }
  .card { padding: 1.1rem 1.15rem 1rem; border-radius: var(--radius); min-width: 0; display: grid; align-content: start; gap: 0.35rem; color: var(--t-text); }
  .card.chart { padding: 1.25rem; }
  .card h3 { margin: 0; font-size: 0.875rem; font-weight: 600; color: var(--t-text-muted); }
  .value { margin: 0; font-size: 1.75rem; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.15; }
  .value.none { font-size: 1rem; font-weight: 600; color: var(--t-text-muted); }
  .note, .source, .body { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .body { font-size: 0.9375rem; color: var(--t-text); line-height: 1.45; }
  .none { margin: 0; font-size: 0.9375rem; font-weight: 600; color: var(--t-text-muted); }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
  .picks { margin: 0; padding: 0; list-style: none; display: grid; gap: 0.6rem; }
  .picks li { display: grid; gap: 0.1rem; padding: 0.55rem 0; border-bottom: 1px solid var(--t-hairline); min-width: 0; }
  .picks li:last-child { border-bottom: 0; }
  .key { font-weight: 600; min-width: 0; }
  .facts { font-size: 0.8125rem; color: var(--t-text-muted); font-variant-numeric: tabular-nums; }
  .hint { font-size: 0.875rem; }
</style>
