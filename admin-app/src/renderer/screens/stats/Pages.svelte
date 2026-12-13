<script lang="ts">
  // Stats > Pages: section bars first (home, posts by category, results, past papers...), then the most read posts. The
  // counter keeps the 500 most read pages of each day by name; the rest are grouped as "(other pages)" and are counted
  // in the section bars, not listed one by one. Only posts are listed by name (the counter's pages of other kinds are
  // in their section's bar).
  import PanelLoader from './PanelLoader.svelte';
  import DimBlock from './DimBlock.svelte';
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import BarList from '../../charts/BarList.svelte';
  import { failedCard, sourceLabel, clampedNote, type Loaded } from '../../lib/stats';
  import { postBars, DAYS_FOOTER } from '../../lib/statsPanels';
  import type { StatsRange } from '../../lib/statsView';

  let { range }: { range: StatsRange } = $props();
  const posts = (l: Loaded | null | undefined) => (l?.state === 'ok' ? postBars(l.data) : null);
</script>

<PanelLoader panel="pages" title="Pages" {range}>
  {#snippet children(s)}
    <DimBlock title="Sections of the site" loaded={s.parts.section} dim="section" {range}
      note={'"(other pages)" are the pages beyond the 500 most read of a day: they are not listed by name, but they are counted in the bar of their section.'} />
    {@const p = posts(s.parts.posts)}
    {@const f = failedCard(s.parts.posts ?? null)}
    <section class="card glass" data-testid="pages-posts">
      {#if f}
        <h3 class="t">Most read posts</h3>
        <p class="none" role="status">{f.value}</p>
      {:else if p && s.parts.posts?.state === 'ok'}
        {#if clampedNote(s.parts.posts.data)}<p class="clamp" data-testid="part-clamp">{clampedNote(s.parts.posts.data)}</p>{/if}
        <ChartFrame title="Most read posts" source={sourceLabel(typeof s.parts.posts.data.source === 'string' ? s.parts.posts.data.source : 'counter')} note={p.estNote ?? undefined} footer={DAYS_FOOTER} table={p.table}>
          <BarList rows={p.bars} />
        </ChartFrame>
        <p class="note">The ten most read posts. Rankings with weakest, rising and falling posts are on the Posts tab.</p>
      {/if}
    </section>
  {/snippet}
</PanelLoader>

<style>
  .card { padding: 1.25rem; border-radius: var(--radius); min-width: 0; color: var(--t-text); display: grid; gap: 0.6rem; }
  .clamp { margin: 0; font-size: 0.8125rem; font-weight: 600; }
  .t { margin: 0; font-size: 1rem; font-weight: 700; }
  .none { margin: 0; font-size: 0.9375rem; font-weight: 600; color: var(--t-text-muted); }
  .note { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
</style>
