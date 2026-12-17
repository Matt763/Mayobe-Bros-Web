<script lang="ts">
  // Stats > Traffic sources: channels (named rows such as WhatsApp and Old blog), referring sites, campaigns (the utm
  // campaign name), the utm source and medium, and landing pages (the page a visit began on). The counter keeps a
  // campaign, a source and a medium as separate counts and does not link them to each other, so the lists are never
  // combined.
  import PanelLoader from './PanelLoader.svelte';
  import CloudflareGroup from './CloudflareGroup.svelte';
  import DimBlock from './DimBlock.svelte';
  import type { StatsRange } from '../../lib/statsView';

  let { range }: { range: StatsRange } = $props();
</script>

<div class="tab">
  <PanelLoader panel="sources" title="Traffic sources" {range}>
    {#snippet children(s)}
      <DimBlock title="Channels" loaded={s.parts.channel} dim="channel" {range} note="Where the visit came from: a search engine, a shared link, another site or a typed address." />
      <DimBlock title="Referring sites" loaded={s.parts.ref} dim="ref" {range} note="The website that sent the reader, when the browser said." />
      <DimBlock title="Campaigns" loaded={s.parts.utm_campaign} dim="utm_campaign" {range} note="The name of a tagged link (utm_campaign). Sources and mediums are counted separately below; the counter does not tie a campaign to one." />
      <DimBlock title="Campaign sources" loaded={s.parts.utm_source} dim="utm_source" {range} />
      <DimBlock title="Campaign mediums" loaded={s.parts.utm_medium} dim="utm_medium" {range} />
      <DimBlock title="Landing pages" loaded={s.parts.landing} dim="landing" {range} note="The page a visit began on." />
    {/snippet}
  </PanelLoader>
  <CloudflareGroup {range} dims={['referrer']} testid="cloudflare-sources" />
</div>

<style>
  .tab { display: grid; gap: 1.5rem; min-width: 0; }
</style>
