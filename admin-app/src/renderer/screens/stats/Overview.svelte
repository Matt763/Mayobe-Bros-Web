<script module lang="ts">
  // The last answer of each person's range ON EACH WEBSITE, kept for this run of the app: opening the Overview again shows
  // these figures at once (marked with the time they are from) while the fresh ones are fetched. Memory only; nothing is
  // stored. The website is part of the key, so one website's figures are never the first thing shown on another.
  type Cached = { data: Record<string, any>; at: string };
  const LAST = new Map<string, Cached>();
</script>

<script lang="ts">
  // Stats > Overview (owner and admin; the server refuses a publisher). One flat strip of figures (Views, Average daily
  // visitors, Engaged reads, the newest post's views), then the line chart of the range with gap days drawn as gaps and
  // sampled days dashed and named, then the Search Console and Cloudflare groups. The source of every number is in the
  // "i" next to it (kept in the page text), never printed under it. A figure the server has not collected says "Not
  // collected yet." (never 0 or a dash). A request that FAILED says "Could not load this." with Retry on its own
  // figure (the others keep what they loaded); the server's refusal (403) says so without Retry.
  // Live: while the page is visible the overview is asked again every 30 s with the focus (120 s without it, never
  // hidden or locked; the same daily budget as Real time) and swapped in place, so a new visit shows up in "Today so
  // far" and in the figures without a loader or a flash. A failed update keeps the figures and says so.
  // B4b: a comparison chip on Views, Average daily visitors and Engaged reads (complete days against the days before,
  // only when it is honest: lib/statsCompare.ts comparisonChip says why not otherwise), "Today so far" apart from the
  // numbers (it is already inside Views), a Day / Week switch on Month, Year and All time (Monday weeks), the previous
  // period as a faint dotted line, publishing and outage ticks on the time axis, and "Last 7 complete days" on Week.
  import { onMount, onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import { me, locked } from '../../lib/stores';
  import { siteCms, safe } from '../../lib/cms';
  import { siteNow } from '../../lib/sites';
  import type { CallResult } from '../../../shared/ipc';
  import { posts, postRows } from '../../lib/postsStore';
  import { createAnswerGuard } from '../../lib/freshAnswer';
  import { createPoller } from '../../lib/realtimePoller';
  import { waitFlag } from '../../lib/loading';
  import { reveal } from '../../lib/reveal';
  import {
    cardText, estimatedNote, effectiveRangeLabel, clampedNote, sourceLabel, overviewChart, newestPublished, eatDay, loadedOf, failedCard,
    readsCard, gapNote, createDayClock, counterHasViews, createCallBudget, minuteLabel, LOWER_ESTIMATE, NOT_COLLECTED, OVERVIEW_REFRESH_MS, type Estimated, type Loaded,
  } from '../../lib/stats';
  import type { StatsRange } from '../../lib/statsView';
  import { examMarkers } from '../../charts/markers';
  import { longDay, lineTable } from '../../charts/scale';
  import { formatNumber } from '../../lib/format';
  import Trunc from '../../ui/Trunc.svelte';
  import { chipFor, canGroupByWeek, weekGapNote, groupWeeks, tickMarks, overviewSentence, weeklySummary, weekLabel } from '../../lib/statsCompare';
  import ComparisonChip from './ComparisonChip.svelte';
  import GranSwitch from './GranSwitch.svelte';
  import GoogleCards from './GoogleCards.svelte';
  import CloudflareCard from './CloudflareCard.svelte';
  import Figure from './Figure.svelte';
  import StatStrip from './StatStrip.svelte';
  import Info from './Info.svelte';
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import LineChart from '../../charts/LineChart.svelte';
  import Loader from '../../ui/Loader.svelte';
  import Button from '../../ui/Button.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let { range, onsince }: { range: StatsRange; onsince?: (since: string | null) => void } = $props();

  let ov = $state<Loaded | null>(null);
  let ev = $state<Loaded | null>(null);
  let loading = $state(false);
  let today = $state(eatDay(Date.now()));
  /** The time (HH:MM) the figures on screen are from; `fresh` is false while they are the last saved ones. */
  let at = $state<string | null>(null);
  let fresh = $state(false);
  let liveFailed = $state(false);
  const ovGuard = createAnswerGuard(() => get(me)?.id);
  const evGuard = createAnswerGuard(() => get(me)?.id);
  const onSite = siteNow()?.id ?? ''; // the website this screen was made on
  const cacheKey = (r: StatsRange) => `${onSite}|${get(me)?.id ?? 0}:${r}`;

  async function loadOverview(r: StatsRange) {
    const isCurrent = ovGuard.begin();
    today = eatDay(Date.now());
    const cached = LAST.get(cacheKey(r));
    if (cached) {
      // the last figures at once, then the fresh ones in their place (no loader, no blank)
      ov = { state: 'ok', data: cached.data };
      at = cached.at;
      fresh = false;
      loading = false;
    } else {
      loading = true;
      ov = null;
      at = null;
      fresh = false;
    }
    const a = await safe(() => cms.call('stats.overview', { range: r }));
    if (!isCurrent()) return;
    loading = false;
    liveFailed = false;
    const next = loadedOf(a);
    if (next.state === 'ok') {
      ov = next;
      at = minuteLabel(new Date().toISOString());
      fresh = true;
      LAST.set(cacheKey(r), { data: next.data, at });
      onsince?.(typeof next.data.since === 'string' ? next.data.since : null);
    } else if (!cached) {
      ov = next;
    } else {
      liveFailed = true; // the saved figures stay, marked with their time
    }
    poller.markCalled();
  }
  async function loadEvents(r: StatsRange) {
    const isCurrent = evGuard.begin();
    today = eatDay(Date.now());
    ev = null;
    const b = await safe(() => cms.call('stats.events', { range: r }));
    if (!isCurrent()) return;
    ev = loadedOf(b);
  }
  const loadAll = (r: StatsRange) => {
    void loadOverview(r);
    void loadEvents(r);
  };
  $effect(() => {
    loadAll(range);
  });

  // the live update: the same overview, asked again and swapped in place (lib/realtimePoller.ts times it)
  const liveGuard = createAnswerGuard(() => get(me)?.id);
  const budget = createCallBudget();
  let liveCurrent: () => boolean = () => false;
  const poller = createPoller<CallResult>({
    take: () => budget.take(get(me)?.id ?? null),
    fetch: () => {
      liveCurrent = liveGuard.begin();
      const r = range;
      return safe(() => cms.call('stats.overview', { range: r }));
    },
    apply: (r) => {
      if (!liveCurrent()) return;
      const next = loadedOf(r);
      if (next.state === 'ok') {
        ov = next;
        at = minuteLabel(new Date().toISOString());
        fresh = true;
        liveFailed = false;
        LAST.set(cacheKey(range), { data: next.data, at });
        today = eatDay(Date.now());
      } else if (ov?.state === 'ok') liveFailed = true;
    },
    intervalMs: OVERVIEW_REFRESH_MS,
    visible: typeof document === 'undefined' || document.visibilityState === 'visible',
    focused: typeof document === 'undefined' || document.hasFocus(),
    locked: get(locked),
  });
  const onVisibility = () => poller.setVisible(document.visibilityState === 'visible');
  const onFocus = () => poller.setFocused(true);
  const onBlur = () => poller.setFocused(false);
  const onInput = () => poller.input();
  const INPUTS = ['pointerdown', 'keydown', 'wheel', 'pointermove'] as const;
  const offLocked = locked.subscribe((l) => poller.setLocked(l));
  onMount(() => {
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    for (const e of INPUTS) window.addEventListener(e, onInput, { passive: true });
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

  // at Dar es Salaam midnight "today" moves on: the range is a different set of days, so it is loaded again
  const clock = createDayClock({
    onDay: (d) => {
      today = d;
      loadAll(range);
    },
  });
  onDestroy(() => clock.stop());

  // the newest post: from the app's one post list, then its own numbers since it was published
  const newest = $derived(newestPublished($postRows, today));
  const newestSlug = $derived(newest?.slug ?? null);
  let nw = $state<Loaded | null>(null);
  const newestGuard = createAnswerGuard(() => get(me)?.id);
  $effect(() => {
    void posts.load();
  });
  async function loadNewest(slug: string | null) {
    nw = null;
    if (!slug) return;
    const isCurrent = newestGuard.begin();
    const r = await safe(() => cms.call('stats.post', { slug, range: 'since-publish' }));
    if (isCurrent()) nw = loadedOf(r);
  }
  $effect(() => {
    void loadNewest(newestSlug); // keyed on the slug: a reload of the post list with the same newest post asks nothing
  });

  const wait = waitFlag();
  const waitShown = wait.shown;
  $effect.pre(() => wait.set(loading));

  const overview = $derived(ov?.state === 'ok' ? ov.data : null);
  const ovFail = $derived(failedCard(ov));
  const est = $derived((overview?.estimated ?? []) as Estimated);
  const hasDays = $derived(Array.isArray(overview?.series) && overview!.series.length > 0);
  const views = $derived(cardText(hasDays ? overview!.cards?.views ?? null : null, est, 'views', overview?.cards?.viewsEst ?? 0));
  const visitors = $derived(cardText(hasDays ? overview!.cards?.avgDailyVisitors ?? null : null, est, 'visitors'));
  const gaps = $derived(gapNote(overview?.gaps));
  // real readers per finished day (absent from an older server, and until the first full day of counting)
  const people = $derived.by(() => {
    const p = overview?.people as { since?: string; avg?: number; series?: { day: string; people: number | null }[] } | null | undefined;
    if (!p?.since || !Array.isArray(p.series) || typeof p.avg !== 'number') return null;
    const days = p.series.map((x) => x.day);
    const series = [{ name: 'Real readers', points: p.series.map((x) => x.people) }];
    return { since: p.since, avg: Math.round(p.avg), days, series, table: lineTable(series, days) };
  });
  const viewsEst = $derived(Number(overview?.cards?.viewsEst ?? 0));
  const events = $derived(ev?.state === 'ok' ? ev.data : null);
  const reads = $derived(readsCard(ev, today));
  const newestAnswer = $derived(nw?.state === 'ok' ? nw.data : null);
  const newestFail = $derived(failedCard(nw));
  const newestHasDays = $derived(Array.isArray(newestAnswer?.series) && newestAnswer!.series.length > 0);
  const newestText = $derived(
    cardText(newestHasDays ? newestAnswer!.cards?.views ?? null : null, (newestAnswer?.estimated ?? []) as Estimated, 'views', newestAnswer?.cards?.viewsEst ?? 0),
  );
  const base = $derived(overviewChart(overview));

  // Day / Week (Month, Year and All time only; Week is Monday to Sunday). The choice is not kept: each range starts on Day.
  let gran = $state<'day' | 'week'>('day');
  $effect(() => {
    void range;
    gran = 'day';
  });
  const canWeek = $derived(canGroupByWeek(range));
  const weekly = $derived(
    canWeek && gran === 'week' && base.days.length
      ? groupWeeks(base.days, base.series.filter((s) => s.style !== 'previous'), { estimatedDays: base.estimatedDays, partialDays: base.partialDays })
      : null,
  );
  const unit = $derived<'day' | 'week'>(weekly ? 'week' : 'day');
  const chart = $derived(
    weekly
      ? (() => {
          const t = lineTable(weekly.series, weekly.days, weekly.estimatedDays);
          return { ...base, days: weekly.days, series: weekly.series, estimatedDays: weekly.estimatedDays, partialDays: weekly.partialDays, table: { ...t, rows: t.rows.map((r, i) => ({ ...r, day: weekLabel(weekly.days[i]) })) } };
        })()
      : base,
  );
  const marks = $derived(tickMarks(chart.days, $postRows, overview?.states, unit));
  const sentence = $derived(overview && hasDays ? overviewSentence(overview, range) : null);
  const partialNote = $derived(unit === 'week' ? 'Dotted: a part of a week, or today so far' : `Dotted: today so far${base.todayUntil ? `, until ${base.todayUntil}` : ''}`);
  const weekNote = $derived(weekGapNote(weekly));
  // when the server answered a shorter range than asked, say so in words (every answer can carry `clamped`)
  const clampOv = $derived(clampedNote(overview));
  const clampEv = $derived(clampedNote(events));
  const clampNew = $derived(clampedNote(newestAnswer));

  // comparison chips: none on Today or All time, none when the overview failed (lib/statsCompare.ts chipFor)
  const chipViews = $derived(chipFor('views', overview, range));
  const chipVisitors = $derived(chipFor('visitors', overview, range));
  const chipReads = $derived(chipFor('reads', overview, range));
  const todayViews = $derived(typeof overview?.today?.views === 'number' ? (overview!.today.views as number) : null);
  const todayUntil = $derived(typeof overview?.today?.until === 'string' ? (overview!.today.until as string) : null);
  const summary = $derived(range === 'week' && overview ? weeklySummary(overview) : null);
  const chartNote = $derived.by(() => {
    const parts: string[] = [];
    const e = estimatedNote(est);
    if (e) parts.push('Dashed days include estimated views.');
    if (gaps) parts.push(gaps);
    if (weekNote) parts.push(weekNote);
    return parts.join(' ') || undefined;
  });
  // the hours behind the dashed days live in the chart's "i", not in a sentence over the chart
  const chartAbout = $derived.by(() => {
    const e = estimatedNote(est);
    return e ? [`Views ${e}.`] : undefined;
  });
  // the counter is new when it answered but not one day of the range has views (a quiet sentence above the Cloudflare group)
  const counterEmpty = $derived(!!overview && !counterHasViews(base.series));
  const markers = $derived(chart.days.length ? examMarkers(chart.days[0], chart.days[chart.days.length - 1]) : []);

  const src = (id: unknown) => sourceLabel(typeof id === 'string' ? id : '');
  const ovSource = $derived(overview?.source ?? 'counter');
  const viewsTip = $derived([`Source: ${src(ovSource)}`, ...(viewsEst > 0 && views.note ? [views.note] : []), ...(gaps ? [gaps] : [])]);
  const visitorsTip = $derived([`Source: ${src(ovSource)}`, LOWER_ESTIMATE, ...(visitors.note ? [visitors.note] : [])]);
  const readsSource = $derived(src(events?.sourceOf?.engage ?? 'engage'));
  const readsTip = $derived([`Source: ${readsSource}`, 'Counted per UTC day, not Dar es Salaam day.']);
  const newestTip = $derived([`Source: ${src(newestAnswer?.source ?? 'counter')}`, `Views since it was published${newest?.date ? ` on ${longDay(newest.date)}` : ''}.`, ...(newestText.note ? [newestText.note] : [])]);
</script>

{#snippet failure(f: { value: string; retry: boolean }, retry: () => void, testid: string)}
  <div class="fail" role={f.retry ? 'alert' : 'status'} data-testid={testid}>
    <p class="none">{f.value}</p>
    {#if f.retry}<Button size="sm" icon="refresh-cw" onclick={retry}>Retry</Button>{/if}
  </div>
{/snippet}

<div class="overview" data-testid="stats-overview">
  {#if loading || $waitShown}
    <Loader label="Loading stats" shown={$waitShown} size="lg" />
  {:else}
    <div class="content" use:reveal>
      <div class="status">
        <p class="range-line" data-testid="stats-range-label">
          {effectiveRangeLabel(range, overview?.since, overview)}
          {#if clampOv}<span class="partial" data-testid="clamped-note">{clampOv}</span>{/if}
          {#if overview?.partial}<Info text="Some days counted only readers who accepted the cookie notice." label="About these days" cls="gaps" />{/if}
        </p>
        {#if at && overview}
          <p class="live" data-testid="overview-live" role="status">
            {#if liveFailed}
              <span class="dot off" aria-hidden="true"></span>Could not refresh. Showing the figures from {at}.
            {:else if fresh}
              <span class="dot" aria-hidden="true"></span>Live, {at}{#if todayViews !== null}<span class="sep" aria-hidden="true">·</span><span data-testid="today-so-far">Today so far{todayUntil ? `, until ${todayUntil}` : ''}: {formatNumber(todayViews)} {todayViews === 1 ? 'view' : 'views'}</span>{/if}
            {:else}
              <span class="dot off" aria-hidden="true"></span>Showing the figures from {at}. Updating.
            {/if}
          </p>
        {/if}
      </div>

      <StatStrip testid="stats-cards">
        <Figure label="Views" value={ovFail ? '' : views.value} none={views.value === NOT_COLLECTED} tip={viewsTip} testid="card-views">
          {#if ovFail}
            {@render failure(ovFail, () => loadOverview(range), 'fail-views')}
          {:else}
            <ComparisonChip chip={chipViews} testid="chip-views" id="ov-views-chip" />
            {#if viewsEst > 0}<p class="note">Plus about {formatNumber(viewsEst)} estimated</p>{/if}
          {/if}
        </Figure>

        <Figure label="Average daily visitors" value={ovFail ? '' : visitors.value} none={visitors.value === NOT_COLLECTED} tip={visitorsTip} testid="card-visitors">
          {#if ovFail}
            {@render failure(ovFail, () => loadOverview(range), 'fail-visitors')}
          {:else}
            <ComparisonChip chip={chipVisitors} testid="chip-visitors" id="ov-visitors-chip" />
          {/if}
        </Figure>

        <Figure label="Engaged reads" value={ev === null || ev.state !== 'ok' ? '' : reads.value} none={reads.value === NOT_COLLECTED} tip={readsTip} testid="card-reads">
          {#if ev === null}
            <Loader label="Loading engaged reads" inline size="sm" />
          {:else if ev.state !== 'ok'}
            {@render failure(reads, () => loadEvents(range), 'fail-reads')}
          {:else}
            <ComparisonChip chip={chipReads} testid="chip-reads" id="ov-reads-chip" />
            {#if clampEv}<p class="note" data-testid="clamped-reads">{clampEv}</p>{/if}
            {#if reads.missing}<p class="note">{reads.missing === 1 ? '1 day is' : `${reads.missing} days are`} not counted yet</p>{/if}
          {/if}
        </Figure>

        <Figure label="Newest post" value={newest && !newestFail ? newestText.value : ''} none={!newest || newestText.value === NOT_COLLECTED} tip={newestTip} testid="card-newest">
          {#if newest}
            <p class="note post"><Trunc text={newest.title} lines={2} /></p>
            {#if newestFail}
              {@render failure(newestFail, () => loadNewest(newestSlug), 'fail-newest')}
            {:else if clampNew}<p class="note" data-testid="clamped-newest">{clampNew}</p>{/if}
          {:else}
            <p class="note">No post is published yet.</p>
          {/if}
        </Figure>
      </StatStrip>

      <section class="panel chart" data-testid="chart-views">
        {#if ovFail}
          <h3 class="chart-title">Views per day</h3>
          {@render failure(ovFail, () => loadOverview(range), 'fail-chart')}
        {:else}
          {#if sentence}<p class="visually-hidden" data-testid="chart-sentence">{sentence}</p>{/if}
          <ChartFrame title={unit === 'week' ? 'Views per week' : 'Views per day'} source={src(ovSource)} note={chartNote} about={chartAbout} footer={unit === 'week' ? 'Weeks start on Monday. Days: Dar es Salaam time (UTC+3)' : 'Days: Dar es Salaam time (UTC+3)'} table={chart.table}>
            {#snippet actions()}<GranSwitch {range} value={gran} onchange={(v) => (gran = v)} />{/snippet}
            <LineChart series={chart.series} days={chart.days} estimatedDays={chart.estimatedDays} partialDays={chart.partialDays} {partialNote} {marks} {unit} {markers} height={260} />
          </ChartFrame>
        {/if}
      </section>

      {#if people}
        <section class="panel chart" data-testid="chart-people">
          <p class="people-line" data-testid="people-line">Real readers: {formatNumber(people.avg)} a day on average, counted since {longDay(people.since)}.</p>
          <ChartFrame title="Real readers per day" source={src(ovSource)} about={['Visitors who touched, clicked, typed or scrolled on a page. Programs that only load pages are not counted. Today is on Real time.']} footer="Days: Dar es Salaam time (UTC+3)" table={people.table}>
            <LineChart series={people.series} days={people.days} height={180} />
          </ChartFrame>
        </section>
      {/if}

      {#if summary}
        <section class="panel week" aria-labelledby="ov-week" data-testid="week-summary">
          <h3 id="ov-week">Last 7 complete days <Info text="Today is left out, so the days are whole. Each sentence names where its number comes from." label="About the last 7 complete days" /></h3>
          <ul class="sentences">
            {#each summary as line (line)}<li>{line}</li>{/each}
          </ul>
        </section>
      {/if}

      <GoogleCards {range} />
      <CloudflareCard {range} {counterEmpty} />
    </div>
  {/if}
</div>

<style>
  .overview { container-type: inline-size; display: grid; gap: 1rem; min-width: 0; }
  .content { display: grid; gap: 1.25rem; min-width: 0; }
  .status { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 0.25rem 1rem; }
  .range-line { margin: 0; font-size: 0.875rem; color: var(--t-text-muted); }
  .partial { display: block; margin-top: 0.2rem; }
  .live { margin: 0; display: flex; align-items: center; gap: 0.5rem; font-size: 0.875rem; color: var(--t-text); font-variant-numeric: tabular-nums; }
  .sep { color: var(--t-text-muted); }
  .dot { position: relative; width: 0.5rem; height: 0.5rem; border-radius: 50%; background: var(--t-ok); flex: none; }
  .dot::after { content: ''; position: absolute; inset: 0; border-radius: 50%; background: var(--t-ok); animation: ov-live 2.4s var(--ease) infinite; }
  .dot.off { background: var(--t-text-muted); }
  .dot.off::after { display: none; }
  @keyframes ov-live { 0% { transform: scale(1); opacity: 0.5; } 70%, 100% { transform: scale(2.6); opacity: 0; } }
  .panel { padding: 1.1rem 1.25rem 1.25rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); background: var(--t-surface); min-width: 0; color: var(--t-text); }
  .chart-title { margin: 0 0 0.3rem; font-size: 0.9375rem; font-weight: 500; }
  .people-line { margin: 0 0 0.6rem; font-size: 0.9375rem; color: var(--t-text); }
  .week h3 { margin: 0 0 0.4rem; display: flex; align-items: center; gap: 0.4rem; font-size: 0.9375rem; font-weight: 500; }
  .sentences { margin: 0; padding-left: 1.2rem; display: grid; gap: 0.4rem; font-size: 0.9375rem; line-height: 1.45; color: var(--t-text); }
  .post { margin-top: 0.15rem; }
  .none { margin: 0; font-size: 0.9375rem; color: var(--t-text-muted); }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
  @media (prefers-reduced-motion: reduce) { .dot::after { animation: none; display: none; } }
</style>
