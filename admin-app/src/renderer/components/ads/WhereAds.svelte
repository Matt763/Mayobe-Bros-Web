<script lang="ts">
  // "Where ads stand": Automatic or by hand, how many, and the page drawn for a large display and a phone. By hand every place on
  // the drawing is a button; it starts from what Automatic does, so nothing on the website moves until a place is changed.
  import {
    ADS_TEXT as T, AMOUNT_ORDER, DEVICE_INFO, PAGE_INFO, adName, amountLine, earlierUnits, pagesOf, setPlace, startAuto, startManual,
    type Ads, type Layout, type PageKind, type Stand, type Unit,
  } from '../../lib/ads';
  import Button from '../../ui/Button.svelte';
  import Choices from './Choices.svelte';
  import PageDrawing from './PageDrawing.svelte';
  import PlaceChoice from './PlaceChoice.svelte';
  import Part from './Part.svelte';

  let { ads, siteKind, errors, onchange }: { ads: Ads; siteKind: string; errors: string[]; onchange: (next: Ads) => void } = $props();

  let page = $state<PageKind>('post');
  let open = $state.raw<Stand | null>(null);
  let earlier = $state.raw<Ads['units'] | null>(null);
  let said = $state('');
  const byHand = $derived(ads.layout === 'manual');
  const pages = $derived(pagesOf(siteKind).map((id) => ({ id, label: PAGE_INFO[id].label })));

  function layout(to: Layout) {
    if (to === ads.layout) return;
    if (to === 'manual') {
      earlier = earlierUnits(ads, siteKind);
      onchange(startManual(ads, siteKind));
    } else onchange(startAuto(ads));
  }
  function choose(unit: Unit | null) {
    const s = open;
    open = null;
    if (!s) return;
    onchange(setPlace(ads, s.place, s.device, unit));
    said = `${s.label.replace(/, \d+ of \d+$/, '')}, ${DEVICE_INFO[s.device].many}: ${unit ? adName(unit) : 'no ad'}.`;
  }
</script>

{#snippet option(group: string, id: string, label: string, note: string, on: boolean, best: boolean, pick: () => void)}
  <label class="option" class:on>
    <input type="radio" name="ads-{group}" value={id} checked={on} onchange={pick} aria-describedby="ads-{group}-{id}-n" />
    <span class="words">
      <span class="name">{label}{#if best}<span class="best">{T.recommended}</span>{/if}</span>
      <span class="note" id="ads-{group}-{id}-n">{note}</span>
    </span>
  </label>
{/snippet}

<Part id="where" title={T.whereTitle} {errors}>
  <div class="body">
    <div class="controls">
      <fieldset data-testid="ads-layout">
        <legend class="visually-hidden">{T.whereTitle}</legend>
        {#each ['auto', 'manual'] as const as l (l)}
          {@render option('layout', l, T.layouts[l].label, T.layouts[l].note, ads.layout === l, l === 'auto', () => layout(l))}
        {/each}
      </fieldset>
      <fieldset data-testid="ads-amount">
        <legend>{T.amountTitle}</legend>
        {#each AMOUNT_ORDER as a (a)}
          {@render option('amount', a, T.amounts[a], amountLine(a, ads.layout), ads.amount === a, a === 'balanced', () => onchange({ ...ads, amount: a }))}
        {/each}
      </fieldset>
    </div>

    <div class="show">
      <Choices name="ads-page" label="Page to draw" hideLabel options={pages} value={page} onchange={(p) => (page = p)} data-testid="ads-pages-tabs" />
      {#if byHand}
        <div class="byhand">
          <p class="pick">{T.pick}</p>
          <Button size="sm" variant="ghost" data-testid="ads-start-again" onclick={() => onchange(startManual(ads, siteKind))}>{T.startAgain}</Button>
          {#if earlier}<Button size="sm" variant="ghost" data-testid="ads-earlier" onclick={() => { onchange({ ...ads, units: earlier! }); earlier = null; }}>{T.useEarlier}</Button>{/if}
        </div>
      {/if}
      {#if !ads.pages[page]}
        <div class="off" data-testid="ads-page-off">
          <p>{T.pageOff}</p>
          <Button size="sm" variant="secondary" aria-label="{T.turnOnPage}: {PAGE_INFO[page].label}" onclick={() => onchange({ ...ads, pages: { ...ads.pages, [page]: true } })}>{T.turnOnPage}</Button>
        </div>
      {/if}
      {#key page}
        <div class="screens">
          <PageDrawing {ads} {page} device="desktop" onpick={byHand ? (s) => (open = s) : undefined} />
          <PageDrawing {ads} {page} device="phone" onpick={byHand ? (s) => (open = s) : undefined} />
          {#if page === 'post'}<p class="hint">{T.drawnFor}</p>{/if}
        </div>
      {/key}
    </div>
  </div>
  <p class="visually-hidden" role="status" data-testid="ads-where-said">{said}</p>
</Part>

{#if open}<PlaceChoice {ads} stand={open} onchoose={choose} onCancel={() => (open = null)} />{/if}

<style>
  .body { display: grid; grid-template-columns: minmax(0, 18.5rem) minmax(0, 1fr); gap: 1.5rem 2.25rem; align-items: start; }
  .controls { display: grid; gap: 1.5rem; }
  fieldset { margin: 0; padding: 0; border: 0; min-width: 0; display: grid; gap: 0.25rem; }
  legend { padding: 0; margin-bottom: 0.375rem; font-size: 0.875rem; font-weight: 600; }
  .option { position: relative; display: flex; align-items: flex-start; gap: 0.625rem; padding: 0.625rem 0.75rem; border-radius: var(--radius-sm); cursor: pointer; }
  .option:hover { background: var(--t-hover); }
  .option.on { background: var(--t-selected); }
  .option input { flex: none; width: 1.125rem; height: 1.125rem; margin: 0.1875rem 0 0; accent-color: var(--t-accent-fill); cursor: inherit; }
  .option input:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .words { display: grid; gap: 0.0625rem; min-width: 0; }
  .name { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 0.5rem; font-weight: 600; }
  .best { font-size: var(--fs-caption); font-weight: 500; color: var(--t-ok); }
  .note { font-size: var(--fs-small); color: var(--t-text-muted); font-variant-numeric: tabular-nums; }
  .show { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; min-width: 0; }
  .screens { display: grid; grid-template-columns: minmax(0, 1fr) 12rem; grid-template-rows: auto 1fr; gap: 0.75rem 1.5rem; align-items: start; }
  .screens > :global(.phone) { grid-area: 1 / 2 / 3; }
  .byhand, .off { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.75rem; }
  .pick { margin: 0; font-size: 0.9375rem; font-weight: 500; }
  .off { padding: 0.5rem 0.625rem 0.5rem 1rem; border-radius: var(--radius-sm); background: var(--t-hover); justify-content: space-between; }
  .off p { margin: 0; font-size: 0.875rem; }
  .hint { margin: 0; }
  @media (max-width: 80rem) {
    .body { grid-template-columns: minmax(0, 1fr); }
    .controls { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.25rem 1.5rem; align-items: start; }
  }
  @media (max-width: 44rem) {
    .controls, .screens { grid-template-columns: minmax(0, 1fr); }
    .screens { grid-template-rows: none; }
    .screens > :global(.phone) { grid-area: auto; width: min(12rem, 100%); justify-self: center; }
  }
</style>
