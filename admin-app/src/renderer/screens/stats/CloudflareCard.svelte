<script lang="ts">
  // The Overview's "Cloudflare visits (sampled)" group (Task C3). It is its own group under the counter's cards and the
  // Google group on purpose: Cloudflare Web Analytics is a second, sampled count made by Cloudflare's own beacon, so its
  // visits and page views never sit in a counter card, are never added to the counter's, and never feed the counter's
  // chart. They are summed only within this source and only over the days that have them; how many days are covered is
  // said in words. Not connected, connected with nothing saved, or no day with visits: one quiet line, no figure. A failing
  // sync says so plainly and labels older figures with the last day saved. One request per range, none on a timer
  // (Cloudflare's days are saved once a day).
  import { get } from 'svelte/store';
  import { me } from '../../lib/stores';
  import { cms, safe } from '../../lib/cms';
  import { createSpeedController, cloudflareCard, SPEED_SOURCE, type SpeedLoad } from '../../lib/statsSpeed';
  import type { StatsRange } from '../../lib/statsView';
  import Button from '../../ui/Button.svelte';
  import Loader from '../../ui/Loader.svelte';

  let { range }: { range: StatsRange } = $props();

  let sp = $state<SpeedLoad>({ loading: true, speed: null });
  const ctl = createSpeedController({ call: (route, args) => safe(() => cms.call(route, args)) as never, user: () => get(me)?.id });
  function load() {
    return ctl.load(range, (s) => (sp = s));
  }
  $effect(() => {
    void range;
    void load();
  });

  const card = $derived(cloudflareCard(sp.speed, range));
</script>

<section class="group" aria-labelledby="cf-title" data-testid="cloudflare-visits">
  <h3 id="cf-title">Cloudflare visits (sampled)</h3>
  {#if card.kind === 'loading'}
    <Loader label="Loading Cloudflare visits" inline size="sm" />
  {:else if card.kind === 'fail'}
    <div class="fail" role={card.retry ? 'alert' : 'status'} data-testid="cloudflare-fail">
      <p class="none">{card.value}</p>
      {#if card.retry}<Button size="sm" icon="refresh-cw" onclick={() => void load()}>Retry</Button>{/if}
    </div>
    <p class="source" data-source="cloudflare">Source: {SPEED_SOURCE}</p>
  {:else if card.kind === 'quiet'}
    <p class="quiet" data-testid="cloudflare-quiet">{card.text} <span class="source" data-source="cloudflare">Source: {SPEED_SOURCE}</span></p>
  {:else}
    <p class="quiet" data-testid="cloudflare-intro">Source: {card.source}. Days are UTC. This is Cloudflare's own count, separate from the counter's views above, and it is never added to them.</p>
    {#if card.failure}
      <p class="quiet strong" role="status" data-testid="cloudflare-failure">{card.failure}. The figures below were saved up to {card.lastSaved}.</p>
    {/if}
    {#if card.clamp}<p class="quiet strong" data-testid="cloudflare-clamp">{card.clamp}</p>{/if}
    <div class="cards">
      <section class="card glass" aria-labelledby="cf-visits" data-testid="cf-visits">
        <h4 id="cf-visits">Visits seen by Cloudflare (sampled)</h4>
        <p class="value">{card.visits}</p>
        <p class="note">{card.rangeLabel}: {card.coverage}.</p>
        <p class="source" data-source="cloudflare">Source: {card.source}</p>
      </section>
      <section class="card glass" aria-labelledby="cf-pv" data-testid="cf-pageviews">
        <h4 id="cf-pv">Page views seen by Cloudflare (sampled)</h4>
        <p class="value">{card.pageviews}</p>
        <p class="note">{card.rangeLabel}: {card.coverage}.</p>
        <p class="source" data-source="cloudflare">Source: {card.source}</p>
      </section>
    </div>
    {#each card.notes as n (n.id)}<p class="quiet" data-testid="cloudflare-note-{n.id}">{n.text}</p>{/each}
  {/if}
</section>

<style>
  .group { display: grid; gap: 0.6rem; min-width: 0; }
  h3 { margin: 0; font-size: 1rem; font-weight: 700; color: var(--t-text); }
  .quiet { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .quiet.strong { font-weight: 600; color: var(--t-text); }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); gap: 1rem; }
  .card { padding: 1.1rem 1.15rem 1rem; border-radius: var(--radius); min-width: 0; display: grid; align-content: start; gap: 0.3rem; color: var(--t-text); }
  h4 { margin: 0; font-size: 0.875rem; font-weight: 600; color: var(--t-text-muted); }
  .value { margin: 0; font-size: 1.75rem; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.15; }
  .note, .source { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .none { margin: 0; font-size: 1rem; font-weight: 600; color: var(--t-text-muted); }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
</style>
