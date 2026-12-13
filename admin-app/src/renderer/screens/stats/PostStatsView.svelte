<script lang="ts">
  // One post's numbers since it was published (presentational: PostStats.svelte loads the answer). Cards each carry
  // their source and are never added together: counted views (counter), engagement (reads count, UTC days) and, only
  // when the server sends them, Search Console (its own card). The chart starts on the publishing day (a marker names
  // it day 0); "first 7 days" and "last 7 complete days" are said in words; the top 5 sources are a bar list.
  import { sourceLabel, cardText, estimatedNote, clampedNote, gapNote, NOT_COLLECTED, type Estimated } from '../../lib/stats';
  import { postChart, postMarks, firstLastSentence, postSourceRows, engageCards, searchCard, ageText, sinceNote } from '../../lib/statsPosts';
  import { examMarkers } from '../../charts/markers';
  import Trunc from '../../ui/Trunc.svelte';
  import { longDay } from '../../charts/scale';
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import LineChart from '../../charts/LineChart.svelte';
  import BarList from '../../charts/BarList.svelte';

  let { answer, today }: { answer: Record<string, any>; today: string } = $props();

  const post = $derived((answer.post ?? {}) as { title?: string; date?: string | null });
  const est = $derived((answer.estimated ?? []) as Estimated);
  const hasDays = $derived(Array.isArray(answer.series) && answer.series.length > 0);
  const views = $derived(cardText(hasDays ? answer.cards?.views ?? null : null, est, 'views', answer.cards?.viewsEst ?? 0));
  const chart = $derived(postChart(answer, today));
  const marks = $derived(postMarks(answer, chart.days));
  const markers = $derived(chart.days.length ? examMarkers(chart.days[0], chart.days[chart.days.length - 1]) : []);
  const sentence = $derived(hasDays ? firstLastSentence(answer, today) : null);
  const sources = $derived(postSourceRows(answer));
  const engage = $derived(engageCards(answer));
  const search = $derived(searchCard(answer));
  const gaps = $derived(gapNote(answer.gaps));
  const late = $derived(sinceNote(answer));
  const since = $derived(late ? 'since counting began' : 'since it was published');
  const clamp = $derived(clampedNote(answer));
  const src = (id: unknown) => sourceLabel(typeof id === 'string' ? id : '');
  const note = $derived.by(() => {
    const parts: string[] = [];
    const e = estimatedNote(est);
    if (e) parts.push(`Dashed days: views ${e}.`);
    if (gaps) parts.push(gaps);
    return parts.join(' ') || undefined;
  });
</script>

<div class="post-stats" data-testid="post-stats">
  <header class="head">
    <h2 class="name"><Trunc text={post.title} lines={2} /></h2>
    <p class="muted">
      {#if post.date}Published {longDay(post.date)} ({ageText(post.date, today)}).{/if}
      Days in Dar es Salaam time.
    </p>
    {#if late}<p class="muted" data-testid="post-since">{late}</p>{/if}
    {#if clamp}<p class="muted" data-testid="post-clamped">{clamp}</p>{/if}
  </header>

  <div class="cards">
    <section class="card glass" aria-labelledby="ps-views" data-testid="post-card-views">
      <h3 id="ps-views">Views {since}</h3>
      <p class="value" class:none={views.value === NOT_COLLECTED}>{views.value}</p>
      {#if views.note}<p class="note">{views.note}</p>{/if}
      <p class="source" data-source={answer.sourceOf?.cards ?? 'counter'}>Source: {src(answer.sourceOf?.cards ?? 'counter')}</p>
    </section>

    {#each engage as c (c.label)}
      <section class="card glass" aria-label={c.label} data-testid="post-card-engage">
        <h3>{c.label}</h3>
        <p class="value" class:none={c.value === NOT_COLLECTED}>{c.value}</p>
        {#if c.note}<p class="note">{c.note}</p>{/if}
        <p class="source" data-source="engage">Source: {c.source}</p>
      </section>
    {/each}

    {#if search}
      <section class="card glass" aria-labelledby="ps-search" data-testid="post-card-search">
        <h3 id="ps-search">Google search</h3>
        <p class="value">{search.clicks} clicks</p>
        <p class="note">{search.impressions} impressions</p>
        <p class="source" data-source="search-console">Source: {search.source}</p>
      </section>
    {/if}
  </div>

  <section class="card glass chart" data-testid="post-chart">
    {#if sentence}<p class="sentence" data-testid="post-first-last">{sentence}</p>{/if}
    <ChartFrame title={`Views per day ${since}`} source={src(answer.source ?? 'counter')} {note} footer={`Days: Dar es Salaam time (UTC+3).${late ? '' : ' The diamond marks the day it was published.'}`} table={chart.table}>
      <LineChart series={chart.series} days={chart.days} estimatedDays={chart.estimatedDays} partialDays={chart.partialDays} partialNote="Dotted: today so far" {marks} {markers} />
    </ChartFrame>
  </section>

  <section class="card glass" aria-labelledby="ps-sources" data-testid="post-sources">
    <h3 id="ps-sources">Top sources</h3>
    <p class="note">Where readers came from, the 5 biggest. Exact counted views only; shares are of this post's counted views.</p>
    <BarList rows={sources} />
    <p class="source" data-source={answer.sourceOf?.sources ?? 'counter'}>Source: {src(answer.sourceOf?.sources ?? 'counter')}</p>
  </section>
</div>

<style>
  .post-stats { display: grid; gap: 1rem; min-width: 0; }
  .head { display: grid; gap: 0.2rem; }
  .name { margin: 0; font-size: 1.25rem; min-width: 0; }
  .muted { margin: 0; font-size: 0.875rem; color: var(--t-text-muted); }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); gap: 1rem; }
  .card { padding: 1.1rem 1.15rem 1rem; border-radius: var(--radius); min-width: 0; display: grid; align-content: start; gap: 0.3rem; color: var(--t-text); }
  .card h3 { margin: 0; font-size: 0.875rem; font-weight: 600; color: var(--t-text-muted); }
  .value { margin: 0; font-size: 1.75rem; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.15; }
  .value.none { font-size: 1rem; font-weight: 600; color: var(--t-text-muted); }
  .note, .source { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .chart { padding: 1.25rem; }
  .sentence { margin: 0 0 0.75rem; font-size: 0.9375rem; line-height: 1.45; }
</style>
