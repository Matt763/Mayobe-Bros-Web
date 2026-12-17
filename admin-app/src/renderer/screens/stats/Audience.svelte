<script lang="ts">
  // Stats > Audience: countries as a bar list (not a map: a map reads by colour alone and needs a geography file), the
  // sentence "N% of views came from Tanzania", Tanzanian regions and cities only when Tanzania has the most views (with
  // the note that a place comes from the network's location), then screen sizes, browsers and systems as short lists.
  import PanelLoader from './PanelLoader.svelte';
  import CloudflareGroup from './CloudflareGroup.svelte';
  import DimBlock from './DimBlock.svelte';
  import { tanzaniaSentence, placesState } from '../../lib/statsPanels';
  import type { StatsRange } from '../../lib/statsView';

  let { range }: { range: StatsRange } = $props();
  const country = (s: { parts: Record<string, { state: string; data?: unknown } | null> }) => (s.parts.country?.state === 'ok' ? s.parts.country.data : null);
</script>

<div class="tab">
  <PanelLoader panel="audience" title="Audience" {range}>
    {#snippet children(s)}
      <DimBlock title="Countries" loaded={s.parts.country} dim="country" {range} lead={tanzaniaSentence(country(s))} />
      {@const places = placesState(country(s))}
      {#if places.show}
        <DimBlock title="Regions (network location)" loaded={s.parts.region} dim="region" {range} note={places.line} />
        <DimBlock title="Cities (network location)" loaded={s.parts.city} dim="city" {range} note={places.line} />
      {:else if country(s)}
        <p class="note" data-testid="places-hidden">{places.line}</p>
      {/if}
      <DimBlock title="Screen sizes" loaded={s.parts.screen} dim="screen" {range} note="Phone, tablet or desktop, from the width of the screen." />
      <DimBlock title="Browsers" loaded={s.parts.browser} dim="browser" {range} />
      <DimBlock title="Systems" loaded={s.parts.os} dim="os" {range} />
    {/snippet}
  </PanelLoader>
  <CloudflareGroup {range} dims={['country', 'device', 'browser']} testid="cloudflare-audience" />
</div>

<style>
  .tab { display: grid; gap: 1.5rem; min-width: 0; }
  .note { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
</style>
