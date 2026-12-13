<script lang="ts">
  // Stats > Posts: five rankings (Best, Weakest, Rising, Falling, No readers in 30 days), each with its rule in one line
  // under the tab. The server decides who sees what: a publisher gets only their own posts here. One request per tab
  // and range, none on a timer. Rising and Falling on All time ask nothing (no earlier period) and say so. A title
  // opens that post's own numbers (PostStats). A request that failed says so with Retry; the server's refusal has no Retry.
  import { get } from 'svelte/store';
  import { me } from '../../lib/stores';
  import { cms, safe } from '../../lib/cms';
  import { createAnswerGuard } from '../../lib/freshAnswer';
  import { waitFlag } from '../../lib/loading';
  import { reveal } from '../../lib/reveal';
  import { loadedOf, failedCard, eatDay, effectiveRangeLabel, clampedNote, sourceLabel, type Loaded } from '../../lib/stats';
  import type { StatsRange } from '../../lib/statsView';
  import { POST_TABS, postsRequest, emptyText, trendNote, type PostSort } from '../../lib/statsPosts';
  import PostRankList from './PostRankList.svelte';
  import PostStats from './PostStats.svelte';
  import Loader from '../../ui/Loader.svelte';
  import Button from '../../ui/Button.svelte';

  let { range, slug = null, onopen, onback }: { range: StatsRange; slug?: string | null; onopen: (slug: string) => void; onback: () => void } = $props();

  let sort = $state<PostSort>('best');
  let loaded = $state<Loaded | null>(null);
  let loading = $state(false);
  const today = eatDay(Date.now());
  const guard = createAnswerGuard(() => get(me)?.id);
  const wait = waitFlag();
  const waitShown = wait.shown;
  $effect.pre(() => wait.set(loading));

  async function load(s: PostSort, r: StatsRange) {
    const fresh = guard.begin();
    loaded = null;
    const q = postsRequest(s, r);
    if (!q) {
      loading = false;
      return;
    }
    loading = true;
    const a = await safe(() => cms.call('stats.posts', q));
    if (!fresh()) return;
    loading = false;
    loaded = loadedOf(a);
  }
  $effect(() => {
    if (slug) return; // a post's own view is open: nothing to load for the list
    void load(sort, range);
  });

  const tab = $derived(POST_TABS.find((t) => t.id === sort)!);
  const answer = $derived(loaded?.state === 'ok' ? loaded.data : null);
  const rows = $derived((Array.isArray(answer?.rows) ? answer!.rows : []) as unknown[]);
  const fail = $derived(failedCard(loaded));
  const asked = $derived(postsRequest(sort, range));
  const rangeLine = $derived(sort === 'none' ? 'Last 30 days' : effectiveRangeLabel(range, answer?.since, answer));
  const clamp = $derived(clampedNote(answer));
  const note = $derived(trendNote(answer));
  const src = $derived(sourceLabel(typeof answer?.source === 'string' ? answer.source : 'counter'));

  function onTabKey(e: KeyboardEvent) {
    const i = POST_TABS.findIndex((t) => t.id === sort);
    const n = POST_TABS.length;
    const next = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    sort = POST_TABS[next].id;
    queueMicrotask(() => document.querySelector<HTMLElement>('[data-posts-tabs] [role="tab"][aria-selected="true"]')?.focus());
  }
</script>

{#if slug}
  <PostStats {slug} {onback} />
{:else}
  <div class="posts" data-testid="stats-posts">
    <div class="sub" role="tablist" aria-label="Post rankings" tabindex="-1" data-posts-tabs onkeydown={onTabKey}>
      {#each POST_TABS as t (t.id)}
        <button type="button" role="tab" id="posts-tab-{t.id}" aria-selected={sort === t.id} aria-controls="posts-list"
          tabindex={sort === t.id ? 0 : -1} onclick={() => (sort = t.id)}>{t.label}</button>
      {/each}
    </div>
    <p class="rule" data-testid="posts-rule">{tab.rule}</p>

    <section id="posts-list" class="card glass" role="tabpanel" aria-labelledby="posts-tab-{sort}" data-testid="posts-list" use:reveal>
      {#if loading || $waitShown}
        <Loader label="Loading posts" shown={$waitShown} size="lg" />
      {:else if fail}
        <div class="fail" role={fail.retry ? 'alert' : 'status'} data-testid="posts-fail">
          <p class="none">{fail.value}</p>
          {#if fail.retry}<Button size="sm" icon="refresh-cw" onclick={() => load(sort, range)}>Retry</Button>{/if}
        </div>
      {:else if !asked}
        <p class="none" data-testid="posts-empty">{emptyText(sort, null, range)}</p>
      {:else if answer}
        <p class="range-line">{rangeLine}. Days in Dar es Salaam time.</p>
        {#if clamp}<p class="range-line" data-testid="clamped-note">{clamp}</p>{/if}
        {#if note}<p class="range-line" data-testid="trend-note">{note}</p>{/if}
        {#if rows.length}
          <PostRankList {rows} sort={sort} {today} onopen={onopen} />
          {#if answer.truncated}<p class="range-line">Only the first posts are listed.</p>{/if}
        {:else}
          <p class="none" data-testid="posts-empty">{emptyText(sort, answer, range)}</p>
        {/if}
        <p class="source" data-source={answer.source ?? 'counter'}>Source: {src}</p>
      {/if}
    </section>
  </div>
{/if}

<style>
  .posts { display: grid; gap: 0.75rem; min-width: 0; }
  .sub { display: flex; flex-wrap: wrap; gap: 0.35rem; }
  .sub:focus { outline: none; }
  [role='tab'] {
    min-height: 2.75rem; padding: 0.4rem 0.85rem; font: inherit; font-size: 0.875rem; font-weight: 600; color: var(--t-text-muted);
    background: none; border: 1px solid var(--t-border); border-radius: 999px; cursor: pointer;
  }
  [role='tab'][aria-selected='true'] { color: var(--t-text); background: var(--t-surface-strong); border-color: var(--t-text); }
  [role='tab']:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .rule { margin: 0; font-size: 0.875rem; color: var(--t-text-muted); }
  .card { padding: 1rem 1.25rem; border-radius: var(--radius); min-width: 0; color: var(--t-text); }
  .range-line, .source { margin: 0 0 0.5rem; font-size: 0.8125rem; color: var(--t-text-muted); }
  .source { margin: 0.5rem 0 0; }
  .none { margin: 0; font-size: 0.9375rem; font-weight: 600; color: var(--t-text-muted); }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
</style>
