<script lang="ts">
  // The Stats screen of a website that has no counter of its own (Wildlife Universe): its audience as Cloudflare Web
  // Analytics counts it, asked from the server when the screen opens or the range changes (the server keeps an answer for
  // 5 minutes; nothing on a timer). Owner and admin; the server refuses everyone else and the menu does not offer it.
  // Figures first, then one chart (visits and page views per day, today drawn dotted), then the lists as bars. Every number
  // names its source in the "i". Not connected: one sentence that says what is missing.
  // Under it, what readers left on the posts (comments and the four reactions, from the website's own comments server): asked
  // once. A website with no comments server shows no such card at all.
  import { onMount } from 'svelte';
  import { siteCms, safe } from '../lib/cms';
  import { siteNow } from '../lib/sites';
  import { asAudience, audienceView, barsOf, whyText, canRetry, AUDIENCE_TEXT as T, type Audience, type AudienceRange, type AudienceList } from '../lib/audience';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Loader from '../ui/Loader.svelte';
  import ChartFrame from '../charts/ChartFrame.svelte';
  import LineChart from '../charts/LineChart.svelte';
  import BarList from '../charts/BarList.svelte';
  import StatStrip from './stats/StatStrip.svelte';
  import Figure from './stats/Figure.svelte';
  import StatCard from '../ui/StatCard.svelte';
  import { asReactions, reactionsOff, REACTION_KINDS, REACTION_TEXT as R, type Reactions } from '../lib/wildReactions';
  import { formatNumber } from '../lib/format';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  const site = siteNow();
  const RANGES: AudienceRange[] = ['week', 'month'];
  const LISTS: AudienceList[] = ['pages', 'referrers', 'countries', 'devices', 'browsers'];
  let range = $state<AudienceRange>('week');
  let loading = $state(true);
  let failed = $state(false);
  let data = $state<Audience | null>(null);
  let turn = 0;

  async function load() {
    const mine = ++turn;
    loading = true;
    failed = false;
    const r = await safe(() => cms.call('audience', { range }));
    if (mine !== turn) return; // a newer range was asked meanwhile
    loading = false;
    data = r.ok ? asAudience(r.data) : null;
    failed = !data;
  }
  function pick(next: AudienceRange) {
    if (next === range) return;
    range = next;
    void load();
  }
  // readers' reactions: 'off' = no comments server for this website (nothing is shown)
  let reactions = $state<Reactions | null>(null);
  let reactionsState = $state<'loading' | 'ok' | 'off' | 'failed'>('loading');
  async function loadReactions() {
    reactionsState = 'loading';
    const r = await safe(() => cms.call('audience.reactions'));
    reactions = r.ok ? asReactions(r.data) : null;
    reactionsState = reactions ? 'ok' : !r.ok && reactionsOff(r) ? 'off' : 'failed';
  }
  onMount(() => {
    void load();
    void loadReactions();
  });

  const on = $derived(data?.connected ? data : null);
  const view = $derived(on ? audienceView(on, new Date().toISOString().slice(0, 10)) : null);
  const tip = [`Source: ${T.source}`, T.about];
</script>

<div class="aud" data-testid="wild-audience">
  <PageHeader title={T.title} subtitle={T.subtitle(site?.name ?? 'the website')}>
    {#snippet actions()}
      <div class="seg" role="group" aria-label="Range">
        {#each RANGES as r (r)}
          <button type="button" class="seg-btn" aria-pressed={range === r} data-range={r} onclick={() => pick(r)}>{T.ranges[r]}</button>
        {/each}
      </div>
    {/snippet}
  </PageHeader>

  {#if loading && !data}
    <Loader label="Loading the audience figures" />
  {:else if failed}
    <div class="say" role="alert" data-testid="audience-failed">
      <p>{T.failed}</p>
      <Button size="sm" icon="refresh-cw" onclick={() => void load()}>Retry</Button>
    </div>
  {:else if data && !data.connected}
    <div class="say" role="status" data-testid="audience-off">
      <p>{whyText(data.why)}</p>
      {#if canRetry(data.why)}<Button size="sm" icon="refresh-cw" onclick={() => void load()}>Retry</Button>{/if}
    </div>
  {:else if on && view}
    <div class="body" aria-busy={loading ? 'true' : undefined}>
      <StatStrip cols={3} testid="audience-figures">
        <Figure label={T.visits} value={view.figures.visits} {tip} testid="aud-visits"><p class="note">{T.ranges[on.range]}</p></Figure>
        <Figure label={T.views} value={view.figures.views} {tip} testid="aud-views"><p class="note">{T.ranges[on.range]}</p></Figure>
        <Figure label={T.perVisit} value={view.figures.perVisit} none={view.figures.perVisit === 'No data'} tip={[`Source: ${T.source}`]} testid="aud-per-visit" />
      </StatStrip>

      {#if view.empty}
        <p class="quiet" data-testid="audience-empty">{T.none}</p>
      {:else}
        <section class="panel" data-testid="audience-chart">
          <ChartFrame title={T.chart} source={T.source} footer="Days are UTC." about={[T.about]} table={view.chart.table}>
            <LineChart series={view.chart.series} days={view.chart.days} partialDays={view.chart.partialDays} partialNote={T.todayNote} height={220} />
          </ChartFrame>
        </section>

        <div class="lists">
          {#each LISTS as l (l)}
            {@const rows = barsOf(on, l)}
            {#if rows.length}
              <section class="panel" aria-labelledby="aud-{l}" data-testid="audience-{l}">
                <h2 id="aud-{l}">{T.lists[l]}</h2>
                <p class="unit">Page views</p>
                <BarList {rows} />
              </section>
            {/if}
          {/each}
        </div>
      {/if}
    </div>
  {/if}

  {#if reactionsState === 'failed'}
    <p class="quiet rx-failed" role="status" data-testid="reactions-failed">{R.failed} <button type="button" class="link-btn" onclick={() => void loadReactions()}>{R.retry}</button></p>
  {:else if reactionsState === 'ok' && reactions}
    <section class="panel rx" aria-labelledby="rx-title" data-testid="reactions">
      <h2 id="rx-title">{R.title}</h2>
      <p class="unit">{R.source}</p>
      <div class="rx-cards" data-testid="reactions-totals">
        {#each REACTION_KINDS as k (k)}
          <StatCard label={R.names[k]} value={formatNumber(reactions.totals[k])} source={R.source} />
        {/each}
        <StatCard label={R.names.comments} value={formatNumber(reactions.totals.comments)} source={R.source} />
      </div>
      {#if reactions.posts.length}
        <div class="rx-scroll">
          <table class="table rx-table" aria-label="{R.title} by post">
            <thead>
              <tr>
                <th scope="col">{R.post}</th>
                {#each REACTION_KINDS as k (k)}<th scope="col" class="num">{R.names[k]}</th>{/each}
                <th scope="col" class="num">{R.names.comments}</th>
              </tr>
            </thead>
            <tbody>
              {#each reactions.posts as p (p.slug)}
                <tr>
                  <th scope="row" class="rx-post">{#if p.url}<a href={p.url} target="_blank" rel="noopener noreferrer">{p.title}</a>{:else}{p.title}{/if}</th>
                  {#each REACTION_KINDS as k (k)}<td class="num">{formatNumber(p[k])}</td>{/each}
                  <td class="num">{formatNumber(p.comments)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else}
        <p class="quiet">{R.none}</p>
      {/if}
    </section>
  {/if}
</div>

<style>
  .aud { min-width: 0; }
  .rx { margin-top: 1rem; }
  .rx-failed { margin-top: 1rem; }
  .rx-cards { display: grid; gap: 0.75rem; grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr)); margin-bottom: 1rem; }
  .rx-scroll { overflow-x: auto; }
  .rx-table thead th.num, .rx-table tbody td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .rx-table th[scope='row'] { text-align: left; font-weight: 500; padding: 0.75rem; border-bottom: 1px solid var(--t-hairline); overflow-wrap: anywhere; color: var(--t-text); font-size: inherit; }
  .rx-table tbody tr:last-child th { border-bottom: 0; }
  .rx-post a { display: inline-flex; align-items: center; min-height: 1.5rem; color: var(--link); text-decoration: none; }
  .rx-post a:hover { text-decoration: underline; }
  .body { display: grid; gap: 1rem; min-width: 0; transition: opacity var(--dur-fast) var(--ease); }
  .body[aria-busy='true'] { opacity: 0.6; }
  .panel { padding: 1.1rem 1.25rem 1.25rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); background: var(--t-surface); min-width: 0; color: var(--t-text); }
  .lists { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr)); align-items: start; min-width: 0; }
  h2 { margin: 0; font-size: 0.9375rem; font-weight: 500; }
  .unit { margin: 0.15rem 0 0.75rem; font-size: 0.8125rem; color: var(--t-text-muted); }
  .quiet { margin: 0; font-size: 0.9375rem; color: var(--t-text-muted); }
  .say { display: flex; align-items: center; gap: 0.75rem; flex-wrap: wrap; padding: 1rem 1.25rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); background: var(--t-surface); }
  .say p { margin: 0; font-size: 0.9375rem; color: var(--t-text); }
  .seg { display: inline-flex; gap: 2px; padding: 2px; border-radius: 10px; border: 1px solid var(--t-hairline); }
  .seg-btn {
    min-height: 2rem; padding: 0.2rem 0.8rem; font: inherit; font-size: 0.875rem; font-weight: 400; white-space: nowrap;
    color: var(--t-text-muted); background: transparent; border: 0; border-radius: var(--radius-sm); cursor: pointer;
    transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
  }
  .seg-btn:hover { color: var(--t-text); background: var(--t-hover); }
  .seg-btn[aria-pressed='true'] { color: var(--t-text); background: var(--t-selected); }
  .seg-btn:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { .seg-btn, .body { transition: none; } }
</style>
