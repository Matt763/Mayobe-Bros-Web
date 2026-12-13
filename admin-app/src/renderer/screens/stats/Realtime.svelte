<script lang="ts">
  // Stats > Real time (owner and admin): the last 30 minutes from our counter. Views per minute (counted views as 30 columns
  // in time order, the current minute dotted, under the headline "Views in the last 30 minutes: N";
  // views estimated from sampled hours are said apart, never added), then the pages, channels and countries.
  // It asks again every 60 s ONLY while this page is visible AND the window has focus, and stops asking after 30
  // minutes without input (the Refresh button stays). At most 600 calls a day per person on this computer
  // (lib/stats.ts createCallBudget: memory plus the one localStorage key mb-admin-stats-calls). When the server says
  // real time is unavailable, the page says so instead of drawing zeros.
  import { onMount, onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import { me, locked } from '../../lib/stores';
  import { cms, safe } from '../../lib/cms';
  import type { CallResult } from '../../../shared/ipc';
  import { createAnswerGuard } from '../../lib/freshAnswer';
  import { createPoller } from '../../lib/realtimePoller';
  import { waitFlag } from '../../lib/loading';
  import { reveal } from '../../lib/reveal';
  import {
    isRealtimeUnavailable, minuteTable, listRows, minuteLabel, sourceLabel, createCallBudget, DAILY_CALLS,
  } from '../../lib/stats';
  import { minuteColumns, realtimeHeadline } from '../../lib/statsCompare';
  import { formatNumber } from '../../charts/scale';
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import BarList from '../../charts/BarList.svelte';
  import ColumnChart from '../../charts/ColumnChart.svelte';
  import Loader from '../../ui/Loader.svelte';
  import Button from '../../ui/Button.svelte';

  type Answer = Record<string, any>;
  let answer = $state<Answer | null>(null);
  let failed = $state(false);
  let loading = $state(false);
  let first = $state(true);
  let limited = $state(false);
  let stopped = $state(false);
  let updatedAt = $state<string | null>(null);
  const guard = createAnswerGuard(() => get(me)?.id);
  const budget = createCallBudget();

  // the timing lives in lib/realtimePoller.ts (tested with fake timers): visible + focused + unlocked, idle stop,
  // nothing after the panel closes, a blocked call never counted
  let fresh: () => boolean = () => false;
  const poller = createPoller<CallResult>({
    take: () => budget.take(get(me)?.id ?? null),
    fetch: () => {
      fresh = guard.begin();
      return safe(() => cms.call('stats.realtime', {}));
    },
    apply: (r) => {
      if (!fresh()) return;
      first = false;
      if (!r.ok) {
        failed = true; // with figures on screen they stay, marked with the time they are from
        return;
      }
      failed = false;
      answer = r.data as Answer;
      updatedAt = minuteLabel(new Date().toISOString());
    },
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
  const minuteData = $derived(minuteTable(answer?.minutes));
  const pages = $derived(listRows(answer?.pages, 'page'));
  const channels = $derived(listRows(answer?.channels, 'channel'));
  const countries = $derived(listRows(answer?.countries, 'country'));
  const minuteEst = $derived(minuteData.rows.reduce((s, r) => s + r.est, 0));
  const src = $derived(sourceLabel(typeof answer?.source === 'string' ? answer.source : 'counter'));
  const estNote = (n: number) => (n > 0 ? `Plus about ${formatNumber(n)} views estimated from sampled hours, not in the bars.` : undefined);
</script>

<div class="realtime" data-testid="stats-realtime">
  <div class="bar">
    <p class="line" data-testid="realtime-status">
      Last 30 minutes, Dar es Salaam time.
      {#if updatedAt && failed}<span class="stale" role="status" data-testid="realtime-stale">Could not refresh. Showing the figures from {updatedAt}.</span>{:else if updatedAt}Updated {updatedAt}.{/if}
      {#if limited}Real time has reached its limit of {DAILY_CALLS} updates for today.{:else if stopped}Updates paused after 30 minutes without use.{/if}
    </p>
    <Button size="sm" icon="refresh-cw" onclick={refresh} disabled={loading || limited} data-testid="realtime-refresh">Refresh</Button>
  </div>

  {#if first && (loading || $waitShown)}
    <Loader label="Loading real time" shown={$waitShown} size="lg" />
  {:else if failed && !answer}
    <p class="failed" role="alert">Real time could not be loaded.</p>
  {:else if !answer && limited}
    <p class="failed" role="status">Real time starts again tomorrow.</p>
  {:else if unavailable}
    <p class="failed" role="status" data-testid="realtime-unavailable">Real time is unavailable right now.</p>
  {:else}
    <div class="grid" use:reveal={{ off: !first && answer !== null }}>
      {#if answer?.partial}<p class="note wide">Some views in these minutes come from readers who accepted the cookie notice only.</p>{/if}
      {#if answer?.truncated}<p class="note wide">Only the top 200 of each list are shown.</p>{/if}
      <section class="card glass wide" data-testid="chart-minutes">
        <p class="headline" data-testid="realtime-headline">{headline}</p>
        <ChartFrame title="Views per minute" source={src} note={estNote(minuteEst)} footer="Times: Dar es Salaam time (UTC+3)" table={minuteData}>
          <ColumnChart rows={columns} />
        </ChartFrame>
      </section>
      <section class="card glass" data-testid="chart-pages">
        <ChartFrame title="Top pages" source={src} note={estNote(pages.estimated)} table={pages.table}>
          <BarList rows={pages.bars.slice(0, 10)} />
        </ChartFrame>
      </section>
      <section class="card glass" data-testid="chart-channels">
        <ChartFrame title="Channels" source={src} note={estNote(channels.estimated)} table={channels.table}>
          <BarList rows={channels.bars.slice(0, 10)} />
        </ChartFrame>
      </section>
      <section class="card glass" data-testid="chart-countries">
        <ChartFrame title="Countries" source={src} note={estNote(countries.estimated)} table={countries.table}>
          <BarList rows={countries.bars.slice(0, 10)} />
        </ChartFrame>
      </section>
    </div>
  {/if}
</div>

<style>
  .realtime { display: grid; gap: 1rem; min-width: 0; }
  .bar { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap; }
  .line { margin: 0; font-size: 0.875rem; color: var(--t-text-muted); }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr)); gap: 1rem; min-width: 0; }
  .wide { grid-column: 1 / -1; }
  .card { padding: 1.25rem; border-radius: var(--radius); min-width: 0; }
  .note { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .headline { margin: 0 0 0.6rem; font-size: 1.5rem; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--t-text); }
  .failed { margin: 0; }
  .stale { color: var(--t-text); font-weight: 600; }
</style>
