<script lang="ts">
  // The common frame of the B6 panels: it loads the panel's parts (lib/statsPanels.ts createPanelController, loading
  // logic is there and tested), shows the loader while nothing has arrived, the range line, the shortened range in words,
  // estimated hours, gap days and the cookie-notice note from the first part that answered, a Retry button when nothing
  // loaded, and one polite status line that says what was loaded when the range or the panel changes. The server's
  // refusal shows the refusal sentence and no figure. The parts themselves are drawn by the panel through `children`.
  import type { Snippet } from 'svelte';
  import { me } from '../../lib/stores';
  import { cms, safe } from '../../lib/cms';
  import { waitFlag } from '../../lib/loading';
  import { reveal } from '../../lib/reveal';
  import type { StatsRange } from '../../lib/statsView';
  import { createPanelController, panelFailure, panelNotes, type PanelId, type PanelState } from '../../lib/statsPanels';
  import Loader from '../../ui/Loader.svelte';
  import Button from '../../ui/Button.svelte';

  let { panel, title, range, children }: { panel: PanelId; title: string; range: StatsRange; children: Snippet<[PanelState]> } = $props();

  let state = $state<PanelState>({ loading: true, parts: {} });
  const wait = waitFlag();
  const waitShown = wait.shown;
  $effect.pre(() => wait.set(state.loading && !Object.values(state.parts).some((p) => p?.state === 'ok')));
  const ctl = createPanelController({ call: (route, args) => safe(() => cms.call(route as 'stats.dim', args as never)) as never, user: () => $me?.id });

  function load() {
    return ctl.load(panel, range, (s) => (state = s));
  }
  $effect(() => {
    void panel;
    void range;
    void load();
  });

  const notes = $derived(panelNotes(state, range));
  const fail = $derived(panelFailure(state));
  const status = $derived(state.loading ? '' : fail ? '' : `${title}: ${notes?.rangeLine ?? ''} loaded.`);
  const anyOk = $derived(Object.values(state.parts).some((p) => p?.state === 'ok'));
</script>

<div class="pl" data-testid="stats-panel-{panel}">
  <p class="visually-hidden" role="status" aria-live="polite" data-testid="panel-status">{status}</p>
  {#if state.loading && !anyOk}
    <Loader label="Loading {title.toLowerCase()}" shown={$waitShown} size="lg" />
  {:else if fail}
    <div class="fail" role={fail.retry ? 'alert' : 'status'} data-testid="panel-fail">
      <p class="none">{fail.text}</p>
      {#if fail.retry}<Button size="sm" icon="refresh-cw" onclick={() => load()}>Retry</Button>{/if}
    </div>
  {:else}
    <div class="lines" data-testid="panel-notes">
      {#if notes}
        <p>{notes.rangeLine}. Days in Dar es Salaam time.</p>
        {#if notes.shorter}<p data-testid="shorter-note">{notes.shorter}</p>{/if}
        {#if notes.clamp}<p data-testid="clamped-note">{notes.clamp}</p>{/if}
        {#if notes.est}<p>{notes.est}</p>{/if}
        {#if notes.gap}<p>{notes.gap}</p>{/if}
        {#if notes.partial}<p>Some days counted only readers who accepted the cookie notice.</p>{/if}
      {/if}
    </div>
    <div class="body" use:reveal>
      {@render children(state)}
    </div>
  {/if}
</div>

<style>
  .pl { display: grid; gap: 0.75rem; min-width: 0; } /* not ".panel": forms.css gives that name to the sign-in card (28rem wide, padded, glass) */
  .lines { display: grid; gap: 0.15rem; }
  .lines p { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .body { display: grid; gap: 1rem; min-width: 0; grid-template-columns: minmax(0, 1fr); }
  .none { margin: 0; font-size: 0.9375rem; font-weight: 600; color: var(--t-text-muted); }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
</style>
