<script lang="ts">
  // Stats > Real time (owner and admin): the last 30 minutes from our counter. Views per minute (counted views as bars;
  // views estimated from sampled hours are said apart, never added), then the pages, channels and countries.
  // It asks again every 60 s ONLY while this page is visible AND the window has focus, and stops asking after 30
  // minutes without input (the Refresh button stays). At most 600 calls a day per person on this computer
  // (lib/stats.ts createCallBudget: memory plus the one localStorage key mb-admin-stats-calls). When the server says
  // real time is unavailable, the page says so instead of drawing zeros.
  import { onMount, onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import { me } from '../../lib/stores';
  import { cms, safe } from '../../lib/cms';
  import { createAnswerGuard } from '../../lib/freshAnswer';
  import { waitFlag } from '../../lib/loading';
  import { reveal } from '../../lib/reveal';
  import {
    isRealtimeUnavailable, minuteRows, minuteTable, listRows, minuteLabel, sourceLabel, createCallBudget, mayAutoRefresh,
    REFRESH_MS, DAILY_CALLS,
  } from '../../lib/stats';
  import { formatNumber } from '../../charts/scale';
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import BarList from '../../charts/BarList.svelte';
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

  let visible = typeof document === 'undefined' || document.visibilityState === 'visible';
  let focused = typeof document === 'undefined' || document.hasFocus();
  let lastInput = Date.now();
  let lastCall = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function load() {
    if (!budget.take(get(me)?.id ?? null)) {
      limited = true;
      return;
    }
    limited = false;
    const fresh = guard.begin();
    lastCall = Date.now();
    loading = true;
    const r = await safe(() => cms.call('stats.realtime', {}));
    if (!fresh()) return;
    loading = false;
    first = false;
    if (!r.ok) {
      failed = true;
      return;
    }
    failed = false;
    answer = r.data as Answer;
    updatedAt = minuteLabel(new Date().toISOString());
  }

  /** The next look: in REFRESH_MS from the last call; it asks only when it may (visible, focused, someone active). */
  // a load still on its way when the panel closes must not start a timer that nobody can stop
  let destroyed = false;
  function schedule() {
    if (timer) clearTimeout(timer);
    timer = null;
    if (destroyed) return;
    timer = setTimeout(tick, Math.max(1000, lastCall + REFRESH_MS - Date.now()));
  }
  async function tick() {
    timer = null;
    if (destroyed) return;
    const now = Date.now();
    if (!visible || !focused) return; // asked again when the page shows or the window gets focus back
    if (!mayAutoRefresh({ visible, focused, lastInput, now })) {
      stopped = true;
      return;
    }
    await load();
    if (!limited) schedule();
  }
  function resume() {
    if (stopped || limited || !visible || !focused) return;
    if (Date.now() - lastCall >= REFRESH_MS) void tick();
    else schedule();
  }
  async function refresh() {
    lastInput = Date.now();
    stopped = false;
    await load();
    if (!limited) schedule();
  }

  const onVisibility = () => {
    visible = document.visibilityState === 'visible';
    if (visible) resume();
    else if (timer) (clearTimeout(timer), (timer = null));
  };
  const onFocus = () => {
    focused = true;
    resume();
  };
  const onBlur = () => {
    focused = false;
    if (timer) (clearTimeout(timer), (timer = null));
  };
  const onInput = () => {
    lastInput = Date.now();
  };
  const INPUTS = ['pointerdown', 'keydown', 'wheel', 'pointermove'] as const;

  onMount(() => {
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    for (const e of INPUTS) window.addEventListener(e, onInput, { passive: true });
    void load().then(() => {
      if (!limited) schedule();
    });
  });
  onDestroy(() => {
    destroyed = true;
    if (timer) clearTimeout(timer);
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
  const minutes = $derived(minuteRows(answer?.minutes));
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
      {#if updatedAt}Updated {updatedAt}.{/if}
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
        <ChartFrame title="Views per minute" source={src} note={estNote(minuteEst)} table={minuteData}>
          <BarList rows={minutes} />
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
  .failed { margin: 0; }
</style>
