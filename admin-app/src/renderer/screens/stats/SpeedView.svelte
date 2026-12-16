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
  import Info from './Info.svelte';
  import StatStrip from './StatStrip.svelte';
  import { LOAD_FAILED, STATS_REFUSED } from '../../lib/stats';
  import {
    speedState, speedNotes, speedFailure, vitalCards, vitalChart, visitsChart, cfVisits, speedTable,
    SPEED_SOURCE, SPEED_DAYS_FOOTER, SPEED_EMPTY, LATEST_DEFINITION, TYPICAL_DEFINITION, SPEED_NOT_CONNECTED, NO_DATA, type SpeedLoad,
  } from '../../lib/statsSpeed';
  import { formatNumber } from '../../lib/format';
  import type { StatsRange } from '../../lib/statsView';

  let { load, range, onretry }: { load: SpeedLoad; range: StatsRange; onretry: () => void } = $props();

  const st = $derived(speedState(load.speed));
  const data = $derived(load.speed?.state === 'ok' ? load.speed.data : null);
  const notes = $derived(data ? speedNotes(data, range) : null);
  const rangeLine = $derived(notes ? `${notes.rangeLabel}${notes.range ? `: ${notes.range}` : ''}` : '');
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
    <section class="note-card" aria-labelledby="sp-nc" data-testid="speed-not-connected">
      <h3 id="sp-nc">{SPEED_NOT_CONNECTED.title}<Info text={`Source: ${SPEED_SOURCE}`} label="Where this comes from" cls="source" /></h3>
      <p class="body">{SPEED_NOT_CONNECTED.body}</p>
    </section>
  {:else if st === 'empty'}
    <section class="note-card" aria-labelledby="sp-empty" data-testid="speed-empty">
      <h3 id="sp-empty">Page speed<Info text={`Source: ${SPEED_SOURCE}`} label="Where this comes from" cls="source" /></h3>
      <p class="body">{SPEED_EMPTY}</p>
    </section>
  {:else if data && notes}
    {#if failure}
      <section class="note-card failing" aria-labelledby="sp-failing" data-testid="speed-failing">
        <h3 id="sp-failing">The latest update from Cloudflare did not work.<Info text={`Source: ${SPEED_SOURCE}`} label="Where this comes from" cls="source" /></h3>
        <p class="body" data-testid="speed-failing-text">{failure}</p>
        {#if notes.lastSaved}
          <p class="body" data-testid="speed-last-saved">The figures below were saved up to {notes.lastSaved}. They are not the newest.</p>
        {:else}
          <p class="body">No day has been saved, so there are no figures to show.</p>
        {/if}
        <div><Button size="sm" icon="refresh-cw" onclick={onretry}>Retry</Button></div>
      </section>
    {/if}

    {#if showFigures && visits && table && vchart}
      <div class="lines" data-testid="speed-notes-lines">
        <p data-testid="speed-range-label">{rangeLine}</p>
        {#if notes.clamp}<p class="strong" data-testid="speed-clamp">{notes.clamp}</p>{/if}
        {#if notes.gap}<p data-testid="speed-gap">{notes.gap}</p>{/if}
      </div>

      <StatStrip cols={3} testid="speed-cards">
        {#each cards as c (c.id)}
          <section class="vital" aria-labelledby="sp-{c.id}" data-testid="speed-card-{c.id}">
            <h3 id="sp-{c.id}"><span>{c.full} ({c.label})</span><Info text={[`Source: ${SPEED_SOURCE}`, c.what, c.rule, LATEST_DEFINITION, TYPICAL_DEFINITION]} label="About {c.label}" cls="source" /></h3>
            <div class="read" data-testid="speed-{c.id}-latest">
              <p class="label">{c.latestLabel}{#if c.latest?.day}, {c.latest.day}{/if}</p>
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
          </section>
        {/each}
      </StatStrip>

      <section class="panel-box charts">
        {#each charts as c (c.id)}
          <div class="one" data-testid="speed-chart-{c.id}">
            <ChartFrame title={TITLES[c.id]} source={SPEED_SOURCE} footer={SPEED_DAYS_FOOTER} table={c.table}>
              {#if hasDays}<LineChart series={c.series} days={c.days} integer={c.id === 'inp'} height={180} />{:else}<p class="none">No data for this range.</p>{/if}
            </ChartFrame>
          </div>
        {/each}
      </section>

      <section class="panel-box" aria-labelledby="sp-visits" data-testid="speed-visits">
        <h3 id="sp-visits"><span>Visits seen by Cloudflare (sampled)</span><Info text={`Source: ${SPEED_SOURCE}. Days are UTC. This is Cloudflare's own count of page loads. It is separate from the counter and is never added to the counter's views.`} label="About Cloudflare's count" cls="source" tipTestid="speed-visits-intro" /></h3>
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
            {#if hasDays}<LineChart series={vchart.series} days={vchart.days} height={200} />{:else}<p class="none">No data for this range.</p>{/if}
          </ChartFrame>
        {/if}
      </section>

      <p class="about" data-testid="speed-about-row">
        <span>About these numbers</span>
        <Info align="start" label="About these numbers" cls="source" tipTestid="speed-about"
          text={notes.notes.map((n) => n.text)} ids={notes.notes.map((n) => `speed-note-${n.id}`)} />
      </p>

      <section class="panel-box" aria-labelledby="sp-table" data-testid="speed-table">
        <h3 id="sp-table"><span>Every day</span><Info text={[`Source: ${SPEED_SOURCE}`, SPEED_DAYS_FOOTER]} label="About this table" cls="source" /></h3>
        <DataTable columns={table.columns} rows={table.rows} caption="Page speed and visits per day. Source: {SPEED_SOURCE}. Visits and page views are sampled." />
      </section>
    {/if}
  {/if}
</div>

<style>
  .sv { display: grid; gap: 1rem; min-width: 0; grid-template-columns: minmax(0, 1fr); }
  .lines { display: grid; gap: 0.15rem; }
  .lines p { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .lines .strong { font-weight: 500; color: var(--t-text); }
  .vital { min-width: 0; padding: 1rem 1.1rem 1rem; display: grid; align-content: start; gap: 0.6rem; background: var(--t-surface); color: var(--t-text); }
  .vital h3, .panel-box h3, .note-card h3 { margin: 0; display: flex; align-items: center; gap: 0.4rem; font-size: 0.9375rem; font-weight: 500; color: var(--t-text); overflow-wrap: anywhere; }
  .vital h3 { font-size: 0.875rem; font-weight: 400; color: var(--t-text-muted); }
  .read { display: grid; gap: 0.15rem; }
  .read + .read { padding-top: 0.5rem; border-top: 1px solid var(--t-hairline); }
  .label { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .value { margin: 0; font-size: 1.75rem; font-weight: 500; font-variant-numeric: tabular-nums; line-height: 1.15; }
  .value.small { font-size: 1.25rem; }
  .value.none { font-size: 0.9375rem; font-weight: 400; color: var(--t-text-muted); }
  .status { margin: 0; display: inline-flex; align-items: center; gap: 0.35rem; font-size: 0.875rem; font-weight: 500; }
  .status[data-status='good'] { color: var(--t-ok); }
  .status[data-status='needs-work'] { color: var(--t-warn); }
  .status[data-status='poor'] { color: var(--t-danger); }
  .note { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .body { margin: 0; font-size: 0.9375rem; line-height: 1.45; color: var(--t-text); }
  .none { margin: 0; font-size: 0.9375rem; color: var(--t-text-muted); }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
  .panel-box, .note-card { padding: 1.1rem 1.25rem 1.25rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); background: var(--t-surface); min-width: 0; color: var(--t-text); display: grid; gap: 0.75rem; align-content: start; }
  .charts { gap: 0; }
  .one + .one { margin-top: 1rem; padding-top: 1rem; border-top: 1px solid var(--t-hairline); }
  .failing { border-left: 3px solid var(--t-warn); }
  .pair { display: flex; flex-wrap: wrap; gap: 0.5rem 2.5rem; }
  .about { margin: 0; display: flex; align-items: center; gap: 0.4rem; font-size: 0.8125rem; color: var(--t-text-muted); }
</style>
