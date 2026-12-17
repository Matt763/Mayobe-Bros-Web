<script lang="ts">
  import PanelLoader from './PanelLoader.svelte';
  import SearchTermsView from './SearchTermsView.svelte';
  import type { StatsRange } from '../../lib/statsView';

  let { range }: { range: StatsRange } = $props();
</script>

<PanelLoader panel="search" title="Site search" {range}>
  {#snippet children(s)}
    <SearchTermsView loaded={s.parts.main ?? null} {range} />
  {/snippet}
</PanelLoader>
