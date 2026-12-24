<script lang="ts">
  // The Overview's "Google Search" group (clicks, impressions, average position, indexed articles, the top 10 words). It is
  // its own group under the counter's figures on purpose: a Search Console click is a click on a Google result, not a
  // visit, so none of these numbers sits in a "Views" or "Visitors" figure or is added to one. The source and the caveats
  // live in the "i" next to the group title and each figure (text kept in the page). Clicks, impressions and position
  // come from the PAGES answer, the same totals the Google tab shows on its Pages list (the Words list loses hidden rare
  // words, so its totals are lower); only the Top 10 words come from the Words answer. Not connected: one quiet line, no
  // figure. Connected but nothing saved yet: one plain sentence, no figure (never 0). Three requests per range, none on a
  // timer (Google's figures change once a day).
  import { get } from 'svelte/store';
  import { me } from '../../lib/stores';
  import { siteCms, safe } from '../../lib/cms';
  import { createAnswerGuard } from '../../lib/freshAnswer';
  import { loadedOf, failedCard, NOT_COLLECTED, type Loaded } from '../../lib/stats';
  import { googleState, googleCards, googleTop, googleIndexed, googleNotes, googleOverviewIntro, GOOGLE_SOURCE, GOOGLE_NOT_CONNECTED, GOOGLE_EMPTY } from '../../lib/statsGoogle';
  import type { StatsRange } from '../../lib/statsView';
  import { formatNumber } from '../../lib/format';
  import Trunc from '../../ui/Trunc.svelte';
  import Button from '../../ui/Button.svelte';
  import Loader from '../../ui/Loader.svelte';
  import Figure from './Figure.svelte';
  import StatStrip from './StatStrip.svelte';
  import Info from './Info.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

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
  const topMax = $derived(top.reduce((m, w) => Math.max(m, w.clicks), 0));
  const idx = $derived(indexing?.state === 'ok' ? googleIndexed(indexing.data) : null);
  // when the pages answer says "not connected" nothing else is drawn
  const notConnected = $derived(pSt === 'not-connected');
  const empty = $derived(pSt === 'empty');
  const groupTip = $derived(intro || `Source: ${GOOGLE_SOURCE}. These are separate from the counter's views above and are never added to them.`);
</script>

{#snippet failure(f: { value: string; retry: boolean }, retry: () => void, testid?: string)}
  <div class="fail" role={f.retry ? 'alert' : 'status'} data-testid={testid}>
    <p class="none">{f.value}</p>
    {#if f.retry}<Button size="sm" icon="refresh-cw" onclick={retry}>Retry</Button>{/if}
  </div>
{/snippet}

<section class="group" aria-labelledby="gk-title" data-testid="google-kpis">
  <h3 id="gk-title"><span>Google Search</span><Info text={groupTip} cls="source" label="About Google Search" tipTestid="google-kpis-intro" /></h3>
  {#if pages === null && words === null && indexing === null}
    <Loader label="Loading Google Search" inline size="sm" />
  {:else if notConnected}
    <p class="quiet" data-testid="google-kpis-off">{GOOGLE_NOT_CONNECTED.title} The owner sets it up on the server.</p>
  {:else}
    {#if empty}
      <p class="quiet" data-testid="google-kpis-empty">{GOOGLE_EMPTY}</p>
    {/if}
    {#if clamp}<p class="quiet strong" data-testid="google-kpis-clamp">{clamp}</p>{/if}
    <StatStrip cols={4} testid="google-figures">
      {#if pages === null}
        <section class="load" aria-label="Clicks and impressions"><Loader label="Loading clicks and impressions" inline size="sm" /></section>
      {:else if pFail}
        <section class="load" aria-label="Clicks and impressions" data-testid="kpi-fail">
          {@render failure(pFail, () => loadPages(range))}
        </section>
      {:else}
        {#each cards as c (c.id)}
          <Figure label={c.label} value={c.value} none={c.value === NOT_COLLECTED} tip={[`Source: ${c.source}`, ...(c.note ? [c.note] : [])]} testid="kpi-{c.id}" />
        {/each}
      {/if}

      <Figure label="Indexed articles" value={idx && !idx.failed && !iFail ? idx.value : ''} none={!!idx && !/[0-9]/.test(idx.value)} tip={[`Source: ${GOOGLE_SOURCE}`, ...(idx?.note ? [idx.note] : [])]} testid="kpi-indexed">
        {#if indexing === null}
          <Loader label="Loading indexed articles" inline size="sm" />
        {:else if iFail}
          {@render failure(iFail, () => loadIndexing())}
        {:else if idx?.failed}
          {@render failure({ value: idx.value, retry: true }, () => loadIndexing())}
        {/if}
      </Figure>
    </StatStrip>

    {#if !empty}
      <section class="panel top" aria-labelledby="gk-top" data-testid="kpi-top">
        <h4 id="gk-top"><span>Top 10 words</span><Info text={[`Source: ${GOOGLE_SOURCE}`, 'Words people typed into Google, ordered by clicks. Words Google keeps hidden are left out.']} cls="source" label="About the top words" /></h4>
        {#if words === null}
          <Loader label="Loading top words" inline size="sm" />
        {:else if wFail}
          {@render failure(wFail, () => loadWords(range))}
        {:else if wSt === 'empty'}
          <p class="quiet">{GOOGLE_EMPTY}</p>
        {:else if top.length}
          <ol class="words">
            {#each top as w, i (`${i}-${w.key}`)}
              <li style:--share="{topMax > 0 ? Math.round((w.clicks / topMax) * 100) : 0}%"><span class="rank">{i + 1}</span><span class="w"><Trunc text={w.key} /></span><span class="n">{formatNumber(w.clicks)} {w.clicks === 1 ? 'click' : 'clicks'}</span><span class="track" aria-hidden="true"><span class="bar"></span></span></li>
            {/each}
          </ol>
        {:else}
          <p class="none">{NOT_COLLECTED}</p>
        {/if}
      </section>
    {/if}
  {/if}
</section>

<style>
  .group { display: grid; gap: 0.75rem; min-width: 0; container-type: inline-size; }
  h3 { margin: 0; display: flex; align-items: center; gap: 0.4rem; font-size: 0.9375rem; font-weight: 500; color: var(--t-text); }
  h4 { margin: 0 0 0.6rem; display: flex; align-items: center; gap: 0.4rem; font-size: 0.9375rem; font-weight: 500; color: var(--t-text); }
  .quiet { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .quiet.strong { font-weight: 500; color: var(--t-text); }
  .load { padding: 1rem 1.1rem; background: var(--t-surface); grid-column: 1 / -1; }
  .panel { padding: 1.1rem 1.25rem 1.25rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); background: var(--t-surface); min-width: 0; color: var(--t-text); }
  .none { margin: 0; font-size: 0.9375rem; color: var(--t-text-muted); }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
  .words { margin: 0; padding: 0; list-style: none; display: grid; gap: 0.7rem; font-size: 0.875rem; }
  @container (min-width: 44rem) { .words { display: block; column-count: 2; column-gap: 3rem; } .words li { break-inside: avoid; margin-bottom: 0.7rem; } }
  .words li { display: grid; grid-template-columns: 1.4rem minmax(0, 1fr) auto; gap: 0.2rem 0.5rem; align-items: baseline; }
  .rank { color: var(--t-text-muted); font-variant-numeric: tabular-nums; }
  .w { min-width: 0; }
  .n { font-variant-numeric: tabular-nums; white-space: nowrap; }
  .track { grid-column: 2 / -1; height: 4px; background: var(--t-hairline); border-radius: 2px; position: relative; }
  .bar { position: absolute; inset: 0 auto 0 0; width: var(--share); background: var(--t-series1); border-radius: 2px; }
</style>
