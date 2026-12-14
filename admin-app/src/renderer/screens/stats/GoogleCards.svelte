<script lang="ts">
  // The Overview's "Google Search" group (growth plan, section 6: clicks, impressions, average position, top 10 words,
  // indexed articles). It is its own group under the counter's cards on purpose: a Search Console click is a click on a
  // Google result, not a visit, so none of these numbers sits in a "Views" or "Visitors" card or is added to one. Each
  // card names its source. Clicks, impressions and position come from the PAGES answer, the same totals the Google tab
  // shows on its Pages list (the Words list loses hidden rare words, so its totals are lower); only the Top 10 words
  // come from the Words answer. Not connected: one quiet line, no figure. Connected but nothing saved yet: one plain
  // sentence, no figure (never 0). Three requests per range, none on a timer (Google's figures change once a day).
  import { get } from 'svelte/store';
  import { me } from '../../lib/stores';
  import { cms, safe } from '../../lib/cms';
  import { createAnswerGuard } from '../../lib/freshAnswer';
  import { loadedOf, failedCard, NOT_COLLECTED, type Loaded } from '../../lib/stats';
  import { googleState, googleCards, googleTop, googleIndexed, googleNotes, googleOverviewIntro, GOOGLE_SOURCE, GOOGLE_NOT_CONNECTED, GOOGLE_EMPTY } from '../../lib/statsGoogle';
  import type { StatsRange } from '../../lib/statsView';
  import { formatNumber } from '../../lib/format';
  import Trunc from '../../ui/Trunc.svelte';
  import Button from '../../ui/Button.svelte';
  import Loader from '../../ui/Loader.svelte';

  let { range }: { range: StatsRange } = $props();

  let pages = $state<Loaded | null>(null);
  let words = $state<Loaded | null>(null);
  let indexing = $state<Loaded | null>(null);
  const pGuard = createAnswerGuard(() => get(me)?.id);
  const wGuard = createAnswerGuard(() => get(me)?.id);
  const iGuard = createAnswerGuard(() => get(me)?.id);

  async function loadPages(r: StatsRange) {
    const fresh = pGuard.begin();
    pages = null;
    const a = await safe(() => cms.call('stats.search', { range: r, by: 'page' }));
    if (fresh()) pages = loadedOf(a);
  }
  async function loadWords(r: StatsRange) {
    const fresh = wGuard.begin();
    words = null;
    const a = await safe(() => cms.call('stats.search', { range: r, by: 'query' }));
    if (fresh()) words = loadedOf(a);
  }
  async function loadIndexing() {
    const fresh = iGuard.begin();
    indexing = null;
    const a = await safe(() => cms.call('stats.indexing'));
    if (fresh()) indexing = loadedOf(a);
  }
  $effect(() => {
    void loadPages(range);
    void loadWords(range);
  });
  $effect(() => {
    void loadIndexing(); // the inspections do not depend on the range
  });

  const pSt = $derived(googleState(pages));
  const wSt = $derived(googleState(words));
  const pData = $derived(pages?.state === 'ok' ? pages.data : null);
  const pFail = $derived(failedCard(pages));
  const wFail = $derived(failedCard(words));
  const iFail = $derived(failedCard(indexing));
  const cards = $derived(pSt === 'ok' && pData ? googleCards(pData).filter((c) => c.id !== 'ctr') : []);
  const intro = $derived(pSt === 'ok' && pData ? googleOverviewIntro(pData) : '');
  const clamp = $derived(pSt === 'ok' && pData ? googleNotes(pData).clamp : null);
  const top = $derived(wSt === 'ok' && words?.state === 'ok' ? googleTop(words.data) : []);
  const idx = $derived(indexing?.state === 'ok' ? googleIndexed(indexing.data) : null);
  // when the pages answer says "not connected" nothing else is drawn
  const notConnected = $derived(pSt === 'not-connected');
  const empty = $derived(pSt === 'empty');
</script>

<section class="group" aria-labelledby="gk-title" data-testid="google-kpis">
  <h3 id="gk-title">Google Search</h3>
  {#if pages === null && words === null && indexing === null}
    <Loader label="Loading Google Search" inline size="sm" />
  {:else if notConnected}
    <p class="quiet" data-testid="google-kpis-off">{GOOGLE_NOT_CONNECTED.title} The owner sets it up on the server. <span class="source" data-source="search-console">Source: {GOOGLE_SOURCE}</span></p>
  {:else}
    {#if empty}
      <p class="quiet" data-testid="google-kpis-empty">{GOOGLE_EMPTY} <span class="source" data-source="search-console">Source: {GOOGLE_SOURCE}</span></p>
    {:else if intro}
      <p class="quiet" data-testid="google-kpis-intro">{intro}</p>
    {:else}
      <p class="quiet">Source: {GOOGLE_SOURCE}. These are separate from the counter's views above and are never added to them.</p>
    {/if}
    {#if clamp}<p class="quiet strong" data-testid="google-kpis-clamp">{clamp}</p>{/if}
    <div class="cards">
      {#if pages === null}
        <section class="card glass" aria-label="Clicks and impressions"><Loader label="Loading clicks and impressions" inline size="sm" /></section>
      {:else if pFail}
        <section class="card glass" aria-label="Clicks and impressions" data-testid="kpi-fail">
          <div class="fail" role={pFail.retry ? 'alert' : 'status'}>
            <p class="value none">{pFail.value}</p>
            {#if pFail.retry}<Button size="sm" icon="refresh-cw" onclick={() => loadPages(range)}>Retry</Button>{/if}
          </div>
          <p class="source" data-source="search-console">Source: {GOOGLE_SOURCE}</p>
        </section>
      {:else}
        {#each cards as c (c.id)}
          <section class="card glass" aria-labelledby="gk-{c.id}" data-testid="kpi-{c.id}">
            <h4 id="gk-{c.id}">{c.label}</h4>
            <p class="value" class:none={c.value === NOT_COLLECTED}>{c.value}</p>
            {#if c.note}<p class="note">{c.note}</p>{/if}
            <p class="source" data-source="search-console">Source: {c.source}</p>
          </section>
        {/each}
      {/if}

      <section class="card glass" aria-labelledby="gk-indexed" data-testid="kpi-indexed">
        <h4 id="gk-indexed">Indexed articles</h4>
        {#if indexing === null}
          <Loader label="Loading indexed articles" inline size="sm" />
        {:else if iFail}
          <div class="fail" role={iFail.retry ? 'alert' : 'status'}>
            <p class="value none">{iFail.value}</p>
            {#if iFail.retry}<Button size="sm" icon="refresh-cw" onclick={() => loadIndexing()}>Retry</Button>{/if}
          </div>
        {:else if idx}
          {#if idx.failed}
            <div class="fail" role="alert">
              <p class="value none">{idx.value}</p>
              <Button size="sm" icon="refresh-cw" onclick={() => loadIndexing()}>Retry</Button>
            </div>
          {:else}
            <p class="value" class:none={!/[0-9]/.test(idx.value)}>{idx.value}</p>
            {#if idx.note}<p class="note">{idx.note}</p>{/if}
          {/if}
        {/if}
        <p class="source" data-source="search-console">Source: {GOOGLE_SOURCE}</p>
      </section>

      {#if !empty}
        <section class="card glass top" aria-labelledby="gk-top" data-testid="kpi-top">
          <h4 id="gk-top">Top 10 words</h4>
          {#if words === null}
            <Loader label="Loading top words" inline size="sm" />
          {:else if wFail}
            <div class="fail" role={wFail.retry ? 'alert' : 'status'}>
              <p class="value none">{wFail.value}</p>
              {#if wFail.retry}<Button size="sm" icon="refresh-cw" onclick={() => loadWords(range)}>Retry</Button>{/if}
            </div>
          {:else if wSt === 'empty'}
            <p class="note">{GOOGLE_EMPTY}</p>
          {:else if top.length}
            <ol class="words">
              {#each top as w, i (`${i}-${w.key}`)}
                <li><span class="rank">{i + 1}</span><span class="w"><Trunc text={w.key} /></span><span class="n">{formatNumber(w.clicks)} {w.clicks === 1 ? 'click' : 'clicks'}</span></li>
              {/each}
            </ol>
          {:else}
            <p class="value none">{NOT_COLLECTED}</p>
          {/if}
          <p class="source" data-source="search-console">Source: {GOOGLE_SOURCE}. Words people typed into Google, ordered by clicks. Words Google keeps hidden are left out.</p>
        </section>
      {/if}
    </div>
  {/if}
</section>

<style>
  .group { display: grid; gap: 0.6rem; min-width: 0; }
  h3 { margin: 0; font-size: 1rem; font-weight: 700; color: var(--t-text); }
  .quiet { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .quiet.strong { font-weight: 600; color: var(--t-text); }
  /* four across on a wide screen (never a gap of one empty column), fewer as it narrows */
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(max(13rem, calc((100% - 3rem) / 4)), 1fr)); gap: 1rem; }
  .card { padding: 1.1rem 1.15rem 1rem; border-radius: var(--radius); min-width: 0; display: grid; align-content: start; gap: 0.3rem; color: var(--t-text); }
  .card.top { grid-column: 1 / -1; }
  h4 { margin: 0; font-size: 0.875rem; font-weight: 600; color: var(--t-text-muted); }
  .value { margin: 0; font-size: 1.75rem; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.15; }
  .value.none { font-size: 1rem; font-weight: 600; color: var(--t-text-muted); }
  .note, .source { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
  .words { margin: 0; padding: 0; list-style: none; display: grid; gap: 0.35rem; font-size: 0.875rem; }
  .words li { display: grid; grid-template-columns: 1.6rem minmax(0, 1fr) auto; gap: 0.5rem; align-items: baseline; }
  .rank { color: var(--t-text-muted); font-variant-numeric: tabular-nums; }
  .w { min-width: 0; }
  .n { font-variant-numeric: tabular-nums; white-space: nowrap; }
</style>
