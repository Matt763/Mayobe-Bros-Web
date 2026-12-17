<script lang="ts">
  import PanelLoader from './PanelLoader.svelte';
  import DataQualityView from './DataQualityView.svelte';
  import { eatDay } from '../../lib/stats';
  import type { StatsRange } from '../../lib/statsView';

  let { range }: { range: StatsRange } = $props();
  const today = $derived(eatDay(Date.now()));
</script>

<PanelLoader panel="quality" title="Data quality" {range}>
  {#snippet children(s)}
    <DataQualityView loaded={s.parts.main ?? null} {range} {today} />
  {/snippet}
</PanelLoader>
