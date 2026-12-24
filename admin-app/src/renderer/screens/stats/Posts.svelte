<script lang="ts">
  // Stats > Posts: five rankings (Best, Weakest, Rising, Falling, No readers in 30 days), each with its rule in one line
  // under the tab. The server decides who sees what: a publisher gets only their own posts here. One request per tab
  // and range, none on a timer. Rising and Falling on All time ask nothing (no earlier period) and say so. A title
  // opens that post's own numbers (PostStats). A request that failed says so with Retry; the server's refusal has no Retry.
  import { me } from '../../lib/stores';
  import { siteCms, safe } from '../../lib/cms';
  import { waitFlag } from '../../lib/loading';
  import { reveal } from '../../lib/reveal';
  import { failedCard, eatDay, effectiveRangeLabel, clampedNote, sourceLabel, type Loaded } from '../../lib/stats';
  import type { StatsRange } from '../../lib/statsView';
  import { POST_TABS, postsRequest, emptyText, trendNote, compareLine, createPostsController, type PostSort } from '../../lib/statsPosts';
  import PostRankList from './PostRankList.svelte';
  import PostStats from './PostStats.svelte';
  import Loader from '../../ui/Loader.svelte';
  import Button from '../../ui/Button.svelte';
  import Info from './Info.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let { range, slug = null, onopen, onback }: { range: StatsRange; slug?: string | null; onopen: (slug: string) => void; onback: () => void } = $props();

  let sort = $state<PostSort>('best');
  let loaded = $state<Loaded | null>(null);
  let loading = $state(false);
  let today = $state(eatDay(Date.now()));
  const wait = waitFlag();
  const waitShown = wait.shown;
  $effect.pre(() => wait.set(loading));
  const ctl = createPostsController({ call: (route, args) => safe(() => cms.call(route as 'stats.posts', args as never)) as never, user: () => $me?.id });

  function load(s: PostSort, r: StatsRange) {
    today = eatDay(Date.now()); // read again at each load: a window left open over midnight keeps right ages
    return ctl.list(s, r, (st) => {
      loading = st.loading;
      loaded = st.loaded;
    });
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
  const rangeLine = $derived(effectiveRangeLabel(sort === 'none' ? 'month' : range, answer?.since, answer));
  const compare = $derived(compareLine(answer));
  const status = $derived(loading ? '' : answer ? `${rows.length} ${rows.length === 1 ? 'post' : 'posts'} in ${tab.label}.` : '');
  const clamp = $derived(clampedNote(answer));
  const note = $derived(trendNote(answer));
  const src = $derived(sourceLabel(typeof answer?.source === 'string' ? answer.source : 'counter'));

  // coming back from a post's numbers, focus returns to the row that was opened
  let lastOpened: string | null = null;
  const open = (s: string) => {
    lastOpened = s;
    onopen(s);
  };
  $effect(() => {
    if (slug || !lastOpened || !rows.length) return;
    const want = lastOpened;
    queueMicrotask(() => {
      const b = [...document.querySelectorAll<HTMLElement>('[data-testid="rank-row"]')].find((r) => r.dataset.slug === want)?.querySelector<HTMLElement>('button');
      if (b) {
        b.focus({ preventScroll: true });
        lastOpened = null;
      }
    });
  });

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
      <Info text={tab.rule} label="How {tab.label} is worked out" cls="" tipTestid="posts-rule" />
    </div>
    <p class="visually-hidden" role="status" aria-live="polite" data-testid="posts-status">{status}</p>

    <section id="posts-list" class="panel" role="tabpanel" aria-labelledby="posts-tab-{sort}" data-testid="posts-list" use:reveal>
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
        <p class="range-line">{rangeLine}<Info text={`Source: ${src}`} label="Where these numbers come from" cls="source" /></p>
        {#if clamp}<p class="range-line" data-testid="clamped-note">{clamp}</p>{/if}
        {#if (sort === 'rising' || sort === 'falling') && compare}<p class="range-line" data-testid="compare-line">{compare}</p>{/if}
        {#if note}<p class="range-line" data-testid="trend-note">{note}</p>{/if}
        {#if rows.length}
          <PostRankList {rows} sort={sort} {today} onopen={open} />
          {#if answer.truncated}<p class="range-line">Only the first posts are listed.</p>{/if}
        {:else}
          <p class="none" data-testid="posts-empty">{emptyText(sort, answer, range)}</p>
        {/if}
      {/if}
    </section>
  </div>
{/if}

<style>
  .posts { display: grid; gap: 0.75rem; min-width: 0; }
  .sub { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem; }
  .sub:focus { outline: none; }
  [role='tab'] {
    min-height: 2rem; padding: 0.25rem 0.7rem; font: inherit; font-size: 0.875rem; font-weight: 400; color: var(--t-text-muted);
    background: none; border: 1px solid transparent; border-radius: var(--radius-sm); cursor: pointer;
    transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
  }
  [role='tab']:hover { color: var(--t-text); background: var(--t-hover); }
  [role='tab'][aria-selected='true'] { color: var(--t-text); background: var(--t-selected); border-color: var(--t-hairline); }
  [role='tab']:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .panel { padding: 1rem 1.25rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); background: var(--t-surface); min-width: 0; color: var(--t-text); }
  .range-line { margin: 0 0 0.5rem; display: flex; align-items: center; gap: 0.4rem; font-size: 0.8125rem; color: var(--t-text-muted); }
  .none { margin: 0; font-size: 0.9375rem; color: var(--t-text-muted); }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
  @media (prefers-reduced-motion: reduce) { [role='tab'] { transition: none; } }
</style>
