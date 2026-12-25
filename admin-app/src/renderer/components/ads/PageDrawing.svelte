<script lang="ts">
  // One kind of page, drawn small for one screen, with a labelled box where each ad stands. The boxes are lib/ads.ts standsOf(),
  // which asks the websites' own unitFor(), so what is drawn is what the website does. Their widths are to scale; their heights are
  // pressed together, so a whole post fits. In "I choose" a box is a button that opens the choice for its place.
  // No ad is ever loaded or framed here: only words, lines and the theme's colours.
  import { ADS_TEXT as T, DEVICE_INFO, PAGE_INFO, countOn, factsOf, standName, standsOf, type Ads, type Device, type PageKind, type Stand } from '../../lib/ads';

  let { ads, page, device, onpick }: { ads: Ads; page: PageKind; device: Device; onpick?: (s: Stand) => void } = $props();

  const stands = $derived(standsOf(ads, page, device));
  // before the first ad is added the drawing shows where ads will stand, not that none fits
  const plan = $derived(ads.pool.length === 0);
  const n = $derived(plan ? stands.length : countOn(stands));
  const of = (prefix: string) => stands.filter((s) => s.place === prefix);
  const side = $derived(stands.filter((s) => s.place.startsWith('side')));
  // how wide a column is on a real screen, in px: the ads are drawn against it
  const wide = $derived(device === 'phone' ? 360 : page === 'post' || page === 'page' || page === 'legal' ? 800 : 1120);
  const height = (s: Stand) => (s.unit && 'height' in s.unit ? Math.round(16 + s.unit.height * 0.15) : s.unit ? 44 : 30);
  const share = (s: Stand, column: number) => (s.unit && 'width' in s.unit ? `${Math.min(100, (s.unit.width / column) * 100)}%` : '100%');
</script>

{#snippet box(s: Stand, column = wide)}
  {@const f = s.unit ? factsOf(s.unit) : null}
  {@const low = height(s) < 40}
  {#snippet words()}
    {#if f}<span class="size">{f.kind}</span><span class="who">{f.platform}</span>{:else}<span class="who">{plan ? T.anAd : onpick ? T.none : T.noFit}</span>{/if}
  {/snippet}
  {#if onpick}
    <button type="button" class="ad" class:low class:none={!s.unit} style:width={share(s, column)} style:height="{height(s)}px" aria-label={standName(s)} data-testid="ads-place" data-place={s.key} data-device={device} onclick={() => onpick(s)}>{@render words()}</button>
  {:else}
    <div class="ad" class:low class:none={!s.unit} style:width={share(s, column)} style:height="{height(s)}px" role="img" aria-label={standName(s)} data-testid="ads-place" data-place={s.key} data-device={device}>{@render words()}</div>
  {/if}
{/snippet}
{#snippet lines(count: number)}
  <span class="lines" aria-hidden="true">{#each { length: count } as _, i (i)}<i></i>{/each}</span>
{/snippet}
{#snippet cards(count: number)}
  <span class="cards" aria-hidden="true">{#each { length: count } as _, i (i)}<i></i>{/each}</span>
{/snippet}
{#snippet column()}
  <!-- the column's own boxes, and the spots between them, in the order the website prints them -->
  <span class="cap">Sidebar</span>
  {#each ['sideTop', 'sideMiddle', 'sideLow', 'sideEnd'] as p (p)}
    <span class="mod" aria-hidden="true"></span>
    {#each side.filter((s) => s.place === p) as s (s.key)}{@render box(s, device === 'phone' ? 360 : 300)}{/each}
  {/each}
{/snippet}

<figure class="drawing {device}" data-testid="ads-drawing-{device}">
  <figcaption><span class="name">{DEVICE_INFO[device].label}</span><span class="count">{n} {plan ? (n === 1 ? 'place' : 'places') : n === 1 ? 'ad' : 'ads'}</span></figcaption>
  <div class="frame" role="group" aria-label="{PAGE_INFO[page].label} on a {DEVICE_INFO[device].one}">
    <span class="bar" aria-hidden="true"></span>
    <div class="sheet">
      {#if page === 'post'}
        {#each of('postTop') as s (s.key)}{@render box(s)}{/each}
        <div class="post">
          <div class="text">
            <span class="title" aria-hidden="true"></span>
            {@render lines(3)}
            {#each of('postText') as s (s.key)}{@render box(s)}{@render lines(2)}{/each}
            {@render lines(1)}
            {#each of('postEnd') as s (s.key)}{@render box(s)}{/each}
          </div>
          <div class="column">{@render column()}</div>
        </div>
      {:else if page === 'home'}
        <span class="hero" aria-hidden="true"></span>
        {#each of('homeTop') as s (s.key)}{@render box(s)}{/each}
        {@render cards(device === 'phone' ? 2 : 3)}
        {#each of('homeMid') as s (s.key)}{@render box(s)}{@render cards(device === 'phone' ? 2 : 3)}{/each}
      {:else if page === 'listing' || page === 'papers'}
        <span class="title" aria-hidden="true"></span>
        {#each of(page === 'listing' ? 'listTop' : 'papersTop') as s (s.key)}{@render box(s)}{/each}
        {@render cards(device === 'phone' ? 3 : 6)}
        {#each of(page === 'listing' ? 'listEnd' : 'papersEnd') as s (s.key)}{@render box(s)}{/each}
        {#if page === 'listing'}<span class="pager" aria-hidden="true"><i></i><i></i><i></i></span>{/if}
      {:else}
        <span class="title" aria-hidden="true"></span>
        {@render lines(4)}{@render lines(3)}{@render lines(4)}
        {#each of(page === 'page' ? 'pageEnd' : 'legalEnd') as s (s.key)}{@render box(s)}{/each}
      {/if}
    </div>
  </div>
</figure>

<style>
  .drawing { margin: 0; min-width: 0; display: grid; gap: 0.5rem; align-content: start; }
  figcaption { display: flex; align-items: baseline; justify-content: space-between; gap: 0.5rem; font-size: var(--fs-small); }
  .name { font-weight: 600; }
  .count { color: var(--t-text-muted); font-variant-numeric: tabular-nums; }
  .frame { border: 1px solid var(--t-border); border-radius: 12px; background: var(--t-surface-strong); overflow: hidden; }
  .phone .frame { border-radius: 18px; }
  .bar { display: block; height: 0.875rem; border-bottom: 1px solid var(--t-hairline); background: var(--t-hover); }
  .phone .bar { height: 0.75rem; }
  .sheet { display: grid; justify-items: center; gap: 0.75rem; padding: 0.875rem 1.25rem 1.25rem; }
  .phone .sheet { padding: 0.75rem 0.75rem 1rem; gap: 0.625rem; }
  .post { width: 100%; display: grid; gap: 0.75rem 1.25rem; grid-template-columns: minmax(0, 1fr) minmax(0, 32%); }
  .phone .post { grid-template-columns: minmax(0, 1fr); }
  .text, .column { display: grid; justify-items: center; align-content: start; gap: 0.625rem; min-width: 0; }
  .phone .column { border-top: 1px dashed var(--t-border); padding-top: 0.625rem; margin-top: 0.25rem; }
  .cap { justify-self: start; font-size: var(--fs-caption); line-height: 1.2; color: var(--t-text-muted); }

  /* the page itself: quiet shapes, never as strong as an ad */
  .title, .hero, .mod, .lines i, .cards i, .pager i { background: var(--t-selected); }
  .title { justify-self: start; width: 58%; height: 0.625rem; border-radius: 3px; }
  .hero { width: 100%; height: 3rem; border-radius: 6px; }
  .mod { width: 100%; height: 1.125rem; border-radius: 5px; }
  .lines { width: 100%; display: grid; gap: 0.3125rem; }
  .lines i { height: 0.25rem; border-radius: 2px; }
  .lines i:last-child:not(:first-child) { width: 72%; }
  .cards { width: 100%; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.5rem; }
  .phone .cards { grid-template-columns: minmax(0, 1fr); gap: 0.375rem; }
  .cards i { height: 2.25rem; border-radius: 6px; }
  .phone .cards i { height: 1.5rem; }
  .pager { display: flex; gap: 0.3125rem; }
  .pager i { width: 0.875rem; height: 0.5rem; border-radius: 3px; }

  /* an ad: its size and whose it is */
  .ad {
    max-width: 100%; min-width: 4.25rem; padding: 0 0.25rem; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0; overflow: hidden;
    font: inherit; font-size: var(--fs-caption); line-height: 1.25; text-align: center; color: var(--t-text); background: var(--t-accent-soft); border: 1px solid var(--t-accent); border-radius: 5px;
  }
  .ad.low { flex-direction: row; gap: 0.375rem; }
  .size { font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .who { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .none { background: transparent; border: 1px dashed var(--t-border); color: var(--t-text-muted); }
  button.ad { cursor: pointer; }
  button.ad:hover { background: var(--t-accent-fill); color: var(--t-accent-text); }
  button.ad:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  @media (prefers-reduced-motion: no-preference) {
    .ad { animation: mbx-fade var(--dur-small) var(--ease-move) backwards; }
  }
</style>
