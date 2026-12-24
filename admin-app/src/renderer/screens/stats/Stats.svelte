<script lang="ts">
  // Stats (spec 9): the title, the date range and the tab strip. A tab shows only when its panel exists and the
  // server gives this person that data (lib/statsView.ts tabsFor: a publisher gets Posts only). The range and the
  // tab are remembered on this computer per person (mb-admin-stats-view-<userId>). Owner and admin also get a "Now"
  // pill before the ranges: it opens Real time (a publisher never sees it, nor the Overview and Real time tabs).
  // The tab strip is ONE row: the tabs that do not fit are kept under "More" (each is still a tab; the More button
  // shows the name of the open tab while it is one of them). The screen prints its day convention once, at its foot.
  import { tick } from 'svelte';
  import { me, statsPostRequest } from '../../lib/stores';
  import { RANGE_CHOICES, tabsFor, readView, writeView, type StatsRange, type StatsTab, type StatsView } from '../../lib/statsView';
  import { reveal } from '../../lib/reveal';
  import { sinceLabel } from '../../lib/stats';
  import { DAYS_FOOTER } from '../../lib/statsPanels';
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

  // ---- one row: measure every tab once (all shown, hidden from view), then keep what fits and put the rest under More
  const GAP = 2;
  const MORE_W = 104;
  let boxW = $state(0);
  let stripEl = $state<HTMLElement | null>(null);
  let widths = $state<number[]>([]);
  let moreOpen = $state(false);
  $effect.pre(() => {
    void tabs.length;
    widths = [];
  });
  $effect(() => {
    if (!stripEl || !tabs.length || widths.length === tabs.length) return;
    const els = stripEl.querySelectorAll<HTMLElement>('[data-tabbtn]');
    if (els.length === tabs.length) widths = Array.from(els, (e) => e.getBoundingClientRect().width);
  });
  const measured = $derived(widths.length === tabs.length && tabs.length > 0 && boxW > 0);
  const keep = $derived.by(() => {
    const n = tabs.length;
    if (!measured) return n;
    const total = widths.reduce((a, b) => a + b, 0) + GAP * (n - 1);
    if (total <= boxW) return n;
    let sum = 0;
    let k = 0;
    for (; k < n; k++) {
      const next = sum + widths[k] + (k ? GAP : 0);
      if (next + GAP + MORE_W > boxW) break;
      sum = next;
    }
    return Math.max(1, k);
  });
  const shownTabs = $derived(tabs.slice(0, keep));
  const moreTabs = $derived(tabs.slice(keep));
  const activeMore = $derived(moreTabs.find((t) => t.id === view.tab) ?? null);
  const labelledBy = $derived(activeMore ? 'stats-tab-more' : `stats-tab-${view.tab}`);

  // the tab strip's keys (WAI-ARIA tabs pattern): Left/Right move and choose, Home/End go to the ends
  let moreBtn = $state<HTMLElement | null>(null);
  async function focusSelected() {
    await tick();
    const sel = stripEl?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    (sel ?? moreBtn)?.focus();
  }
  async function onTabKey(e: KeyboardEvent) {
    if ((e.target as HTMLElement).closest('.pop')) return;
    const i = tabs.findIndex((t) => t.id === view.tab);
    const n = tabs.length;
    const next = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (next < 0 || !n) return;
    e.preventDefault();
    moreOpen = false;
    setTab(tabs[next].id);
    await focusSelected();
  }
  async function pickMore(id: StatsTab) {
    moreOpen = false;
    setTab(id);
    await focusSelected();
  }
  async function toggleMore() {
    moreOpen = !moreOpen;
    if (moreOpen) {
      await tick();
      (stripEl?.querySelector<HTMLElement>('.pop [role="tab"][aria-selected="true"]') ?? stripEl?.querySelector<HTMLElement>('.pop [role="tab"]'))?.focus();
    }
  }
  function onPopKey(e: KeyboardEvent) {
    const items = Array.from(stripEl?.querySelectorAll<HTMLElement>('.pop [role="tab"]') ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      moreOpen = false;
      moreBtn?.focus();
      return;
    }
    const next = e.key === 'ArrowDown' ? (i + 1) % items.length : e.key === 'ArrowUp' ? (i - 1 + items.length) % items.length : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    items[next]?.focus();
  }
  function onMoreBtnKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' && !moreOpen) {
      e.preventDefault();
      void toggleMore();
    }
  }
  function leaveMore(e: FocusEvent) {
    const to = e.relatedTarget as Node | null;
    if (moreOpen && !(to && (e.currentTarget as HTMLElement).contains(to))) moreOpen = false;
  }
  $effect(() => {
    if (!moreOpen) return;
    const off = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.more')) moreOpen = false;
    };
    document.addEventListener('pointerdown', off);
    return () => document.removeEventListener('pointerdown', off);
  });

  // the day convention of each screen, printed once at its foot (a chart that differs says so in its own "i")
  const FOOT: Partial<Record<StatsTab, string>> = {
    google: "Days: Pacific time (Google's days)",
    speed: 'Days: UTC, as Cloudflare counts them',
    realtime: '',
    quality: '',
  };
  const foot = $derived(view.tab ? (view.tab in FOOT ? FOOT[view.tab] : DAYS_FOOTER) : '');
</script>

<div class="stats" data-testid="stats">
  <header class="top">
    <h1 tabindex="-1">Stats</h1>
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
  </header>

  {#if tabs.length}
    <div class="tabbar" bind:clientWidth={boxW}>
      <!-- tabindex -1: the strip itself is not a Tab stop (the chosen tab is); it only takes the arrow keys -->
      <div class="tabs" class:wait={!measured && tabs.length > 1} role="tablist" aria-label="Stats" tabindex="-1" bind:this={stripEl} onkeydown={onTabKey} data-testid="stats-tabs">
        {#each shownTabs as t (t.id)}
          <button type="button" role="tab" id="stats-tab-{t.id}" data-tabbtn aria-selected={view.tab === t.id} aria-controls="stats-panel"
            tabindex={view.tab === t.id ? 0 : -1} onclick={() => setTab(t.id)}>{t.label}</button>
        {/each}
        {#if moreTabs.length}
          <div class="more" role="presentation" onfocusout={leaveMore}>
            <button type="button" class="more-btn" id="stats-tab-more" bind:this={moreBtn} aria-haspopup="true" aria-expanded={moreOpen} aria-controls="stats-more"
              data-selected={!!activeMore} onclick={toggleMore} onkeydown={onMoreBtnKey} data-testid="stats-more">
              {activeMore ? activeMore.label : 'More'}
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
            {#if moreOpen}
              <div class="pop" id="stats-more" role="presentation" onkeydown={onPopKey}>
                {#each moreTabs as t (t.id)}
                  <button type="button" role="tab" id="stats-tab-{t.id}" data-tabbtn aria-selected={view.tab === t.id} aria-controls="stats-panel"
                    tabindex={-1} onclick={() => pickMore(t.id)}>{t.label}</button>
                {/each}
              </div>
            {/if}
          </div>
        {/if}
      </div>
    </div>
    <!-- a new tab or a new person: the panel is made again (its timers and requests end with the old one) -->
    {#key `${view.tab}:${userId}`}
      <div id="stats-panel" class="stats-panel" role="tabpanel" tabindex="0" aria-labelledby={labelledBy} use:reveal>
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
    {#if foot}<p class="days-foot" data-testid="stats-days">{foot}</p>{/if}
  {:else}
    <section class="card empty" aria-labelledby="stats-empty" use:reveal data-testid="stats-empty">
      <h2 id="stats-empty">The charts are being added.</h2>
      <p class="muted">{isPublisher ? 'The numbers for your posts appear here once their panel is ready.' : 'Each panel appears here once it is ready.'}</p>
    </section>
  {/if}
</div>

<style>
  .stats { min-width: 0; }
  .top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem 1.5rem; margin-bottom: 1rem; }
  h1 { margin: 0; font-size: 1.5rem; font-weight: 500; line-height: 1.2; }
  h1:focus { outline: none; }
  .ranges { display: inline-flex; flex-wrap: wrap; gap: 2px; padding: 2px; border: 1px solid var(--t-hairline); border-radius: 10px; }
  .seg {
    min-height: 2rem; padding: 0.25rem 0.75rem; font: inherit; font-size: 0.875rem; font-weight: 400; color: var(--t-text-muted); background: none; border: 0;
    border-radius: var(--radius-sm); cursor: pointer; transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
  }
  .seg:hover { color: var(--t-text); background: var(--t-hover); }
  .seg[aria-pressed='true'] { color: var(--t-text); background: var(--t-selected); }
  .since { font-size: 0.8125rem; color: var(--t-text-muted); }
  .seg:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .tabbar { min-width: 0; margin-bottom: 1.25rem; border-bottom: 1px solid var(--t-hairline); }
  .tabs { position: relative; display: flex; flex-wrap: nowrap; gap: 2px; min-width: 0; }
  .tabs.wait { overflow: hidden; visibility: hidden; }
  .tabs:focus { outline: none; }
  .stats-panel { min-width: 0; display: grid; gap: 1rem; }
  .stats-panel:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 4px; border-radius: 4px; }
  [role='tab'], .more-btn {
    flex: none; white-space: nowrap; padding: 0.55rem 0.55rem; font: inherit; font-size: 0.875rem; font-weight: 400; color: var(--t-text-muted); background: none;
    border: 0; border-bottom: 2px solid transparent; margin-bottom: -1px; cursor: pointer; transition: color var(--dur-fast) var(--ease);
  }
  [role='tab']:hover, .more-btn:hover { color: var(--t-text); }
  [role='tab'][aria-selected='true'], .more-btn[data-selected='true'] { color: var(--t-text); border-bottom-color: var(--t-accent); }
  [role='tab']:focus-visible, .more-btn:focus-visible { outline: 2px solid var(--t-focus); outline-offset: -2px; }
  .more { position: relative; margin-left: auto; flex: none; }
  .more-btn { display: inline-flex; align-items: center; gap: 0.35rem; }
  .pop {
    position: absolute; z-index: 20; top: 100%; right: 0; min-width: 12rem; padding: 0.3rem; display: grid; gap: 1px; margin-top: 2px;
    background: var(--t-surface-strong); border: 1px solid var(--t-border); border-radius: 10px; box-shadow: var(--t-shadow-lg);
  }
  .pop [role='tab'] { text-align: left; padding: 0.5rem 0.7rem; margin: 0; border: 0; border-radius: 6px; }
  .pop [role='tab']:hover { background: var(--t-hover); }
  .pop [role='tab'][aria-selected='true'] { background: var(--t-selected); }
  .pop [role='tab']:focus-visible { outline-offset: -2px; }
  .days-foot { margin: 1.25rem 0 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .empty h2 { margin: 0 0 0.35rem; font-size: 1.05rem; }
  .empty p { margin: 0; }
  @media (prefers-reduced-motion: reduce) { .seg, [role='tab'], .more-btn { transition: none; } }
</style>
