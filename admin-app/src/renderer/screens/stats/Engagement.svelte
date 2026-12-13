<script lang="ts">
  import PanelLoader from './PanelLoader.svelte';
  import EngagementView from './EngagementView.svelte';
  import { eatDay } from '../../lib/stats';
  import type { StatsRange } from '../../lib/statsView';

  let { range }: { range: StatsRange } = $props();
  const today = $derived(eatDay(Date.now()));
</script>

<PanelLoader panel="engagement" title="Engagement" {range}>
  {#snippet children(s)}
    <EngagementView loaded={s.parts.main ?? null} {range} {today} />
  {/snippet}
</PanelLoader>
