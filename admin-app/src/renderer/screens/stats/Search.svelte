<script lang="ts">
  // Stats > Google Search (owner and admin; the server refuses a publisher). Loads the Words and the Pages answers of
  // GET /v1/stats/search for the chosen range (lib/statsGoogle.ts createGoogleController drops an answer that comes
  // late), shows the loader until one has arrived, and hands everything to SearchView. Nothing is requested on a timer:
  // Google's figures change once a day.
  import { me } from '../../lib/stores';
  import { siteCms, safe } from '../../lib/cms';
  import { waitFlag } from '../../lib/loading';
  import { reveal } from '../../lib/reveal';
  import { createGoogleController, type GoogleBy, type GoogleLoad } from '../../lib/statsGoogle';
  import type { StatsRange } from '../../lib/statsView';
  import Loader from '../../ui/Loader.svelte';
  import SearchView from './SearchView.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let { range }: { range: StatsRange } = $props();

  let gs = $state<GoogleLoad>({ loading: true, words: null, pages: null });
  let by = $state<GoogleBy>('query');
  const wait = waitFlag();
  const waitShown = wait.shown;
  $effect.pre(() => wait.set(gs.loading && !gs.words && !gs.pages));
  const ctl = createGoogleController({ call: (route, args) => safe(() => cms.call(route, args)) as never, user: () => $me?.id });

  function load() {
    return ctl.load(range, (s) => (gs = s));
  }
  $effect(() => {
    void range;
    void load();
  });

  const waiting = $derived(gs.loading && !gs.words && !gs.pages);
  const status = $derived(gs.loading ? '' : 'Google Search loaded.');
</script>

<div class="gs" data-testid="stats-panel-google">
  <p class="visually-hidden" role="status" aria-live="polite" data-testid="panel-status">{status}</p>
  {#if waiting || $waitShown}
    <Loader label="Loading Google Search" shown={$waitShown} size="lg" />
  {:else}
    <div use:reveal>
      <SearchView load={gs} {by} onby={(b) => (by = b)} onretry={() => void load()} />
    </div>
  {/if}
</div>

<style>
  .gs { display: grid; gap: 0.75rem; min-width: 0; }
</style>
