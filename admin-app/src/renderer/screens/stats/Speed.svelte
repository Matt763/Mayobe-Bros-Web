<script lang="ts">
  // Stats > Page speed (owner and admin; the server refuses a publisher). Loads the answer of GET /v1/stats/speed for the
  // chosen range (lib/statsSpeed.ts createSpeedController drops an answer that comes late), shows the loader until it has
  // arrived, and hands everything to SpeedView. Nothing is requested on a timer: Cloudflare's days are saved once a day.
  import { me } from '../../lib/stores';
  import { siteCms, safe } from '../../lib/cms';
  import { waitFlag } from '../../lib/loading';
  import { reveal } from '../../lib/reveal';
  import { createSpeedController, type SpeedLoad } from '../../lib/statsSpeed';
  import type { StatsRange } from '../../lib/statsView';
  import Loader from '../../ui/Loader.svelte';
  import SpeedView from './SpeedView.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let { range }: { range: StatsRange } = $props();

  let sp = $state<SpeedLoad>({ loading: true, speed: null });
  const wait = waitFlag();
  const waitShown = wait.shown;
  $effect.pre(() => wait.set(sp.loading && !sp.speed));
  const ctl = createSpeedController({ call: (route, args) => safe(() => cms.call(route, args)) as never, user: () => $me?.id });

  function load() {
    return ctl.load(range, (s) => (sp = s));
  }
  $effect(() => {
    void range;
    void load();
  });

  const waiting = $derived(sp.loading && !sp.speed);
  const status = $derived(sp.loading ? '' : 'Page speed loaded.');
</script>

<div class="ps" data-testid="stats-panel-speed">
  <p class="visually-hidden" role="status" aria-live="polite" data-testid="panel-status">{status}</p>
  {#if waiting || $waitShown}
    <Loader label="Loading page speed" shown={$waitShown} size="lg" />
  {:else}
    <div use:reveal>
      <SpeedView load={sp} {range} onretry={() => void load()} />
    </div>
  {/if}
</div>

<style>
  .ps { display: grid; gap: 0.75rem; min-width: 0; }
</style>
