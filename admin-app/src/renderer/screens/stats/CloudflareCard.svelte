<script lang="ts">
  // The Overview's "Earlier visits (Cloudflare, sampled)" group (Task C3). It is its own group under the counter's figures and
  // the Google group on purpose: Cloudflare Web Analytics is a second, sampled count made by Cloudflare's own beacon, so its
  // visits and page views never sit in a counter figure, are never added to the counter's, and never feed the counter's
  // chart. It is the history from before the site's own counter: the server copies Cloudflare's days into its own database
  // (Cloudflare keeps only about a month), and this group draws them as a chart of their own, "Visits per day, counted by
  // Cloudflare", with a table one press away. A day with no figure is a break in the line, never 0. The figures are summed
  // only within this source and only over the days that have them; how many days are covered is said in words under each
  // figure. The source, "sampled" and "never added to the counter's" live in the "i" next to the group title (text kept in
  // the page). Not connected, connected with nothing saved, or no day with visits: one quiet line, no figure. A failing sync
  // says so plainly and labels older figures with the last day saved. While the counter has no day with views in the range,
  // one quiet sentence above the group says the counter is new (`counterEmpty`, from the Overview). One request per range,
  // none on a timer (Cloudflare's days are saved once a day).
  import { get } from 'svelte/store';
  import { me } from '../../lib/stores';
  import { siteCms, safe } from '../../lib/cms';
  import { createSpeedController, cloudflareCard, SPEED_SOURCE, CF_GROUP_TITLE, CF_COUNTER_NEW, CF_PROGRAMS, type SpeedLoad } from '../../lib/statsSpeed';
  import type { StatsRange } from '../../lib/statsView';
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import LineChart from '../../charts/LineChart.svelte';
  import Button from '../../ui/Button.svelte';
  import Loader from '../../ui/Loader.svelte';
  import Figure from './Figure.svelte';
  import StatStrip from './StatStrip.svelte';
  import Info from './Info.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let { range, counterEmpty = false }: { range: StatsRange; /** The site's own counter has no day with views in this range yet. */ counterEmpty?: boolean } = $props();

  let sp = $state<SpeedLoad>({ loading: true, speed: null });
  const ctl = createSpeedController({ call: (route, args) => safe(() => cms.call(route, args)) as never, user: () => get(me)?.id });
  function load() {
    return ctl.load(range, (s) => (sp = s));
  }
  $effect(() => {
    void range;
    void load();
  });

  const card = $derived(cloudflareCard(sp.speed, range));
  // what the "i" next to the title holds: the source, that it is Cloudflare's own count, and the server's notes as they came
  const tip = $derived.by(() => {
    if (card.kind !== 'figures') return { lines: [`Source: ${SPEED_SOURCE}`], ids: [] as (string | undefined)[] };
    const lines = [`Source: ${card.source}. Days are UTC. This is Cloudflare's own count, separate from the counter's views above, and it is never added to them.`];
    const ids: (string | undefined)[] = ['cloudflare-intro', 'cloudflare-programs'];
    lines.push(CF_PROGRAMS);
    for (const n of card.notes) {
      lines.push(n.text);
      ids.push(`cloudflare-note-${n.id}`);
    }
    return { lines, ids };
  });
</script>

<div class="wrap">
{#if counterEmpty && card.kind === 'figures'}
  <p class="quiet" data-testid="cloudflare-counter-new">{CF_COUNTER_NEW}</p>
{/if}
<section class="group" aria-labelledby="cf-title" data-testid="cloudflare-visits">
  <h3 id="cf-title"><span>{CF_GROUP_TITLE}</span><Info text={tip.lines} ids={tip.ids} cls="source" label="About Cloudflare's count" /></h3>
  {#if card.kind === 'loading'}
    <Loader label="Loading Cloudflare visits" inline size="sm" />
  {:else if card.kind === 'fail'}
    <div class="fail" role={card.retry ? 'alert' : 'status'} data-testid="cloudflare-fail">
      <p class="none">{card.value}</p>
      {#if card.retry}<Button size="sm" icon="refresh-cw" onclick={() => void load()}>Retry</Button>{/if}
    </div>
  {:else if card.kind === 'quiet'}
    <p class="quiet" data-testid="cloudflare-quiet">{card.text}</p>
  {:else}
    {#if card.failure}
      <p class="quiet strong" role="status" data-testid="cloudflare-failure">{card.failure}. The figures below were saved up to {card.lastSaved}.</p>
    {/if}
    {#if card.clamp}<p class="quiet strong" data-testid="cloudflare-clamp">{card.clamp}</p>{/if}
    <StatStrip cols={card.phones ? 3 : 2} testid="cloudflare-figures">
      <Figure label="Visits (sampled)" value={card.visits} tip={[`Source: ${card.source}`]} testid="cf-visits">
        <p class="note">{card.rangeLabel}: {card.coverage}.</p>
      </Figure>
      <Figure label="Page views (sampled)" value={card.pageviews} tip={[`Source: ${card.source}`]} testid="cf-pageviews">
        <p class="note">{card.rangeLabel}: {card.coverage}.</p>
      </Figure>
      {#if card.phones}
        <Figure label="From phones and tablets" value={card.phones.value} tip={[`Source: ${card.source}`, CF_PROGRAMS]} testid="cf-phones">
          <p class="note">Page views, {card.phones.coverage}.</p>
        </Figure>
      {/if}
    </StatStrip>
    {#if card.chart}
      <section class="panel" data-testid="cloudflare-chart">
        <ChartFrame title={card.chart.title} source={card.chart.source} note={card.chart.note ?? undefined} footer={card.chart.footer} table={card.chart.table}>
          <LineChart series={card.chart.series} days={card.chart.days} height={200} />
        </ChartFrame>
      </section>
    {/if}
  {/if}
</section>
</div>

<style>
  .wrap { display: grid; gap: 0.75rem; min-width: 0; }
  .group { display: grid; gap: 0.75rem; min-width: 0; }
  h3 { margin: 0; display: flex; align-items: center; gap: 0.4rem; font-size: 0.9375rem; font-weight: 500; color: var(--t-text); }
  .quiet { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .quiet.strong { font-weight: 500; color: var(--t-text); }
  .panel { padding: 1.1rem 1.25rem 1.25rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); background: var(--t-surface); min-width: 0; color: var(--t-text); }
  .none { margin: 0; font-size: 0.9375rem; color: var(--t-text-muted); }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
  .note { margin: 0; }
</style>
