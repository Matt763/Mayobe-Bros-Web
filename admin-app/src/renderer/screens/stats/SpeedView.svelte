<script lang="ts">
  // Stats > Page speed: how fast the pages load for readers, from Cloudflare Web Analytics (saved daily by the server).
  // Three vitals (LCP, INP, CLS), each with the newest day and the typical day (the median of the daily values: Cloudflare's
  // figure is the 75th percentile of ONE day, and a 75th percentile of several days cannot be worked out from those), a
  // status that is a word AND an icon (never colour alone), and a daily chart of its own. The visits and page views that
  // Cloudflare saw are a separate, labelled block: sampled, never added to the counter's. A day with no figures is a break
  // in the chart and "No data" in the table, never 0. Not connected, connected with nothing saved, and a failing sync each
  // have their own plain card; older figures after a failed sync are labelled with the last day saved. Every sentence the
  // server sends about these numbers is shown under "About these numbers".
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import LineChart from '../../charts/LineChart.svelte';
  import DataTable from '../../charts/DataTable.svelte';
  import Button from '../../ui/Button.svelte';
  import Icon from '../../ui/Icon.svelte';
  import { LOAD_FAILED, STATS_REFUSED } from '../../lib/stats';
  import {
    speedState, speedNotes, speedFailure, vitalCards, vitalChart, visitsChart, cfVisits, speedTable,
    SPEED_SOURCE, SPEED_DAYS_FOOTER, SPEED_EMPTY, SPEED_NOT_CONNECTED, NO_DATA, type SpeedLoad,
  } from '../../lib/statsSpeed';
  import { formatNumber } from '../../lib/format';
  import type { StatsRange } from '../../lib/statsView';

  let { load, range, onretry }: { load: SpeedLoad; range: StatsRange; onretry: () => void } = $props();

  const st = $derived(speedState(load.speed));
  const data = $derived(load.speed?.state === 'ok' ? load.speed.data : null);
  const notes = $derived(data ? speedNotes(data, range) : null);
  const rangeLine = $derived(notes ? `Showing: ${notes.rangeLabel}.${notes.range ? ` Days shown: ${notes.range}.` : ''} Days are UTC, as Cloudflare counts them.` : '');
  const failure = $derived(st === 'failing' && data ? speedFailure(data) : null);
  // figures are drawn when the sync is fine, and after a failed sync only if an older day has any
  const showFigures = $derived(!!data && (st === 'ok' || (st === 'failing' && !!notes?.lastSaved)));
  const cards = $derived(showFigures && data ? vitalCards(data) : []);
  const visits = $derived(showFigures && data ? cfVisits(data) : null);
  const vchart = $derived(showFigures && data ? visitsChart(data) : null);
  const table = $derived(showFigures && data ? speedTable(data) : null);
  const hasDays = $derived(!!table && table.rows.length > 0);
  const CHART_IDS = ['lcp', 'inp', 'cls'] as const;
  const charts = $derived(showFigures && data ? CHART_IDS.map((id) => ({ id, ...vitalChart(data, id) })) : []);
  const TITLES = { lcp: 'Largest Contentful Paint (LCP) per day, in seconds', inp: 'Interaction to Next Paint (INP) per day, in milliseconds', cls: 'Cumulative Layout Shift (CLS) per day' } as const;
</script>

<div class="sv" data-testid="speed-view">
  {#if st === 'failed' || st === 'refused'}
    <div class="fail" role={st === 'failed' ? 'alert' : 'status'} data-testid="speed-fail">
      <p class="none">{st === 'failed' ? LOAD_FAILED : STATS_REFUSED}</p>
      {#if st === 'failed'}<Button size="sm" icon="refresh-cw" onclick={onretry}>Retry</Button>{/if}
    </div>
  {:else if st === 'not-connected'}
    <section class="card glass" aria-labelledby="sp-nc" data-testid="speed-not-connected">
      <h3 id="sp-nc">{SPEED_NOT_CONNECTED.title}</h3>
      <p class="body">{SPEED_NOT_CONNECTED.body}</p>
      <p class="source" data-source="cloudflare">Source: {SPEED_SOURCE}</p>
    </section>
  {:else if st === 'empty'}
    <section class="card glass" aria-labelledby="sp-empty" data-testid="speed-empty">
      <h3 id="sp-empty">Page speed</h3>
      <p class="body">{SPEED_EMPTY}</p>
      <p class="source" data-source="cloudflare">Source: {SPEED_SOURCE}</p>
    </section>
  {:else if data && notes}
    {#if failure}
      <section class="card glass failing" aria-labelledby="sp-failing" data-testid="speed-failing">
        <h3 id="sp-failing">The latest update from Cloudflare did not work.</h3>
        <p class="body" data-testid="speed-failing-text">{failure}</p>
        {#if notes.lastSaved}
          <p class="body" data-testid="speed-last-saved">The figures below were saved up to {notes.lastSaved}. They are not the newest.</p>
        {:else}
          <p class="body">No day has been saved, so there are no figures to show.</p>
        {/if}
        <div><Button size="sm" icon="refresh-cw" onclick={onretry}>Retry</Button></div>
        <p class="source" data-source="cloudflare">Source: {SPEED_SOURCE}</p>
      </section>
    {/if}

    {#if showFigures && visits && table && vchart}
      <div class="lines" data-testid="speed-notes-lines">
        <p data-testid="speed-range-label">{rangeLine}</p>
        {#if notes.clamp}<p class="strong" data-testid="speed-clamp">{notes.clamp}</p>{/if}
        {#if notes.gap}<p data-testid="speed-gap">{notes.gap}</p>{/if}
      </div>

      <div class="cards" data-testid="speed-cards">
        {#each cards as c (c.id)}
          <section class="card glass" aria-labelledby="sp-{c.id}" data-testid="speed-card-{c.id}">
            <h3 id="sp-{c.id}">{c.full} ({c.label})</h3>
            <p class="note">{c.what}</p>
            <div class="read" data-testid="speed-{c.id}-latest">
              <p class="label">{c.latestLabel}{#if c.latest?.day}: {c.latest.day}{/if}</p>
              {#if c.latest}
                <p class="value">{c.latest.text}</p>
                <p class="status" data-status={c.latest.status} data-testid="speed-{c.id}-latest-status"><Icon name={c.latest.icon} size={16} /><span>{c.latest.word}</span></p>
              {:else}
                <p class="value none">{NO_DATA}</p>
              {/if}
            </div>
            <div class="read" data-testid="speed-{c.id}-median">
              <p class="label">{c.medianLabel}{#if c.median?.days}, {c.median.days} {c.median.days === 1 ? 'day' : 'days'}{/if}</p>
              {#if c.median}
                <p class="value small">{c.median.text}</p>
                <p class="status" data-status={c.median.status} data-testid="speed-{c.id}-median-status"><Icon name={c.median.icon} size={16} /><span>{c.median.word}</span></p>
              {:else}
                <p class="value small none">{NO_DATA}</p>
              {/if}
            </div>
            <p class="note">{c.rule}</p>
            <p class="source" data-source="cloudflare">Source: {SPEED_SOURCE}</p>
          </section>
        {/each}
      </div>

      {#each charts as c (c.id)}
        <section class="card glass chart" data-testid="speed-chart-{c.id}">
          <ChartFrame title={TITLES[c.id]} source={SPEED_SOURCE} footer={SPEED_DAYS_FOOTER} table={c.table}>
            {#if hasDays}<LineChart series={c.series} days={c.days} integer={c.id === 'inp'} />{:else}<p class="none">No data for this range.</p>{/if}
          </ChartFrame>
        </section>
      {/each}

      <section class="card glass visits" aria-labelledby="sp-visits" data-testid="speed-visits">
        <h3 id="sp-visits">Visits seen by Cloudflare (sampled)</h3>
        <p class="note" data-testid="speed-visits-intro">Source: {SPEED_SOURCE}. Days are UTC. This is Cloudflare's own count of page loads. It is separate from the counter and is never added to the counter's views.</p>
        {#if visits.visits === null}
          <p class="none" data-testid="speed-visits-none">No day in this range has visits to show.</p>
        {:else}
          <div class="pair">
            <div data-testid="speed-visits-visits">
              <p class="label">Visits</p>
              <p class="value">{formatNumber(visits.visits)}</p>
            </div>
            <div data-testid="speed-visits-pageviews">
              <p class="label">Page views</p>
              <p class="value">{visits.pageviews === null ? NO_DATA : formatNumber(visits.pageviews)}</p>
            </div>
          </div>
          <p class="note" data-testid="speed-visits-coverage">{notes.rangeLabel}: {visits.coverage}.</p>
          <ChartFrame title="Visits seen by Cloudflare per day (sampled)" source={SPEED_SOURCE} footer={SPEED_DAYS_FOOTER} table={vchart.table}>
            {#if hasDays}<LineChart series={vchart.series} days={vchart.days} />{:else}<p class="none">No data for this range.</p>{/if}
          </ChartFrame>
        {/if}
      </section>

      <section class="card glass" aria-labelledby="sp-about" data-testid="speed-about">
        <h3 id="sp-about">About these numbers</h3>
        <ul class="about">
          {#each notes.notes as n (n.id)}<li data-testid="speed-note-{n.id}">{n.text}</li>{/each}
        </ul>
      </section>

      <section class="card glass" aria-labelledby="sp-table" data-testid="speed-table">
        <h3 id="sp-table">Every day</h3>
        <p class="source" data-source="cloudflare">Source: {SPEED_SOURCE}</p>
        <DataTable columns={table.columns} rows={table.rows} caption="Page speed and visits per day. Source: {SPEED_SOURCE}. Visits and page views are sampled." />
        <p class="note">{SPEED_DAYS_FOOTER}</p>
      </section>
    {/if}
  {/if}
</div>

<style>
  .sv { display: grid; gap: 1rem; min-width: 0; grid-template-columns: minmax(0, 1fr); }
  .lines { display: grid; gap: 0.15rem; }
  .lines p { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .lines .strong { font-weight: 600; color: var(--t-text); }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); gap: 1rem; }
  .card { padding: 1.1rem 1.15rem 1rem; border-radius: var(--radius); min-width: 0; display: grid; align-content: start; gap: 0.5rem; color: var(--t-text); }
  .card.chart { padding: 1.25rem; }
  .card h3 { margin: 0; font-size: 0.9375rem; font-weight: 700; color: var(--t-text); overflow-wrap: anywhere; }
  .read { display: grid; gap: 0.15rem; padding-top: 0.4rem; border-top: 1px solid var(--t-hairline); }
  .label { margin: 0; font-size: 0.8125rem; font-weight: 600; color: var(--t-text-muted); }
  .value { margin: 0; font-size: 1.75rem; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.15; }
  .value.small { font-size: 1.25rem; }
  .value.none { font-size: 1rem; font-weight: 600; color: var(--t-text-muted); }
  .status { margin: 0; display: inline-flex; align-items: center; gap: 0.35rem; font-size: 0.875rem; font-weight: 700; }
  .status[data-status='good'] { color: var(--t-ok); }
  .status[data-status='needs-work'] { color: var(--t-warn); }
  .status[data-status='poor'] { color: var(--t-danger); }
  .note, .source { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .body { margin: 0; font-size: 0.9375rem; line-height: 1.45; color: var(--t-text); }
  .none { margin: 0; font-size: 0.9375rem; font-weight: 600; color: var(--t-text-muted); }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
  .failing { border-left: 3px solid var(--t-warn); }
  .pair { display: flex; flex-wrap: wrap; gap: 0.5rem 2.5rem; }
  .about { margin: 0; padding: 0 0 0 1.1rem; display: grid; gap: 0.4rem; font-size: 0.875rem; line-height: 1.45; }
</style>
