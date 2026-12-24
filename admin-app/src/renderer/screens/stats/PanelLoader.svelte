<script lang="ts">
  // The common frame of the B6 panels: it loads the panel's parts (lib/statsPanels.ts createPanelController, loading
  // logic is there and tested), shows the loader while nothing has arrived, the range line, the shortened range in words,
  // estimated hours, gap days and the cookie-notice note from the first part that answered, a Retry button when nothing
  // loaded, and one polite status line that says what was loaded when the range or the panel changes. The server's
  // refusal shows the refusal sentence and no figure. The parts themselves are drawn by the panel through `children`.
  import type { Snippet } from 'svelte';
  import { me } from '../../lib/stores';
  import { siteCms, safe } from '../../lib/cms';
  import { waitFlag } from '../../lib/loading';
  import { reveal } from '../../lib/reveal';
  import type { StatsRange } from '../../lib/statsView';
  import { createPanelController, panelFailure, panelNotes, type PanelId, type PanelState } from '../../lib/statsPanels';
  import Loader from '../../ui/Loader.svelte';
  import Button from '../../ui/Button.svelte';
  import Info from './Info.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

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
  // every part answered and none has a row: nothing counted for this range yet (a day appears after it has ended)
  const allEmpty = $derived.by(() => {
    const ok = Object.values(state.parts).filter((p) => p?.state === 'ok');
    return ok.length > 0 && ok.length === Object.values(state.parts).length && ok.every((p) => Array.isArray((p as { data: { rows?: unknown } }).data?.rows) && ((p as { data: { rows: unknown[] } }).data.rows).length === 0);
  });
  // today is read live and is in the rows (the server's `today.until`); a range that ends before today has none
  const todayLine = $derived.by(() => {
    for (const p of Object.values(state.parts)) {
      if (p?.state !== 'ok') continue;
      const t = (p.data as { today?: { until?: unknown } | null }).today;
      if (t && typeof t.until === 'string' && /^\d{2}:\d{2}$/.test(t.until)) return `Includes today so far, until ${t.until}.`;
    }
    return null;
  });
  const aside = $derived([todayLine, notes?.est, notes?.gap, notes?.partial ? 'Some days counted only readers who accepted the cookie notice.' : null].filter((x): x is string => !!x));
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
        <p>{notes.rangeLine}{#if aside.length}<Info text={aside} label="About these days" cls="gaps" />{/if}</p>
        {#if notes.shorter}<p data-testid="shorter-note">{notes.shorter}</p>{/if}
        {#if notes.clamp}<p data-testid="clamped-note">{notes.clamp}</p>{/if}
      {/if}
    </div>
    {#if allEmpty}
      <p class="empty" data-testid="panel-empty">Nothing is counted in this range yet.</p>
    {:else}
      <div class="body" use:reveal>
        {@render children(state)}
      </div>
    {/if}
  {/if}
</div>

<style>
  .pl { container-type: inline-size; display: grid; gap: 0.75rem; min-width: 0; } /* not ".panel": forms.css gives that name to the sign-in card (28rem wide, padded, glass) */
  .lines { display: grid; gap: 0.15rem; }
  .lines p { margin: 0; display: flex; align-items: center; gap: 0.4rem; font-size: 0.8125rem; color: var(--t-text-muted); }
  .body { display: grid; gap: 1rem; min-width: 0; grid-template-columns: minmax(0, 1fr); align-items: start; }
  /* two columns that flow (not a grid of rows): a short list next to a tall one leaves no hole, and every list keeps its own height */
  @container (min-width: 44rem) { .body { display: block; column-count: 2; column-gap: 1rem; } .body > :global(*) { break-inside: avoid; margin-bottom: 1rem; } }
  .empty { margin: 0; padding: 1.25rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); font-size: 0.9375rem; color: var(--t-text-muted); }
  .none { margin: 0; font-size: 0.9375rem; font-weight: 400; color: var(--t-text-muted); }
  .fail { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
</style>
