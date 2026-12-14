<script lang="ts">
  // Stats (spec 9): the page header, the date range and the tab strip. A tab shows only when its panel exists and the
  // server gives this person that data (lib/statsView.ts tabsFor: a publisher gets Posts only). Until a panel exists
  // the page says so in one plain line; it never shows a number it did not get from the server. The range and the
  // tab are remembered on this computer per person (mb-admin-stats-view-<userId>). Owner and admin also get a "Now"
  // pill before the ranges: it opens Real time (a publisher never sees it, nor the Overview and Real time tabs).
  import { tick } from 'svelte';
  import { me, statsPostRequest } from '../../lib/stores';
  import { RANGE_CHOICES, tabsFor, readView, writeView, type StatsRange, type StatsTab, type StatsView } from '../../lib/statsView';
  import { reveal } from '../../lib/reveal';
  import { sinceLabel } from '../../lib/stats';
  import PageHeader from '../../ui/PageHeader.svelte';
  import Overview from './Overview.svelte';
  import Realtime from './Realtime.svelte';
  import PostsPanel from './Posts.svelte';
  import Pages from './Pages.svelte';
  import Sources from './Sources.svelte';
  import Audience from './Audience.svelte';
  import Engagement from './Engagement.svelte';
  import SearchTerms from './SearchTerms.svelte';
  import Search from './Search.svelte';
  import Speed from './Speed.svelte';
  import NotFound from './NotFound.svelte';
  import DataQuality from './DataQuality.svelte';

  const tabs = $derived(tabsFor($me?.role));
  const isPublisher = $derived($me?.role === 'publisher');

  const userId = $derived($me?.id ?? null);
  const hasNow = $derived(tabs.some((t) => t.id === 'realtime'));

  let view = $state<StatsView>({ range: 'week', tab: null });
  $effect.pre(() => {
    view = readView(undefined, tabs, userId);
  });
  /** The first counted day (from the Overview answer), for the All time pill. */
  let since = $state<string | null>(null);

  /** The post whose own numbers are open on the Posts tab (null: the rankings). */
  let openSlug = $state<string | null>(null);
  // the Posts screen's "Stats" action: open that post's numbers on the Posts tab, once
  $effect(() => {
    const s = $statsPostRequest;
    if (!s) return;
    statsPostRequest.set(null);
    if (tabs.some((t) => t.id === 'posts')) {
      openSlug = s;
      setTab('posts');
    }
  });

  function setRange(range: StatsRange) {
    // a range belongs to Overview: from Real time a range pill goes back to it
    view = { range, tab: view.tab === 'realtime' && tabs.some((t) => t.id === 'overview') ? 'overview' : view.tab };
    writeView(view, undefined, userId);
  }
  function setTab(tab: StatsTab) {
    view = { ...view, tab };
    if (tab !== 'posts') openSlug = null;
    writeView(view, undefined, userId);
  }

  // the tab strip's keys (WAI-ARIA tabs pattern): Left/Right move and choose, Home/End go to the ends
  let strip = $state<HTMLElement | null>(null);
  async function onTabKey(e: KeyboardEvent) {
    const i = tabs.findIndex((t) => t.id === view.tab);
    const n = tabs.length;
    const next = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (next < 0 || !n) return;
    e.preventDefault();
    setTab(tabs[next].id);
    await tick();
    strip?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }
</script>

<div class="stats" data-testid="stats">
  <PageHeader eyebrow="Insight" title="Stats" subtitle={isPublisher ? 'How your own posts are read.' : 'How the site is read, from its own counter.'}>
    {#snippet actions()}
      <div class="ranges" role="group" aria-label="Date range" data-testid="stats-range">
        {#if hasNow}
          <button type="button" class="seg now" aria-pressed={view.tab === 'realtime'} onclick={() => setTab('realtime')}>Now</button>
        {/if}
        {#each RANGE_CHOICES as r (r.id)}
          <button type="button" class="seg" aria-pressed={view.tab !== 'realtime' && view.range === r.id} onclick={() => setRange(r.id)}>
            {r.label}{#if r.id === 'all' && sinceLabel(since)}{' '}<span class="since">{sinceLabel(since)}</span>{/if}
          </button>
        {/each}
      </div>
    {/snippet}
  </PageHeader>

  {#if tabs.length}
    <!-- tabindex -1: the strip itself is not a Tab stop (the chosen tab is); it only takes the arrow keys -->
    <div class="tabs" role="tablist" aria-label="Stats" tabindex="-1" bind:this={strip} onkeydown={onTabKey} data-testid="stats-tabs">
      {#each tabs as t (t.id)}
        <button type="button" role="tab" id="stats-tab-{t.id}" aria-selected={view.tab === t.id} aria-controls="stats-panel"
          tabindex={view.tab === t.id ? 0 : -1} onclick={() => setTab(t.id)}>{t.label}</button>
      {/each}
    </div>
    <!-- a new tab or a new person: the panel is made again (its timers and requests end with the old one) -->
    {#key `${view.tab}:${userId}`}
      <div id="stats-panel" class="stats-panel" role="tabpanel" tabindex="0" aria-labelledby="stats-tab-{view.tab}" use:reveal>
        {#if view.tab === 'overview'}
          <Overview range={view.range} onsince={(s) => (since = s)} />
        {:else if view.tab === 'realtime'}
          <Realtime />
        {:else if view.tab === 'posts'}
          <PostsPanel range={view.range} slug={openSlug} onopen={(s) => (openSlug = s)} onback={() => (openSlug = null)} />
        {:else if view.tab === 'pages'}
          <Pages range={view.range} />
        {:else if view.tab === 'sources'}
          <Sources range={view.range} />
        {:else if view.tab === 'audience'}
          <Audience range={view.range} />
        {:else if view.tab === 'engagement'}
          <Engagement range={view.range} />
        {:else if view.tab === 'google'}
          <Search range={view.range} />
        {:else if view.tab === 'speed'}
          <Speed range={view.range} />
        {:else if view.tab === 'search'}
          <SearchTerms range={view.range} />
        {:else if view.tab === 'notfound'}
          <NotFound range={view.range} />
        {:else if view.tab === 'quality'}
          <DataQuality range={view.range} />
        {/if}
      </div>
    {/key}
  {:else}
    <section class="card empty" aria-labelledby="stats-empty" use:reveal data-testid="stats-empty">
      <h2 id="stats-empty">The charts are being added.</h2>
      <p class="muted">{isPublisher ? 'The numbers for your posts appear here once their panel is ready.' : 'Each panel appears here once it is ready.'}</p>
    </section>
  {/if}
</div>

<style>
  .ranges { display: inline-flex; flex-wrap: wrap; gap: 0.25rem; padding: 0.2rem; border: 1px solid var(--t-border); border-radius: 999px; }
  .seg { padding: 0.3rem 0.8rem; font: inherit; font-size: 0.875rem; font-weight: 600; color: var(--t-text-muted); background: none; border: 0; border-radius: 999px; cursor: pointer; }
  .seg[aria-pressed='true'] { color: var(--t-text); background: var(--t-surface-strong); }
  .since { font-weight: 500; font-size: 0.8125rem; }
  .seg:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .tabs { display: flex; flex-wrap: wrap; gap: 0.15rem; margin-bottom: 1.25rem; border-bottom: 1px solid var(--t-hairline); }
  .tabs:focus { outline: none; }
  .stats-panel { min-width: 0; }
  .stats-panel:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 4px; border-radius: 4px; }
  [role='tab'] {
    padding: 0.55rem 0.7rem; font: inherit; font-size: 0.9rem; font-weight: 600; color: var(--t-text-muted); background: none; border: 0;
    border-bottom: 2px solid transparent; margin-bottom: -1px; cursor: pointer;
  }
  [role='tab'][aria-selected='true'] { color: var(--t-text); border-bottom-color: var(--t-accent); }
  [role='tab']:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .empty h2 { margin: 0 0 0.35rem; font-size: 1.05rem; }
  .empty p { margin: 0; }
</style>
