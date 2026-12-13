<script lang="ts">
  // The rows of one Posts ranking: title (opens the post's own numbers), its age, its views (counted; estimated said
  // apart), the change for Rising and Falling (absolute first), "Not enough data yet" under 20 views, and a 30-day
  // sparkline (a picture only; its text sits beside it). Presentational: the panel loads and passes the rows.
  import { rankRow, NOT_ENOUGH, type PostSort } from '../../lib/statsPosts';
  import Sparkline from '../../charts/Sparkline.svelte';
  import Trunc from '../../ui/Trunc.svelte';

  let { rows, sort, today, onopen }: { rows: unknown[]; sort: PostSort; today: string; onopen?: (slug: string) => void } = $props();
  const view = $derived(rows.map((r) => rankRow(r, sort, today)));
</script>

<ul class="rank" data-testid="rank-list">
  {#each view as r (r.slug)}
    <li class="row" data-testid="rank-row" data-slug={r.slug}>
      <div class="main">
        {#if onopen}
          <Trunc text={r.title} own>
            <button type="button" class="title" onclick={() => onopen?.(r.slug)} aria-label="Numbers for {r.title}">{r.title}</button>
          </Trunc>
        {:else}
          <span class="ttl"><Trunc text={r.title} /></span>
        {/if}
        <p class="meta">{r.age}</p>
      </div>
      <div class="figs">
        <p class="views">{r.views}</p>
        {#if r.change}
          <p class="change" data-testid="rank-change">{r.change.main}{#if r.change.pct}{' '}<span class="pct">({r.change.pct})</span>{/if}</p>
        {/if}
        {#if r.estimatedMark}<p class="est" data-testid="rank-estimated">estimated: some days are sampled</p>{/if}
        {#if r.estNote}<p class="est">{r.estNote}</p>{/if}
        {#if r.notEnough}<p class="few" data-testid="rank-few">{NOT_ENOUGH}</p>{/if}
      </div>
      {#if r.spark}
        <div class="spark" data-testid="rank-spark">
          <Sparkline points={r.spark.points} est={r.spark.est} width={110} height={28} />
          <span class="spark-text">{r.sparkText}</span>
        </div>
      {/if}
    </li>
  {/each}
</ul>

<style>
  .rank { list-style: none; margin: 0; padding: 0; display: grid; }
  .row { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1.2fr) auto; gap: 0.75rem 1rem; align-items: center; padding: 0.8rem 0; border-top: 1px solid var(--t-hairline); }
  .row:first-child { border-top: 0; }
  .main, .figs { min-width: 0; }
  .ttl { display: block; min-width: 0; font-weight: 600; color: var(--t-text); }
  .title { display: block; max-width: 100%; padding: 0; font: inherit; font-weight: 600; color: var(--t-text); text-align: left; background: none; border: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  button.title { cursor: pointer; text-decoration: underline; text-underline-offset: 3px; min-height: 2.75rem; }
  button.title:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; border-radius: 4px; }
  p { margin: 0; }
  .meta, .est, .spark-text { font-size: 0.8125rem; color: var(--t-text-muted); }
  .views { font-weight: 600; font-variant-numeric: tabular-nums; }
  .change { font-variant-numeric: tabular-nums; }
  .pct { color: var(--t-text-muted); }
  .few { font-size: 0.8125rem; font-weight: 600; color: var(--t-text-muted); }
  .spark { display: grid; justify-items: end; gap: 0.15rem; }
  .spark-text { max-width: 14rem; text-align: right; }
  @media (max-width: 760px) { .row { grid-template-columns: minmax(0, 1fr); } .spark { justify-items: start; } .spark-text { text-align: left; } }
</style>
