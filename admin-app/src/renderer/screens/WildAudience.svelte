<script lang="ts">
  // The Stats screen of a website that has no counter of its own (Wildlife Universe): its audience as Cloudflare Web
  // Analytics counts it, asked from the server when the screen opens or the range changes (the server keeps an answer for
  // 5 minutes; nothing on a timer). Owner and admin; the server refuses everyone else and the menu does not offer it.
  // Figures first, then one chart (visits and page views per day, today drawn dotted), then the lists as bars. Every number
  // names its source in the "i". Not connected: one sentence that says what is missing.
  // Under it, what readers left on the posts (comments and the four reactions, from the website's own comments server): asked
  // once. A website with no comments server shows no such card at all.
  // At the top, who is reading now and the real readers of each day, from the same server (lib/wildLive.ts). That card alone
  // asks again by itself: every 5 s with the focus, every 120 s without it, never while hidden or locked.
  import { onDestroy, onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { locked } from '../lib/stores';
  import { createPoller } from '../lib/realtimePoller';
  import type { CallResult } from '../../shared/ipc';
  import { asLive, liveOff, liveNoteText, liveOldText, readerDays, LIVE_TEXT as L, type Live } from '../lib/wildLive';
  import { peopleNowText } from '../lib/statsLive';
  import { eatDay } from '../lib/stats';
  import { lineTable } from '../charts/scale';
  import Info from './stats/Info.svelte';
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
  // who is reading now: 'off' = this website or server does not count yet (nothing is shown)
  let live = $state<Live | null>(null);
  let liveAt = $state(0); // when the figures on screen were counted
  let livePaused = $state(false);
  let liveState = $state<'loading' | 'ok' | 'off' | 'failed'>('loading');
  const poller = createPoller<CallResult>({
    take: () => liveState !== 'off',
    fetch: () => safe(() => cms.call('audience.live')),
    apply: (r) => {
      const next = r.ok ? asLive(r.data) : null;
      if (next) {
        live = next;
        liveAt = Date.now();
        liveState = 'ok';
      } else if (!r.ok && liveOff(r)) {
        liveState = 'off';
      } else {
        liveState = 'failed'; // figures already on screen stay
      }
    },
    visible: typeof document === 'undefined' || document.visibilityState === 'visible',
    focused: typeof document === 'undefined' || document.hasFocus(),
    locked: get(locked),
    intervalMs: 5_000,
    onStopped: (v) => (livePaused = v),
  });
  const onVisibility = () => poller.setVisible(document.visibilityState === 'visible');
  const onFocus = () => poller.setFocused(true);
  const onBlur = () => poller.setFocused(false);
  const onInput = () => poller.input();
  const INPUTS = ['pointerdown', 'keydown', 'wheel', 'pointermove'] as const;
  const offLocked = locked.subscribe((l) => poller.setLocked(l));

  onMount(() => {
    void load();
    void loadReactions();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    for (const e of INPUTS) window.addEventListener(e, onInput, { passive: true });
    void poller.start();
  });
  onDestroy(() => {
    poller.destroy();
    offLocked();
    if (typeof document === 'undefined') return;
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onBlur);
    for (const e of INPUTS) window.removeEventListener(e, onInput);
  });

  const readers = $derived.by(() => {
    const rows = live ? readerDays(live.days, eatDay(Date.now())) : [];
    if (!rows.length) return null;
    const days = rows.map((x) => x.day);
    const series = [{ name: 'Real readers', points: rows.map((x) => x.readers) }];
    return { days, series, table: lineTable(series, days) };
  });

  const viewed = $derived.by(() => {
    // the same filling of empty days as for the readers
    const rows = live?.views ? readerDays(live.views.days.map((d) => ({ day: d.day, readers: d.views })), eatDay(Date.now())) : [];
    if (!rows.length) return null;
    const days = rows.map((x) => x.day);
    const series = [{ name: 'Page views', points: rows.map((x) => x.readers) }];
    return { days, series, table: lineTable(series, days) };
  });

  const on = $derived(data?.connected ? data : null);
  const view = $derived(on ? audienceView(on, new Date().toISOString().slice(0, 10)) : null);
  const tip = [`Source: ${T.source}`, T.about];
</script>

<div class="aud" data-testid="wild-audience">
  <!-- with the live card on top, not every figure on the screen is Cloudflare's: each says its own source -->
  <PageHeader title={T.title} subtitle={live && liveState !== 'off' ? `Readers of ${site?.name ?? 'the website'}` : T.subtitle(site?.name ?? 'the website')}>
    {#snippet actions()}
      <div class="seg" role="group" aria-label="Range">
        {#each RANGES as r (r)}
          <button type="button" class="seg-btn" aria-pressed={range === r} data-range={r} onclick={() => pick(r)}>{T.ranges[r]}</button>
        {/each}
      </div>
    {/snippet}
  </PageHeader>

  {#if liveState === 'failed' && !live}
    <p class="quiet live-failed" role="status" data-testid="live-failed">{L.failed} <button type="button" class="link-btn" onclick={() => void poller.refresh()}>{L.retry}</button></p>
  {:else if live && liveState !== 'off'}
    <div class="live">
      <section class="panel" aria-labelledby="live-title" data-testid="live-now">
        <h2 id="live-title" class="ptitle"><span>{L.title}</span><Info text={[`Source: ${L.source}`, L.about]} /></h2>
        <div class="nowrow">
          <p class="big" data-testid="live-count">{formatNumber(live.now)}</p>
          <div class="nowwords">
            <p>{peopleNowText(live.now)}</p>
            <p class="note" data-testid="live-note">{liveNoteText(live)}</p>
            {#if liveState === 'failed' || livePaused}
              <p class="note" role="status" data-testid="live-old">{liveOldText(liveAt, livePaused)} <button type="button" class="link-btn" onclick={() => void poller.refresh()}>{L.refresh}</button></p>
            {/if}
          </div>
        </div>
        {#if live.pages.length}
          <h3 class="unit">{L.pages}</h3>
          <BarList rows={live.pages.map((p) => ({ key: p.path, label: p.title, value: p.readers, title: p.path }))} />
        {/if}
      </section>
      <section class="panel" data-testid="live-days">
        {#if readers}
          <ChartFrame title={L.chart} source={L.source} about={[L.about]} footer={L.chartAbout} table={readers.table}>
            <LineChart series={readers.series} days={readers.days} height={180} />
          </ChartFrame>
        {:else}
          <h2>{L.chart}</h2>
          <p class="quiet">{L.first}</p>
        {/if}
      </section>
      {#if live.views}
        <section class="panel" aria-labelledby="views-title" data-testid="views-today">
          <h2 id="views-title" class="ptitle"><span>{L.views}</span><Info text={[`Source: ${L.source}`, L.viewsAbout]} /></h2>
          <div class="nowrow"><p class="big">{formatNumber(live.views.today)}</p></div>
          {#if live.views.pages.length}
            <h3 class="unit">{L.viewPages}</h3>
            <BarList rows={live.views.pages.map((p) => ({ key: p.path, label: p.title, value: p.views, title: p.path }))} />
          {/if}
        </section>
        <section class="panel" data-testid="views-days">
          {#if viewed}
            <ChartFrame title={L.viewsChart} source={L.source} about={[L.viewsAbout]} footer={L.chartAbout} table={viewed.table}>
              <LineChart series={viewed.series} days={viewed.days} height={180} />
            </ChartFrame>
          {:else}
            <h2>{L.viewsChart}</h2>
            <p class="quiet">The first full day, 25 December 2026, appears here the day after.</p>
          {/if}
        </section>
      {/if}
    </div>
  {/if}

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
      {#if live && liveState !== 'off'}<h2 class="by" data-testid="audience-by">{T.byCloudflare}</h2>{/if}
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
  .live { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(min(100%, 24rem), 1fr)); align-items: start; margin-bottom: 1rem; min-width: 0; }
  .live-failed { margin-bottom: 1rem; }
  .ptitle { display: flex; align-items: center; gap: 0.4rem; }
  .nowrow { display: flex; align-items: center; gap: 1rem; margin: 0.5rem 0 0.75rem; }
  .big { margin: 0; font-size: 2.75rem; line-height: 1; font-weight: 600; font-variant-numeric: tabular-nums; }
  .nowwords p { margin: 0; font-size: 0.9375rem; }
  .nowwords .note { font-size: 0.8125rem; color: var(--t-text-muted); }
  h3.unit { font-weight: 500; }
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
  .by { margin-top: 0.5rem; }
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
