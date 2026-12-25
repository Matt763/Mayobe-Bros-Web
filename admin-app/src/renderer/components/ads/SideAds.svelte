<script lang="ts">
  // "Sidebar ads": how many, and where, for large displays (beside the post) and for phones (under it, one below the other). Two
  // controls for one list: the stepper takes the next free spot of the website's own order, and each spot on the drawing of the
  // column is a button that turns it on or off, so the two always agree. The boxes between the spots are the column's own.
  import { ADS_TEXT as T, SIDE_INFO, SPOT_INFO, factsOf, sideLine, spotsOf, stepSide, toggleSpot, type Ads, type Device } from '../../lib/ads';
  import Icon from '../../ui/Icon.svelte';
  import Part from './Part.svelte';

  let { ads, errors, onchange }: { ads: Ads; errors: string[]; onchange: (next: Ads) => void } = $props();
</script>

<Part id="side" title={T.sideTitle} lead={T.sideLead} {errors}>
  {#if !ads.pages.post}<p class="postsoff" data-testid="ads-side-off">{T.sidePostsOff}</p>{/if}
  <div class="halves">
    {#each ['desktop', 'phone'] as const as d (d)}
      {@render half(d)}
    {/each}
  </div>
</Part>

{#snippet half(d: Device)}
  {@const n = ads.side[d].length}
  <div class="half" role="group" aria-labelledby="ads-side-{d}-h" data-testid="ads-side-{d}">
    <div class="head">
      <div class="title">
        <Icon name={d === 'phone' ? 'smartphone' : 'monitor'} size={20} />
        <div><h3 id="ads-side-{d}-h">{SIDE_INFO[d].label}</h3><p class="under">{SIDE_INFO[d].note}</p></div>
      </div>
      <div class="stepper" role="group" aria-label="{T.sideCount}, {SIDE_INFO[d].label.toLowerCase()}">
        <button type="button" aria-label={T.sideLess} aria-disabled={n === 0} data-testid="ads-side-{d}-less" onclick={() => onchange(stepSide(ads, d, -1))}><Icon name="minus" size={18} /></button>
        <span class="figure n" data-testid="ads-side-{d}-count">{n}</span>
        <button type="button" aria-label={T.sideMore} aria-disabled={n === 4} data-testid="ads-side-{d}-more" onclick={() => onchange(stepSide(ads, d, 1))}><Icon name="plus" size={18} /></button>
      </div>
    </div>
    <p class="line" role="status" data-testid="ads-side-{d}-line">{sideLine(ads, d)}</p>

    <div class="sheet {d}">
      <div class="post" aria-hidden="true">
        <span class="title-line"></span>
        {#each { length: d === 'phone' ? 3 : 32 } as _, i (i)}<i class:short={i % 4 === 3}></i>{/each}
      </div>
      <div class="column">
        {#each spotsOf(ads, d) as s, i (s.spot)}
          <span class="mod" class:tall={i === 1} aria-hidden="true"></span>
          <button type="button" class="spot" class:on={s.on} aria-label={s.name} data-testid="ads-spot-{d}-{s.spot}" onclick={() => onchange(toggleSpot(ads, d, s.spot))}>
            <span class="mark">{#key s.on}<span class="pop"><Icon name={s.on ? 'check' : 'plus'} size={16} /></span>{/key}</span>
            <span class="spot-name">{SPOT_INFO[s.spot]}</span>
            <span class="stands">
              {#if s.unit}{factsOf(s.unit).kind}{:else if s.on}{ads.pool.length ? (ads.layout === 'manual' ? T.none : T.noFit) : 'On'}{:else}Off{/if}
              {#if d === 'desktop' && s.spot === 'end'}<span class="stays"><Icon name="pin" size={13} />{T.stays}</span>{/if}
            </span>
          </button>
        {/each}
      </div>
    </div>
    <p class="hint">{SIDE_INFO[d].rule}</p>
  </div>
{/snippet}

<style>
  .postsoff { margin: 0; font-size: 0.875rem; font-weight: 500; color: var(--t-warn); }
  .halves { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr); gap: 0.75rem 0; }
  /* the two halves share their rows, so the steppers, the drawings and the notes stand level */
  .half { display: grid; grid-row: span 4; grid-template-rows: subgrid; min-width: 0; }
  .half:first-child { padding-right: 2rem; }
  .half + .half { padding-left: 2rem; border-left: 1px solid var(--t-hairline); }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem 1rem; }
  .title { flex: 1 1 0; display: flex; align-items: flex-start; gap: 0.625rem; min-width: 0; }
  .title > :global(.icon) { margin-top: 0.1875rem; color: var(--t-text-muted); }
  h3 { margin: 0; font-size: 1rem; font-weight: 600; }
  .under { margin: 0; font-size: var(--fs-small); color: var(--t-text-muted); }
  .line { margin: 0; font-size: 0.9375rem; font-weight: 500; font-variant-numeric: tabular-nums; }

  .stepper { flex: none; display: inline-flex; align-items: center; border: 1px solid var(--t-border); border-radius: 999px; background: var(--t-surface-strong); }
  .stepper button { display: grid; place-items: center; width: 2.75rem; height: 2.75rem; padding: 0; border: 0; border-radius: 50%; background: none; color: var(--t-text); cursor: pointer; }
  .stepper button:hover:not([aria-disabled='true']) { background: var(--t-hover); }
  .stepper button[aria-disabled='true'] { color: var(--t-text-muted); cursor: default; }
  .stepper button:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .n { min-width: 1.75rem; text-align: center; font-size: 1.5rem; line-height: 1; }

  /* the page: the post in quiet lines, the column beside it (large) or under it (phone) */
  .sheet { display: grid; gap: 1.25rem; align-content: start; padding: 1.25rem; border: 1px solid var(--t-border); border-radius: 12px; background: var(--t-surface-strong); }
  .sheet.desktop { grid-template-columns: minmax(0, 1fr) minmax(0, min(14rem, 52%)); align-content: stretch; }
  .sheet.phone { grid-template-columns: minmax(0, 1fr); width: min(17rem, 100%); justify-self: center; padding: 1.25rem 1rem; border-radius: 22px; gap: 1rem; }
  .post { display: grid; align-content: start; gap: 0.6875rem; min-width: 0; }
  .desktop .post { height: 0; min-height: 100%; overflow: hidden; } /* as many lines as the column is tall */
  .post i { height: 0.3125rem; border-radius: 3px; background: var(--t-selected); }
  .post i.short { width: 62%; margin-bottom: 0.5rem; }
  .title-line { width: 70%; height: 0.875rem; border-radius: 4px; background: var(--t-selected); }
  .phone .post i.short { margin: 0; }
  .column { display: grid; align-content: space-between; gap: 0.5rem; min-width: 0; }
  .mod { height: 1.125rem; border-radius: 6px; background: var(--t-selected); }
  .mod.tall { height: 1.75rem; }

  .spot {
    width: 100%; min-height: 3.5rem; display: grid; grid-template-columns: 1.5rem minmax(0, 1fr); align-items: center; gap: 0 0.5rem; padding: 0.5rem 0.75rem; font: inherit; text-align: left; color: var(--t-text);
    background: transparent; border: 1px dashed var(--t-border); border-radius: var(--radius-sm); cursor: pointer;
  }
  .spot:hover { background: var(--t-hover); }
  .spot.on { background: var(--t-accent-soft); border: 1px solid var(--t-accent); }
  .spot:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .mark { grid-row: 1 / 3; display: grid; place-items: center; width: 1.5rem; height: 1.5rem; border-radius: 50%; color: var(--t-text-muted); }
  .on .mark { color: var(--t-accent-text); background: var(--t-accent-fill); }
  .pop { display: grid; }
  .spot-name { font-weight: 600; line-height: 1.25; }
  .stands { display: flex; flex-wrap: wrap; gap: 0 0.625rem; font-size: var(--fs-small); line-height: 1.35; color: var(--t-text-muted); font-variant-numeric: tabular-nums; }
  .stays { display: inline-flex; align-items: center; gap: 0.1875rem; white-space: nowrap; }
  .hint { max-width: 34rem; }

  @media (max-width: 80rem) {
    .halves { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .half:first-child { padding-right: 1.5rem; }
    .half + .half { padding-left: 1.5rem; }
    .sheet.desktop { grid-template-columns: minmax(0, 1fr) minmax(9.75rem, min(14rem, 52%)); }
    .spot { padding-inline: 0.625rem; }
  }
  @media (max-width: 52rem) {
    .halves { grid-template-columns: minmax(0, 1fr); }
    .half:first-child { padding-right: 0; }
    .half + .half { margin-top: 1rem; padding: 1.75rem 0 0; border-left: 0; border-top: 1px solid var(--t-hairline); }
  }
  @media (max-width: 34rem) {
    .sheet.desktop { padding: 0.875rem; gap: 0.875rem; }
  }
</style>
