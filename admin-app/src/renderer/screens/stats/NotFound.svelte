<script lang="ts">
  import PanelLoader from './PanelLoader.svelte';
  import NotFoundView from './NotFoundView.svelte';
  import type { StatsRange } from '../../lib/statsView';

  let { range }: { range: StatsRange } = $props();
</script>

<PanelLoader panel="notfound" title="404 pages" {range}>
  {#snippet children(s)}
    <NotFoundView loaded={s.parts.main ?? null} {range} />
  {/snippet}
</PanelLoader>
