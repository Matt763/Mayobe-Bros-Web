<script lang="ts">
  // Stats > Pages: the most read posts first, then the section bars (home, posts by category, results, past papers...). The
  // counter keeps the 500 most read pages of each day by name; the rest are grouped as "(other pages)" and are counted
  // in the section bars, not listed one by one. Only posts are listed by name (the counter's pages of other kinds are
  // in their section's bar).
  import PanelLoader from './PanelLoader.svelte';
  import CloudflareGroup from './CloudflareGroup.svelte';
  import DimBlock from './DimBlock.svelte';
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import BarList from '../../charts/BarList.svelte';
  import { failedCard, sourceLabel, clampedNote, type Loaded } from '../../lib/stats';
  import { postBars } from '../../lib/statsPanels';
  import type { StatsRange } from '../../lib/statsView';

  let { range }: { range: StatsRange } = $props();
  const posts = (l: Loaded | null | undefined) => (l?.state === 'ok' ? postBars(l.data) : null);
</script>

<div class="tab">
  <PanelLoader panel="pages" title="Pages" {range}>
    {#snippet children(s)}
      {@const p = posts(s.parts.posts)}
      {@const f = failedCard(s.parts.posts ?? null)}
      <section class="card glass" data-testid="pages-posts">
        {#if f}
          <h3 class="t">Most read posts</h3>
          <p class="none" role="status">{f.value}</p>
        {:else if p && s.parts.posts?.state === 'ok'}
          {#if clampedNote(s.parts.posts.data)}<p class="clamp" data-testid="part-clamp">{clampedNote(s.parts.posts.data)}</p>{/if}
          <ChartFrame title="Most read posts" source={sourceLabel(typeof s.parts.posts.data.source === 'string' ? s.parts.posts.data.source : 'counter')} note={p.estNote ?? undefined} about={['The ten most read posts. Weakest, rising and falling posts are on the Posts tab.']} table={p.table}>
            <BarList rows={p.bars} />
          </ChartFrame>
        {/if}
      </section>
      <DimBlock title="Sections of the site" loaded={s.parts.section} dim="section" {range}
        note={'"(other pages)" are the pages beyond the 500 most read of a day: they are not listed by name, but they are counted in the bar of their section.'} />
    {/snippet}
  </PanelLoader>
  <CloudflareGroup {range} dims={['page']} testid="cloudflare-pages" />
</div>

<style>
  .tab { display: grid; gap: 1.5rem; min-width: 0; }
  .card { padding: 1.1rem 1.25rem 1.25rem; border-radius: var(--radius); min-width: 0; color: var(--t-text); display: grid; gap: 0.6rem; }
  .clamp { margin: 0; font-size: 0.8125rem; font-weight: 500; }
  .t { margin: 0; font-size: 0.9375rem; font-weight: 500; }
  .none { margin: 0; font-size: 0.9375rem; font-weight: 400; color: var(--t-text-muted); }
</style>
