<script lang="ts">
  // Stats > Overview (owner and admin; the server refuses a publisher). Cards with a source under each: Views (counted,
  // with the estimated views of sampled hours said apart), Average daily visitors ("at least", a mean of daily figures,
  // the lower-estimate tooltip), Engaged reads (the reads count, UTC days), the newest post's views since it was
  // published; then the line chart of the range with gap days drawn as gaps and sampled days dashed and named.
  // A figure the server has not collected says "Not collected yet." (never 0 or a dash). A request that FAILED says
  // "Could not load this." with Retry on its own card (the others keep what they loaded); the server's refusal (403)
  // says so without Retry. Search Console cards come with Part C and are not shown before. Three requests per range
  // (overview, events, the newest post), none on a timer; "today" is read again at each load and at Dar es Salaam
  // midnight (which loads the range again).
  // B4b: a comparison chip on Views, Average daily visitors and Engaged reads (complete days against the days before,
  // only when it is honest: lib/statsCompare.ts comparisonChip says why not otherwise), sparklines in the first two
  // cards, "Today so far" apart from the numbers (it is already inside Views), one sentence above the chart, a Day /
  // Week switch on Month, Year and All time (Monday weeks), the previous period as a faint dotted line, publishing and
  // outage ticks on the time axis, and "Last 7 complete days" in five sentences on the Week range.
  import { onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import { me } from '../../lib/stores';
  import { cms, safe } from '../../lib/cms';
  import { posts, postRows } from '../../lib/postsStore';
  import { createAnswerGuard } from '../../lib/freshAnswer';
  import { waitFlag } from '../../lib/loading';
  import { reveal } from '../../lib/reveal';
  import {
    cardText, estimatedNote, rangeLabel, sourceLabel, overviewChart, newestPublished, eatDay, loadedOf, failedCard,
    readsCard, gapNote, createDayClock, LOWER_ESTIMATE, NOT_COLLECTED, type Estimated, type Loaded,
  } from '../../lib/stats';
  import type { StatsRange } from '../../lib/statsView';
  import { examMarkers } from '../../charts/markers';
  import { longDay, lineTable, formatNumber } from '../../charts/scale';
  import { comparisonChip, groupWeeks, tickMarks, overviewSentence, weeklySummary, weekLabel, type Chip } from '../../lib/statsCompare';
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import LineChart from '../../charts/LineChart.svelte';
  import Sparkline from '../../charts/Sparkline.svelte';
  import Loader from '../../ui/Loader.svelte';
  import Button from '../../ui/Button.svelte';

  let { range, onsince }: { range: StatsRange; onsince?: (since: string | null) => void } = $props();

  let ov = $state<Loaded | null>(null);
  let ev = $state<Loaded | null>(null);
  let loading = $state(false);
  let today = $state(eatDay(Date.now()));
  const ovGuard = createAnswerGuard(() => get(me)?.id);
  const evGuard = createAnswerGuard(() => get(me)?.id);

  async function loadOverview(r: StatsRange) {
    const fresh = ovGuard.begin();
    today = eatDay(Date.now());
    loading = true;
    ov = null;
    const a = await safe(() => cms.call('stats.overview', { range: r }));
    if (!fresh()) return;
    loading = false;
    ov = loadedOf(a);
    if (ov.state === 'ok') onsince?.(typeof ov.data.since === 'string' ? ov.data.since : null);
  }
  async function loadEvents(r: StatsRange) {
    const fresh = evGuard.begin();
    today = eatDay(Date.now());
    ev = null;
    const b = await safe(() => cms.call('stats.events', { range: r }));
    if (!fresh()) return;
    ev = loadedOf(b);
  }
  const loadAll = (r: StatsRange) => {
    void loadOverview(r);
    void loadEvents(r);
  };
  $effect(() => {
    loadAll(range);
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
    const fresh = newestGuard.begin();
    const r = await safe(() => cms.call('stats.post', { slug, range: 'since-publish' }));
    if (fresh()) nw = loadedOf(r);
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
  const viewsNote = $derived([views.note, gaps].filter(Boolean).join(' ') || null);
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
  const canWeek = $derived(range === 'month' || range === 'year' || range === 'all');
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
  const weekNote = $derived(weekly && weekly.gapWeeks ? `${weekly.gapWeeks === 1 ? '1 week is' : `${weekly.gapWeeks} weeks are`} left out because a day in ${weekly.gapWeeks === 1 ? 'it has' : 'them has'} no figures yet.` : null);

  // comparison chips: not on Today (its card is a day still counting), not when the overview failed
  const chipOf = (kind: 'views' | 'visitors' | 'reads'): Chip | null =>
    overview && range !== 'today' ? comparisonChip(kind, overview.complete, overview.previous, range) : null;
  const chipViews = $derived(chipOf('views'));
  const chipVisitors = $derived(chipOf('visitors'));
  const chipReads = $derived(chipOf('reads'));
  const todaySoFar = $derived(
    overview?.today && typeof overview.today.views === 'number'
      ? `Today so far${typeof overview.today.until === 'string' ? `, until ${overview.today.until}` : ''}: ${formatNumber(overview.today.views)} ${overview.today.views === 1 ? 'view' : 'views'}, already in this number.`
      : null,
  );
  const summary = $derived(range === 'week' && overview ? weeklySummary(overview) : null);
  const chartNote = $derived.by(() => {
    const parts: string[] = [];
    const e = estimatedNote(est);
    if (e) parts.push(`Dashed days: views ${e}.`);
    if (gaps) parts.push(gaps);
    if (weekNote) parts.push(weekNote);
    return parts.join(' ') || undefined;
  });
  const markers = $derived(chart.days.length ? examMarkers(chart.days[0], chart.days[chart.days.length - 1]) : []);
  let tipId = 0;
  const nextTip = () => `ov-chip-tip-${++tipId}`;
  const src = (id: unknown) => sourceLabel(typeof id === 'string' ? id : '');
  const ovSource = $derived(overview?.source ?? 'counter');
</script>

{#snippet failure(f: { value: string; retry: boolean }, retry: () => void, testid: string)}
  <div class="fail" role={f.retry ? 'alert' : 'status'} data-testid={testid}>
    <p class="value none">{f.value}</p>
    {#if f.retry}<Button size="sm" icon="refresh-cw" onclick={retry}>Retry</Button>{/if}
  </div>
{/snippet}

{#snippet chipView(c: Chip | null, testid: string)}
  {#if c}
    {@const tid = nextTip()}
    <p class="chip-row" data-testid={testid}>
      {#if c.show}
        <span class="chip" data-dir={c.direction}>{c.text}</span>
        <span class="chip-label">{c.label}</span>
      {:else}
        <span class="chip none">No comparison</span>
      {/if}
      <span class="tip">
        <button type="button" class="tip-btn tip-hit" aria-label={c.show ? 'About this comparison' : 'Why there is no comparison'} aria-describedby={tid}>i</button>
        <span class="tip-text" role="tooltip" id={tid}>{c.show ? c.tooltip : `${c.reason} (${c.label}).`}</span>
      </span>
    </p>
  {/if}
{/snippet}

<div class="overview" data-testid="stats-overview">
  {#if loading || $waitShown}
    <Loader label="Loading stats" shown={$waitShown} size="lg" />
  {:else}
    <div class="content" use:reveal>
      <p class="range-line" data-testid="stats-range-label">
        {rangeLabel(range, overview?.since)}. Days in Dar es Salaam time.
        {#if overview?.partial}<span class="partial">Some days counted only readers who accepted the cookie notice.</span>{/if}
      </p>

      <div class="cards" data-testid="stats-cards">
        <section class="card glass" aria-labelledby="ov-views" data-testid="card-views">
          <h3 id="ov-views">Views</h3>
          {#if ovFail}
            {@render failure(ovFail, () => loadOverview(range), 'fail-views')}
          {:else}
            <p class="value" class:none={views.value === NOT_COLLECTED}>{views.value}</p>
            {@render chipView(chipViews, 'chip-views')}
            {#if base.viewsSpark.points.some((v) => v !== null)}<div class="spark-row" data-testid="spark-views"><Sparkline points={base.viewsSpark.points} est={base.viewsSpark.est} partial={base.viewsSpark.partial} /></div>{/if}
            {#if todaySoFar}<p class="note" data-testid="today-so-far">{todaySoFar}</p>{/if}
            {#if viewsNote}<p class="note">{viewsNote}</p>{/if}
          {/if}
          <p class="source" data-source={ovSource}>Source: {src(ovSource)}</p>
        </section>

        <section class="card glass" aria-labelledby="ov-visitors" data-testid="card-visitors">
          <h3 id="ov-visitors">
            Average daily visitors
            <span class="tip">
              <button type="button" class="tip-btn" aria-label="About this figure" aria-describedby="ov-visitors-tip">i</button>
              <span class="tip-text" role="tooltip" id="ov-visitors-tip">{LOWER_ESTIMATE}</span>
            </span>
          </h3>
          {#if ovFail}
            {@render failure(ovFail, () => loadOverview(range), 'fail-visitors')}
          {:else}
            <p class="value" class:none={visitors.value === NOT_COLLECTED} title={LOWER_ESTIMATE}>{visitors.value}</p>
            {@render chipView(chipVisitors, 'chip-visitors')}
            {#if base.visitorsSpark.points.some((v) => v !== null)}<div class="spark-row" data-testid="spark-visitors"><Sparkline points={base.visitorsSpark.points} est={base.visitorsSpark.est} partial={base.visitorsSpark.partial} /></div>{/if}
            {#if visitors.note}<p class="note">{visitors.note}</p>{/if}
          {/if}
          <p class="source" data-source={ovSource}>Source: {src(ovSource)}</p>
        </section>

        <section class="card glass" aria-labelledby="ov-reads" data-testid="card-reads">
          <h3 id="ov-reads">Engaged reads</h3>
          {#if ev === null}
            <Loader label="Loading engaged reads" inline size="sm" />
          {:else if ev.state !== 'ok'}
            {@render failure(reads, () => loadEvents(range), 'fail-reads')}
          {:else}
            <p class="value" class:none={reads.value === NOT_COLLECTED}>{reads.value}</p>
            {@render chipView(chipReads, 'chip-reads')}
            <p class="note">Counted per UTC day, not Dar es Salaam day.{#if reads.missing}{' '}{reads.missing === 1 ? '1 day is' : `${reads.missing} days are`} not counted yet.{/if}</p>
          {/if}
          <p class="source" data-source={events?.sourceOf?.engage ?? 'engage'}>Source: {src(events?.sourceOf?.engage ?? 'engage')}</p>
        </section>

        <section class="card glass" aria-labelledby="ov-newest" data-testid="card-newest">
          <h3 id="ov-newest">Newest post</h3>
          {#if newest}
            <p class="post" title={newest.title}>{newest.title}</p>
            {#if newestFail}
              {@render failure(newestFail, () => loadNewest(newestSlug), 'fail-newest')}
              <p class="note">Views since it was published{newest.date ? ` on ${longDay(newest.date)}` : ''}.</p>
            {:else}
              <p class="value" class:none={newestText.value === NOT_COLLECTED}>{newestText.value}</p>
              <p class="note">Views since it was published{newest.date ? ` on ${longDay(newest.date)}` : ''}.{#if newestText.note}{' '}{newestText.note}{/if}</p>
            {/if}
            <p class="source" data-source={newestAnswer?.source ?? 'counter'}>Source: {src(newestAnswer?.source ?? 'counter')}</p>
          {:else}
            <p class="value none">No post is published yet.</p>
            <p class="source" data-source="counter">Source: {src('counter')}</p>
          {/if}
        </section>
      </div>

      <section class="card glass chart" data-testid="chart-views">
        {#if ovFail}
          <h3 class="chart-title">Views per day</h3>
          {@render failure(ovFail, () => loadOverview(range), 'fail-chart')}
          <p class="source" data-source={ovSource}>Source: {src(ovSource)}</p>
        {:else}
          <div class="chart-head">
            {#if sentence}<p class="sentence" data-testid="chart-sentence">{sentence}</p>{/if}
            {#if canWeek}
              <div class="gran" role="group" aria-label="Group the chart by" data-testid="chart-gran">
                <button type="button" class="gran-btn" aria-pressed={gran === 'day'} onclick={() => (gran = 'day')}>Day</button>
                <button type="button" class="gran-btn" aria-pressed={gran === 'week'} onclick={() => (gran = 'week')}>Week</button>
              </div>
            {/if}
          </div>
          <ChartFrame title={unit === 'week' ? 'Views per week' : 'Views per day'} source={src(ovSource)} note={chartNote} footer={unit === 'week' ? 'Weeks start on Monday. Days: Dar es Salaam time (UTC+3)' : 'Days: Dar es Salaam time (UTC+3)'} table={chart.table}>
            <LineChart series={chart.series} days={chart.days} estimatedDays={chart.estimatedDays} partialDays={chart.partialDays} {partialNote} {marks} {unit} {markers} />
          </ChartFrame>
        {/if}
      </section>

      {#if summary}
        <section class="card glass week" aria-labelledby="ov-week" data-testid="week-summary">
          <h3 id="ov-week">Last 7 complete days</h3>
          <p class="note">Today is left out, so the days are whole. Each sentence names where its number comes from.</p>
          <ul class="sentences">
            {#each summary as line (line)}<li>{line}</li>{/each}
          </ul>
        </section>
      {/if}
    </div>
  {/if}
</div>

<style>
  .overview { display: grid; gap: 1rem; min-width: 0; }
  .content { display: grid; gap: 1rem; min-width: 0; }
  .range-line { margin: 0; font-size: 0.875rem; color: var(--t-text-muted); }
  .partial { display: block; margin-top: 0.2rem; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); gap: 1rem; }
  .card { padding: 1.1rem 1.15rem 1rem; border-radius: var(--radius); min-width: 0; display: grid; align-content: start; gap: 0.3rem; color: var(--t-text); }
  .card h3 { margin: 0; font-size: 0.875rem; font-weight: 600; color: var(--t-text-muted); display: flex; align-items: center; gap: 0.35rem; }
  .value { margin: 0; font-size: 1.75rem; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.15; }
  .value.none { font-size: 1rem; font-weight: 600; color: var(--t-text-muted); }
  .post { margin: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .note, .source { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .chart { padding: 1.25rem; }
  .chart-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap; margin-bottom: 0.75rem; }
  .sentence { margin: 0; flex: 1 1 18rem; font-size: 0.9375rem; line-height: 1.45; color: var(--t-text); }
  .gran { display: inline-flex; gap: 0.25rem; padding: 0.2rem; border-radius: 10px; background: var(--t-surface-strong); border: 1px solid var(--t-border); }
  .gran-btn {
    min-height: 2.75rem; min-width: 2.75rem; padding: 0.3rem 0.85rem; font: inherit; font-size: 0.875rem; font-weight: 600;
    color: var(--t-text); background: transparent; border: 0; border-radius: 8px; cursor: pointer;
  }
  .gran-btn[aria-pressed='true'] { background: var(--t-accent-soft); box-shadow: inset 0 0 0 2px var(--t-text); }
  .gran-btn:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .week { padding: 1.25rem; }
  .sentences { margin: 0.4rem 0 0; padding-left: 1.2rem; display: grid; gap: 0.4rem; font-size: 0.9375rem; line-height: 1.45; color: var(--t-text); }
  .spark-row { margin-top: 0.2rem; }
  .chip-row { margin: 0; display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap; font-size: 0.8125rem; }
  .chip {
    display: inline-flex; align-items: center; padding: 0.1rem 0.5rem; border-radius: 999px; font-weight: 700; font-variant-numeric: tabular-nums;
    color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-border);
  }
  .chip[data-dir='up'] { border-color: var(--t-text); }
  .chip.none { font-weight: 600; color: var(--t-text-muted); }
  .chip-label { color: var(--t-text-muted); }
  .tip-hit { position: relative; }
  .tip-hit::before { content: ''; position: absolute; inset: -0.6rem; } /* a 44 px target around the small button */
  .chart-title { margin: 0 0 0.3rem; }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
  .tip { position: relative; display: inline-flex; }
  .tip-btn {
    width: 1.5rem; height: 1.5rem; display: inline-grid; place-items: center; padding: 0; font: inherit; font-size: 0.75rem;
    font-weight: 700; font-style: italic; color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-border);
    border-radius: 999px; cursor: help;
  }
  .tip-btn:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .tip-text {
    position: absolute; z-index: 5; top: calc(100% + 0.4rem); left: -6rem; width: 17rem; padding: 0.6rem 0.7rem;
    font-size: 0.8125rem; font-weight: 500; line-height: 1.4; color: var(--t-text); background: var(--t-surface-strong);
    border: 1px solid var(--t-border); border-radius: 8px; box-shadow: 0 6px 18px rgb(0 0 0 / 0.18);
    opacity: 0; transform: translateY(-4px); pointer-events: none; transition: opacity 0.2s, transform 0.2s;
  }
  .tip:hover .tip-text, .tip-btn:focus-visible + .tip-text { opacity: 1; transform: translateY(0); }
  @media (prefers-reduced-motion: reduce) { .tip-text { transition: none; transform: none; } }
</style>
