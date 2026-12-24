<script lang="ts">
  // Stats > Real time (owner and admin): the last 30 minutes from our counter, read straight from the live data. Three
  // figures (views in the last 30 minutes, the readers in them, today so far), views per minute (30 columns in time order,
  // the current minute dotted), then the pages, the latest views as they arrive, and the channels, countries, devices and
  // browsers. Views estimated from sampled hours are said apart, never added to a counted view.
  // It asks again every 5 s (every 15 s after FAST_CALLS asks in a day) while this page is visible and the window has focus, every 120 s while it is visible without
  // the focus, never while hidden or locked, and stops after 30 minutes without input (the Refresh button stays). At most
  // DAILY_CALLS calls a day per person on this computer (lib/stats.ts createCallBudget: memory plus the one localStorage key
  // mb-admin-stats-calls). A new view slides in at the top of the latest views, new rows fade in, everything else changes in
  // place (transform and opacity only, nothing under reduced motion). The dot is drawn live only while the updates really
  // run. When the server says real time is unavailable, the page says so instead of drawing zeros.
  import { onMount, onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import { flip } from 'svelte/animate';
  import { me, locked } from '../../lib/stores';
  import { siteCms, safe } from '../../lib/cms';
  import type { CallResult } from '../../../shared/ipc';
  import { createAnswerGuard } from '../../lib/freshAnswer';
  import { createPoller } from '../../lib/realtimePoller';
  import { waitFlag } from '../../lib/loading';
  import { reveal } from '../../lib/reveal';
  import {
    isRealtimeUnavailable, minuteTable, listRows, minuteLabel, sourceLabel, createCallBudget, liveEvery, DAILY_CALLS,
  } from '../../lib/stats';
  import { minuteColumns, realtimeHeadline } from '../../lib/statsCompare';
  import {
    liveFigures, livePeople, peopleNowText, countingText, readersText, arrivalRows, newKeys, channelRows, deviceRows, browserRows, unavailableSections, type Arrival,
  } from '../../lib/statsLive';
  import { formatNumber } from '../../lib/format';
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import BarList from '../../charts/BarList.svelte';
  import ColumnChart from '../../charts/ColumnChart.svelte';
  import Loader from '../../ui/Loader.svelte';
  import Button from '../../ui/Button.svelte';
  import Trunc from '../../ui/Trunc.svelte';
  import Figure from './Figure.svelte';
  import StatStrip from './StatStrip.svelte';
  import Info from './Info.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  type Answer = Record<string, any>;
  let answer = $state<Answer | null>(null);
  let failed = $state(false);
  let loading = $state(false);
  let first = $state(true);
  let limited = $state(false);
  let stopped = $state(false);
  let updatedAt = $state<string | null>(null);
  let arrivals = $state<Arrival[]>([]);
  let fresh = $state<Set<string>>(new Set());
  let known: Set<string> | null = null;
  const guard = createAnswerGuard(() => get(me)?.id);
  const budget = createCallBudget();
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // the timing lives in lib/realtimePoller.ts (tested with fake timers): visible, 5 s (later 15 s) with the focus and 120 s
  // without it, unlocked, idle stop, nothing after the panel closes, a blocked call never counted
  let current: () => boolean = () => false;
  const poller = createPoller<CallResult>({
    take: () => budget.take(get(me)?.id ?? null),
    fetch: () => {
      current = guard.begin();
      return safe(() => cms.call('stats.realtime', {}));
    },
    apply: (r) => {
      if (!current()) return;
      first = false;
      if (!r.ok) {
        failed = true; // with figures on screen they stay, marked with the time they are from
        return;
      }
      failed = false;
      const data = r.data as Answer;
      const next = arrivalRows(data?.arrivals);
      // a view that was not in the last answer slides in; the first answer shows everything at once
      fresh = newKeys(known, next);
      known = new Set(next.map((a) => a.key));
      arrivals = next;
      answer = data;
      updatedAt = minuteLabel(new Date().toISOString());
    },
    intervalMs: () => liveEvery(budget.used(get(me)?.id)),
    onLoading: (b) => (loading = b),
    onLimited: (b) => (limited = b),
    onStopped: (b) => (stopped = b),
    visible: typeof document === 'undefined' || document.visibilityState === 'visible',
    focused: typeof document === 'undefined' || document.hasFocus(),
    locked: get(locked),
  });
  const refresh = () => poller.refresh();

  const onVisibility = () => poller.setVisible(document.visibilityState === 'visible');
  const onFocus = () => poller.setFocused(true);
  const onBlur = () => poller.setFocused(false);
  const onInput = () => poller.input();
  const INPUTS = ['pointerdown', 'keydown', 'wheel', 'pointermove'] as const;
  // the lock covers this page without closing it: no request while locked, none counted
  const offLocked = locked.subscribe((l) => poller.setLocked(l));

  onMount(() => {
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

  const wait = waitFlag();
  const waitShown = wait.shown;
  $effect.pre(() => wait.set(loading && first));

  const unavailable = $derived(isRealtimeUnavailable(answer));
  const columns = $derived(minuteColumns(answer?.minutes));
  const headline = $derived(realtimeHeadline(answer?.minutes));
  const figures = $derived(liveFigures(answer));
  const people = $derived(livePeople(answer));
  const counting = $derived(countingText(answer));
  const down = $derived(unavailableSections(answer));
  const minuteData = $derived(minuteTable(answer?.minutes));
  const pages = $derived(listRows(answer?.pages, 'page'));
  const channels = $derived(channelRows(answer?.channels));
  const countries = $derived(listRows(answer?.countries, 'country'));
  const devices = $derived(deviceRows(answer?.devices));
  const browsers = $derived(browserRows(answer?.browsers));
  const minuteEst = $derived(minuteData.rows.reduce((s, r) => s + r.est, 0));
  const src = $derived(sourceLabel(typeof answer?.source === 'string' ? answer.source : 'counter'));
  const estNote = (n: number) => (n > 0 ? `Plus about ${formatNumber(n)} estimated views, not in the bars.` : undefined);
  // the lists say it in their "i" (the strip and the minute chart above say it in plain sight, once)
  const estAbout = (n: number) => (n > 0 ? [estNote(n) as string] : []);
  const minuteNote = $derived([estNote(minuteEst), answer?.partial ? 'Some views come from readers who accepted the cookie notice only.' : undefined].filter(Boolean).join(' ') || undefined);
  const sourceTip = $derived([`Source: ${src}`, 'The last 30 whole minutes, this one included.']);
  const NONE = 'No views in the last 30 minutes.';
</script>

<div class="realtime" data-testid="stats-realtime">
  <div class="bar">
    <p class="line" data-testid="realtime-status">
      {#if updatedAt && failed}
        <span class="dot off" aria-hidden="true"></span><span class="stale" role="status" data-testid="realtime-stale">Could not refresh. Showing the figures from {updatedAt}.</span>
      {:else if limited}
        <span class="dot off" aria-hidden="true"></span>Live updates reached today's limit of {formatNumber(DAILY_CALLS)}.
      {:else if stopped}
        <span class="dot off" aria-hidden="true"></span>Paused after 30 minutes without use.
      {:else if updatedAt}
        <span class="dot" aria-hidden="true"></span>Live, {updatedAt}
      {:else}
        Waiting for the first figures.
      {/if}
    </p>
    <Button size="sm" icon="refresh-cw" onclick={refresh} disabled={(loading && first) || limited} data-testid="realtime-refresh">Refresh</Button>
  </div>

  {#if counting}
    <p class="counting" role="status" data-testid="realtime-counting">{counting}</p>
  {/if}

  {#if first && (loading || $waitShown)}
    <Loader label="Loading real time" shown={$waitShown} size="lg" />
  {:else if failed && !answer}
    <p class="failed" role="alert">Real time could not be loaded.</p>
  {:else if !answer && limited}
    <p class="failed" role="status">Real time starts again tomorrow.</p>
  {:else if unavailable}
    <p class="failed" role="status" data-testid="realtime-unavailable">Real time is unavailable right now.</p>
  {:else}
    <div class="stack" use:reveal={{ off: !first && answer !== null }}>
      <p class="visually-hidden" data-testid="realtime-headline">{headline}</p>
      {#if people}
        <section class="panel now" aria-labelledby="rt-now-title" data-testid="rt-now">
          <h3 id="rt-now-title" class="ptitle"><span>On the site now</span><Info text={[`Source: ${src}`, 'Real readers: visitors who touched, clicked, typed or scrolled on a page. A program that only loads pages is not counted.']} cls="source" label="About On the site now" /></h3>
          <div class="nowrow">
            <p class="big" data-testid="rt-now-count">{people.now === null ? '–' : formatNumber(people.now)}</p>
            <div class="nowwords">
              <p data-testid="rt-now-text">{peopleNowText(people.now)}</p>
              {#if people.last30 !== null}<p class="note" data-testid="rt-people30">{formatNumber(people.last30)} in the last 30 minutes.</p>{/if}
              {#if people.automated}<p class="note" data-testid="rt-automated">About {formatNumber(people.automated)} robot requests were left out in the last 30 minutes.</p>{/if}
            </div>
          </div>
        </section>
      {/if}

      {#if figures}
        <StatStrip cols={figures.today ? 3 : 2} testid="realtime-figures">
          <Figure label="Views, last 30 minutes" value={figures.views30 === null ? 'Not available' : formatNumber(figures.views30)} none={figures.views30 === null} tip={sourceTip} testid="rt-views">
            {#if figures.est30 > 0}<p class="note">Plus about {formatNumber(figures.est30)} estimated</p>{/if}
          </Figure>
          <Figure label="All visitors, last 30 minutes" value={readersText(figures.readers30)} none={figures.readers30 === null} tip={[`Source: ${src}`, 'Different visitors with a counted page view in these 30 minutes, whether or not they touched the page. A lower figure: visitors who share a network and a browser count as one.']} testid="rt-readers" />
          {#if figures.today}
            <Figure label="Today so far" value={formatNumber(figures.today.views)} tip={[`Source: ${src}`, 'Since 00:00 Dar es Salaam time. Today is not finished and is not compared with a full day.']} testid="rt-today">
              <p class="note">Until {figures.today.until}{#if figures.today.est > 0}. Plus about {formatNumber(figures.today.est)} estimated{/if}</p>
            </Figure>
          {/if}
        </StatStrip>
      {/if}

      <div class="grid">
        <section class="panel wide" data-testid="chart-minutes">
          <ChartFrame title="Views per minute" source={src} footer="Times: Dar es Salaam time (UTC+3)" note={minuteNote} table={minuteData}>
            <ColumnChart rows={columns} height={200} />
          </ChartFrame>
        </section>

        <div class="col">
          <section class="panel" data-testid="chart-pages">
            <ChartFrame title="Top pages" source={src} about={[...estAbout(pages.estimated), ...(answer?.truncated ? ['Only the top 200 of each list are kept.'] : [])]} table={pages.table}>
              <BarList rows={pages.bars.slice(0, 10)} empty={NONE} />
            </ChartFrame>
          </section>
          <section class="panel" data-testid="chart-arrivals" aria-labelledby="rt-arrivals-title">
            <h3 id="rt-arrivals-title" class="ptitle"><span>Latest views</span><Info text={[`Source: ${src}`, 'The last 15 counted views, newest first. Only the time, page, country, channel and device are listed, nothing that tells readers apart. When the counter samples, only some views are listed.']} cls="source" label="About Latest views" /></h3>
            {#if down.has('arrivals')}
              <p class="none" role="status" data-testid="arrivals-unavailable">Could not load the latest views.</p>
            {:else if arrivals.length === 0}
              <p class="none" data-testid="arrivals-empty">{NONE}</p>
            {:else}
              <ol class="feed" data-testid="arrivals">
                {#each arrivals as a (a.key)}
                  <li class="arr" class:fresh={fresh.has(a.key)} animate:flip={{ duration: reduced ? 0 : 240 }} data-testid="arrival">
                    <span class="t">{a.time}</span>
                    <span class="what"><Trunc text={a.title} full={a.path} /></span>
                    <span class="meta">{a.country}, {a.channel}, {a.device}</span>
                  </li>
                {/each}
              </ol>
            {/if}
          </section>
        </div>

        <div class="col">
          <section class="panel" data-testid="chart-channels">
            <ChartFrame title="Channels" source={src} about={estAbout(channels.estimated)} table={channels.table}>
              <BarList rows={channels.bars.slice(0, 6)} empty={NONE} />
            </ChartFrame>
          </section>
          <section class="panel" data-testid="chart-countries">
            <ChartFrame title="Countries" source={src} about={estAbout(countries.estimated)} table={countries.table}>
              <BarList rows={countries.bars.slice(0, 6)} empty={NONE} />
            </ChartFrame>
          </section>
          <section class="panel" data-testid="chart-devices">
            {#if down.has('devices')}
              <h3 class="ptitle">Devices</h3>
              <p class="none" role="status">Could not load the devices.</p>
            {:else}
              <ChartFrame title="Devices" source={src} about={estAbout(devices.estimated)} table={devices.table}>
                <BarList rows={devices.bars.slice(0, 5)} empty={NONE} />
              </ChartFrame>
            {/if}
          </section>
          <section class="panel" data-testid="chart-browsers">
            {#if down.has('browsers')}
              <h3 class="ptitle">Browsers</h3>
              <p class="none" role="status">Could not load the browsers.</p>
            {:else}
              <ChartFrame title="Browsers" source={src} about={estAbout(browsers.estimated)} table={browsers.table}>
                <BarList rows={browsers.bars.slice(0, 5)} empty={NONE} />
              </ChartFrame>
            {/if}
          </section>
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .realtime { container-type: inline-size; display: grid; gap: 1rem; min-width: 0; }
  .bar { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap; }
  .line { margin: 0; display: flex; align-items: center; gap: 0.5rem; font-size: 0.875rem; color: var(--t-text); }
  .dot { position: relative; width: 0.5rem; height: 0.5rem; border-radius: 50%; background: var(--t-ok); flex: none; }
  .dot::after { content: ''; position: absolute; inset: 0; border-radius: 50%; background: var(--t-ok); animation: rt-live 2.4s var(--ease) infinite; }
  .dot.off { background: var(--t-text-muted); }
  .dot.off::after { display: none; }
  @keyframes rt-live { 0% { transform: scale(1); opacity: 0.5; } 70%, 100% { transform: scale(2.6); opacity: 0; } }
  .stack { display: grid; gap: 1rem; min-width: 0; }
  .grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; min-width: 0; align-items: start; }
  @container (min-width: 46rem) { .grid { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); } .wide { grid-column: 1 / -1; } }
  .col { display: grid; gap: 1rem; min-width: 0; align-content: start; }
  .panel { padding: 1.1rem 1.25rem 1.25rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); background: var(--t-surface); min-width: 0; }
  .ptitle { margin: 0 0 0.75rem; display: flex; align-items: center; gap: 0.4rem; font-size: 0.9375rem; font-weight: 500; color: var(--t-text); }
  .none { margin: 0; font-size: 0.875rem; color: var(--t-text-muted); }
  .failed { margin: 0; }
  .counting { margin: 0; padding: 0.7rem 1rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); background: var(--t-surface); font-size: 0.875rem; font-weight: 500; color: var(--t-text); }
  .nowrow { display: flex; align-items: center; gap: 1.25rem; flex-wrap: wrap; }
  .big { margin: 0; font-size: 3rem; line-height: 1; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--t-text); }
  .nowwords { min-width: 0; display: grid; gap: 0.2rem; font-size: 0.9375rem; color: var(--t-text); }
  .nowwords p { margin: 0; }
  .nowwords .note { font-size: 0.8125rem; color: var(--t-text-muted); }
  .stale { color: var(--t-text); font-weight: 500; }
  .feed { margin: 0; padding: 0; list-style: none; display: grid; }
  .arr {
    display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: baseline; gap: 0 0.75rem; padding: 0.4rem 0; min-width: 0;
    font-size: 0.875rem; color: var(--t-text); border-top: 1px solid var(--t-grid);
  }
  .arr:first-child { border-top: 0; }
  .t { font-variant-numeric: tabular-nums; color: var(--t-text-muted); }
  .what { min-width: 0; }
  .meta { grid-column: 2; font-size: 0.8125rem; color: var(--t-text-muted); }
  @container (min-width: 60rem) {
    .arr { grid-template-columns: auto minmax(0, 1fr) auto; }
    .meta { grid-column: 3; }
  }
  .arr.fresh { animation: rt-arrive 420ms var(--ease) both; }
  @keyframes rt-arrive { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) { .dot::after { animation: none; display: none; } .arr.fresh { animation: none; } }
</style>
