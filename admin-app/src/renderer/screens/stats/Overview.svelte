<script lang="ts">
  // Stats > Overview (owner and admin; the server refuses a publisher). Cards with a source under each: Views (counted,
  // with the estimated views of sampled hours said apart), Average daily visitors ("at least", a mean of daily figures,
  // the lower-estimate tooltip), Engaged reads (the reads count, UTC days), the newest post's views since it was
  // published; then the line chart of the range with gap days drawn as gaps and sampled days dashed and named.
  // A figure the server has not collected says "Not collected yet." (never 0 or a dash). Search Console cards come with
  // Part C and are not shown before. Three requests per range (overview, events, the newest post), none on a timer.
  import { get } from 'svelte/store';
  import { me } from '../../lib/stores';
  import { cms, safe } from '../../lib/cms';
  import { posts, postRows } from '../../lib/postsStore';
  import { createAnswerGuard } from '../../lib/freshAnswer';
  import { waitFlag } from '../../lib/loading';
  import { reveal } from '../../lib/reveal';
  import {
    cardText, estimatedNote, rangeLabel, sourceLabel, overviewChart, engagedReads, newestPublished, eatDay,
    LOWER_ESTIMATE, NOT_COLLECTED, type Estimated,
  } from '../../lib/stats';
  import type { StatsRange } from '../../lib/statsView';
  import { examMarkers } from '../../charts/markers';
  import { longDay } from '../../charts/scale';
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import LineChart from '../../charts/LineChart.svelte';
  import Loader from '../../ui/Loader.svelte';
  import Button from '../../ui/Button.svelte';

  let { range, onsince }: { range: StatsRange; onsince?: (since: string | null) => void } = $props();

  type Answer = Record<string, any>;
  let overview = $state<Answer | null>(null);
  let events = $state<Answer | null>(null);
  let failed = $state(false);
  let loading = $state(false);
  const guard = createAnswerGuard(() => get(me)?.id);

  async function load(r: StatsRange) {
    const fresh = guard.begin();
    loading = true;
    failed = false;
    overview = null;
    events = null;
    const [a, b] = await Promise.all([
      safe(() => cms.call('stats.overview', { range: r })),
      safe(() => cms.call('stats.events', { range: r })),
    ]);
    if (!fresh()) return;
    loading = false;
    if (!a.ok) {
      failed = true;
      return;
    }
    overview = a.data as Answer;
    events = b.ok ? (b.data as Answer) : null;
    onsince?.(typeof overview.since === 'string' ? overview.since : null);
  }
  $effect(() => {
    void load(range);
  });

  // the newest post: from the app's one post list, then its own numbers since it was published
  const today = eatDay(Date.now());
  const newest = $derived(newestPublished($postRows, today));
  let newestAnswer = $state<Answer | null>(null);
  let newestFailed = $state(false);
  const newestGuard = createAnswerGuard(() => get(me)?.id);
  $effect(() => {
    void posts.load();
  });
  $effect(() => {
    const slug = newest?.slug;
    newestAnswer = null;
    newestFailed = false;
    if (!slug) return;
    const fresh = newestGuard.begin();
    void safe(() => cms.call('stats.post', { slug, range: 'since-publish' })).then((r) => {
      if (!fresh()) return;
      if (r.ok) newestAnswer = r.data as Answer;
      else newestFailed = true;
    });
  });

  const wait = waitFlag();
  const waitShown = wait.shown;
  $effect.pre(() => wait.set(loading));

  const est = $derived((overview?.estimated ?? []) as Estimated);
  const hasDays = $derived(Array.isArray(overview?.series) && overview!.series.length > 0);
  const views = $derived(cardText(hasDays ? overview!.cards?.views ?? null : null, est, 'views', overview?.cards?.viewsEst ?? 0));
  const visitors = $derived(cardText(hasDays ? overview!.cards?.avgDailyVisitors ?? null : null, est, 'visitors'));
  const reads = $derived(engagedReads(events, today));
  const readsText = $derived(cardText(reads.n, [], 'reads'));
  const newestHasDays = $derived(Array.isArray(newestAnswer?.series) && newestAnswer!.series.length > 0);
  const newestText = $derived(
    cardText(newestHasDays ? newestAnswer!.cards?.views ?? null : null, (newestAnswer?.estimated ?? []) as Estimated, 'views', newestAnswer?.cards?.viewsEst ?? 0),
  );
  const chart = $derived(overviewChart(overview));
  const chartNote = $derived.by(() => {
    const parts: string[] = [];
    const e = estimatedNote(est);
    if (e) parts.push(`Dashed days: views ${e}.`);
    const gaps = Array.isArray(overview?.gaps) ? overview!.gaps.length : 0;
    if (gaps) parts.push(`${gaps === 1 ? '1 day has' : `${gaps} days have`} no figures yet and ${gaps === 1 ? 'is' : 'are'} left blank.`);
    return parts.join(' ') || undefined;
  });
  const markers = $derived(chart.days.length ? examMarkers(chart.days[0], chart.days[chart.days.length - 1]) : []);
  const src = (id: unknown) => sourceLabel(typeof id === 'string' ? id : '');
</script>

<div class="overview" data-testid="stats-overview">
  {#if loading || $waitShown}
    <Loader label="Loading stats" shown={$waitShown} size="lg" />
  {:else if failed || !overview}
    <div class="failed" role="alert">
      <p>Stats could not be loaded.</p>
      <Button size="sm" onclick={() => load(range)}>Retry</Button>
    </div>
  {:else}
    <div class="content" use:reveal>
      <p class="range-line" data-testid="stats-range-label">
        {rangeLabel(range, overview.since)}. Days in Dar es Salaam time.
        {#if overview.partial}<span class="partial">Some days counted only readers who accepted the cookie notice.</span>{/if}
      </p>

      <div class="cards" data-testid="stats-cards">
        <section class="card glass" aria-labelledby="ov-views" data-testid="card-views">
          <h3 id="ov-views">Views</h3>
          <p class="value" class:none={views.value === NOT_COLLECTED}>{views.value}</p>
          {#if views.note}<p class="note">{views.note}</p>{/if}
          <p class="source" data-source={overview.source}>Source: {src(overview.source)}</p>
        </section>

        <section class="card glass" aria-labelledby="ov-visitors" data-testid="card-visitors">
          <h3 id="ov-visitors">
            Average daily visitors
            <span class="tip">
              <button type="button" class="tip-btn" aria-label="About this figure" aria-describedby="ov-visitors-tip">i</button>
              <span class="tip-text" role="tooltip" id="ov-visitors-tip">{LOWER_ESTIMATE}</span>
            </span>
          </h3>
          <p class="value" class:none={visitors.value === NOT_COLLECTED} title={LOWER_ESTIMATE}>{visitors.value}</p>
          {#if visitors.note}<p class="note">{visitors.note}</p>{/if}
          <p class="source" data-source={overview.source}>Source: {src(overview.source)}</p>
        </section>

        <section class="card glass" aria-labelledby="ov-reads" data-testid="card-reads">
          <h3 id="ov-reads">Engaged reads</h3>
          {#if events}
            <p class="value" class:none={readsText.value === NOT_COLLECTED}>{readsText.value}</p>
            <p class="note">Counted per UTC day, not Dar es Salaam day.{#if reads.missing}{' '}{reads.missing === 1 ? '1 day is' : `${reads.missing} days are`} not counted yet.{/if}</p>
            <p class="source" data-source={events.sourceOf?.engage ?? 'engage'}>Source: {src(events.sourceOf?.engage ?? 'engage')}</p>
          {:else}
            <p class="value none">{NOT_COLLECTED}</p>
            <p class="source" data-source="engage">Source: {src('engage')}</p>
          {/if}
        </section>

        <section class="card glass" aria-labelledby="ov-newest" data-testid="card-newest">
          <h3 id="ov-newest">Newest post</h3>
          {#if newest}
            <p class="post" title={newest.title}>{newest.title}</p>
            <p class="value" class:none={newestText.value === NOT_COLLECTED}>{newestFailed ? NOT_COLLECTED : newestText.value}</p>
            <p class="note">Views since it was published{newest.date ? ` on ${longDay(newest.date)}` : ''}.{#if newestText.note && !newestFailed}{' '}{newestText.note}{/if}</p>
            <p class="source" data-source={newestAnswer?.source ?? 'counter'}>Source: {src(newestAnswer?.source ?? 'counter')}</p>
          {:else}
            <p class="value none">No post is published yet.</p>
            <p class="source" data-source="counter">Source: {src('counter')}</p>
          {/if}
        </section>
      </div>

      <section class="card glass chart" data-testid="chart-views">
        <ChartFrame title="Views per day" source={src(overview.source)} note={chartNote} table={chart.table}>
          <LineChart series={chart.series} days={chart.days} estimatedDays={chart.estimatedDays} {markers} />
        </ChartFrame>
      </section>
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
  .failed { display: flex; align-items: center; gap: 0.75rem; flex-wrap: wrap; }
  .failed p { margin: 0; }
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
