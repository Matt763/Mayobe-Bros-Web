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
  import Figure from './Figure.svelte';
  import StatStrip from './StatStrip.svelte';
  import Info from './Info.svelte';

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
    if (e) parts.push('Dashed days include estimated views.');
    if (gaps) parts.push(gaps);
    return parts.join(' ') || undefined;
  });
  const noteAbout = $derived.by(() => {
    const e = estimatedNote(est);
    return e ? [`Views ${e}.`] : undefined;
  });
</script>

<div class="post-stats" data-testid="post-stats">
  <header class="head">
    <h2 class="name"><Trunc text={post.title} lines={2} /></h2>
    {#if post.date}<p class="muted">Published {longDay(post.date)} ({ageText(post.date, today)})</p>{/if}
    {#if late}<p class="muted" data-testid="post-since">{late}</p>{/if}
    {#if clamp}<p class="muted" data-testid="post-clamped">{clamp}</p>{/if}
  </header>

  <StatStrip cols={engage.length + (search ? 1 : 0) + 1 >= 4 ? 4 : engage.length + (search ? 1 : 0) + 1 >= 3 ? 3 : 2}>
    <Figure label="Views {since}" value={views.value} none={views.value === NOT_COLLECTED} tip={[`Source: ${src(answer.sourceOf?.cards ?? 'counter')}`, ...(views.note ? [views.note] : [])]} testid="post-card-views" />
    {#each engage as c (c.label)}
      <Figure label={c.label} value={c.value} none={c.value === NOT_COLLECTED} tip={[`Source: ${c.source}`, ...(c.note ? [c.note] : [])]} testid="post-card-engage" />
    {/each}
    {#if search}
      <Figure label="Google search" value="{search.clicks} clicks" tip={[`Source: ${search.source}`, `${search.impressions} impressions`]} testid="post-card-search">
        <p class="note">{search.impressions} impressions</p>
      </Figure>
    {/if}
  </StatStrip>

  <section class="panel" data-testid="post-chart">
    {#if sentence}<p class="visually-hidden" data-testid="post-first-last">{sentence}</p>{/if}
    <ChartFrame title={`Views per day ${since}`} source={src(answer.source ?? 'counter')} {note} footer={`Days: Dar es Salaam time (UTC+3).${late ? '' : ' The diamond marks the day it was published.'}`} table={chart.table}>
      <LineChart series={chart.series} days={chart.days} estimatedDays={chart.estimatedDays} partialDays={chart.partialDays} partialNote="Dotted: today so far" {marks} {markers} />
    </ChartFrame>
  </section>

  <section class="panel" aria-labelledby="ps-sources" data-testid="post-sources">
    <h3 id="ps-sources"><span>Top sources</span><Info text={[`Source: ${src(answer.sourceOf?.sources ?? 'counter')}`, 'Where readers came from, the 5 biggest. Exact counted views only; shares are of this post\'s counted views.']} cls="source" label="About the top sources" /></h3>
    <BarList rows={sources} />
  </section>
</div>

<style>
  .post-stats { display: grid; gap: 1rem; min-width: 0; }
  .head { display: grid; gap: 0.2rem; }
  .name { margin: 0; font-size: 1.25rem; font-weight: 500; min-width: 0; }
  .muted { margin: 0; font-size: 0.875rem; color: var(--t-text-muted); }
  .panel { padding: 1.1rem 1.25rem 1.25rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); background: var(--t-surface); min-width: 0; color: var(--t-text); }
  .panel h3 { margin: 0 0 0.75rem; display: flex; align-items: center; gap: 0.4rem; font-size: 0.9375rem; font-weight: 500; }
</style>
