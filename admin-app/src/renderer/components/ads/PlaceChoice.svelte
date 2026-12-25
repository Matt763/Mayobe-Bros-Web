<script lang="ts">
  // The choice for one place of the drawing ("I choose"): the ads of the list that fit it, or none. One press chooses and closes.
  import { ADS_TEXT as T, DEVICE_INFO, adName, factsOf, fitting, idOf, type Ads, type Stand, type Unit } from '../../lib/ads';
  import Dialog from '../../ui/Dialog.svelte';
  import Button from '../../ui/Button.svelte';
  import Icon from '../../ui/Icon.svelte';
  import AdShape from './AdShape.svelte';

  let { ads, stand, onchoose, onCancel }: { ads: Ads; stand: Stand; onchoose: (unit: Unit | null) => void; onCancel: () => void } = $props();

  let dlg: Dialog | undefined = $state();
  let list: HTMLElement | undefined = $state();
  const now = $derived(ads.units[stand.place][stand.device]);
  const options = $derived(fitting(ads, stand.place, stand.device));
  const name = $derived(stand.label.replace(/, \d+ of \d+$/, ''));
  const repeats = $derived(name !== stand.label);

  function choose(u: Unit | null) {
    dlg?.close(false);
    onchoose(u);
  }
</script>

{#snippet option(u: Unit | null)}
  {@const on = u ? !!now && idOf(now) === idOf(u) : !now}
  <li>
    <button type="button" class="option" class:on aria-current={on ? 'true' : undefined} onclick={() => choose(u)}>
      {#if u}
        {@const f = factsOf(u)}
        <AdShape ad={u} size={32} /><span class="what"><span class="kind">{adName(u)}</span><span class="id">{f.id}</span></span>
      {:else}
        <span class="nothing" aria-hidden="true"></span><span class="what"><span class="kind">{T.noneHere}</span></span>
      {/if}
      {#if on}<Icon name="check" size={18} label="Chosen now" />{/if}
    </button>
  </li>
{/snippet}

<Dialog bind:this={dlg} title={name} describedBy="ads-choice-lead" {onCancel} initial={() => list?.querySelector<HTMLElement>('.on') ?? list?.querySelector('button') ?? undefined}>
  <p class="lead" id="ads-choice-lead">On {DEVICE_INFO[stand.device].many}.{repeats ? ` ${T.repeats}` : ''}{options.length ? '' : ` ${T.noneFits}`}</p>
  <ul bind:this={list} data-testid="ads-choice">
    {#each options as u (idOf(u))}{@render option(u)}{/each}
    {@render option(null)}
  </ul>
  {#snippet actions()}<Button variant="secondary" onclick={() => dlg?.close(true)}>{T.cancel}</Button>{/snippet}
</Dialog>

<style>
  .lead { margin: 0 0 1rem; color: var(--t-text-muted); font-size: 0.9375rem; }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.375rem; }
  .option {
    width: 100%; display: flex; align-items: center; gap: 0.75rem; min-height: 3.25rem; padding: 0.375rem 0.875rem 0.375rem 0.625rem; font: inherit; text-align: left; color: var(--t-text);
    background: transparent; border: 1px solid var(--t-border); border-radius: var(--radius-sm); cursor: pointer;
  }
  .option:hover { background: var(--t-hover); }
  .option:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .on { background: var(--t-accent-soft); border-color: var(--t-accent); }
  .what { flex: 1; min-width: 0; display: grid; }
  .kind { font-weight: 500; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .id { font-size: var(--fs-small); color: var(--t-text-muted); overflow-wrap: anywhere; }
  .nothing { width: 32px; height: 20px; border: 1px dashed var(--t-border); border-radius: 4px; }
</style>
