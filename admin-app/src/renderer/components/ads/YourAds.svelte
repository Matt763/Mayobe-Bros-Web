<script lang="ts">
  // "Your ads": each ad once, with its platform, its size, which one it is (shortened) and in how many places it stands; the form
  // that adds one; the lines some platforms look for on a website before they give it ads; and what is missing. Removing an ad that
  // is in use asks first; "Replace tag" swaps an ad's tag in its own spot (ReplaceTag.svelte).
  import { tick } from 'svelte';
  import { ADS_TEXT as T, POOL_MAX, VERIFY_MAX, addCheck, adName, factsOf, idOf, missing, readCheck, removeAd, removeCheck, removeText, usage, useLine, type Ads, type Unit } from '../../lib/ads';
  import { describedBy } from '../../lib/focus';
  import Button from '../../ui/Button.svelte';
  import Icon from '../../ui/Icon.svelte';
  import ConfirmDialog from '../../screens/ConfirmDialog.svelte';
  import AdShape from './AdShape.svelte';
  import AddAd from './AddAd.svelte';
  import Part from './Part.svelte';
  import ReplaceTag from './ReplaceTag.svelte';

  let { ads, live, siteKind, errors, onchange, ongo }: {
    ads: Ads;
    /** ads are on, on the website itself (not only on this screen) */
    live: boolean;
    siteKind: string;
    errors: string[];
    onchange: (next: Ads) => void;
    ongo: (part: 'auto' | 'video') => void;
  } = $props();

  let adding = $state(false);
  let form: ReturnType<typeof AddAd> | undefined = $state();
  let ask = $state.raw<Unit | null>(null);
  let replacing = $state(''); // the ad whose new tag is being pasted, by its id
  let checking = $state(false);
  let checkText = $state('');
  let checkError = $state('');
  let said = $state('');

  const empty = $derived(ads.pool.length === 0);
  const use = $derived(usage(ads, siteKind));
  const advice = $derived(missing(ads, siteKind));

  /** Opens the form and puts the focus in its box. */
  export async function add() {
    adding = true;
    await tick();
    form?.focus();
  }
  async function done() {
    adding = false;
    await tick();
    document.getElementById('ads-add-open')?.focus({ preventScroll: true });
  }
  function remove(u: Unit) {
    ask = null;
    onchange(removeAd(ads, idOf(u)));
    said = `Removed: ${adName(u)}.`;
  }
  const swapButton = (id: string) => [...document.querySelectorAll<HTMLElement>('[data-swap]')].find((b) => b.dataset.swap === id);
  async function endReplace(id: string) {
    replacing = '';
    await tick();
    swapButton(id)?.focus({ preventScroll: true });
  }
  function replaced(next: Ads, u: Unit) {
    onchange(next);
    said = `Replaced: ${adName(u)}, ${factsOf(u).id}.`;
    void endReplace(idOf(u));
  }
  function wantsRemove(u: Unit) {
    const n = use.get(idOf(u));
    if (n && n.phone + n.desktop > 0) ask = u;
    else remove(u);
  }

  async function startCheck() {
    checking = true;
    checkText = '';
    checkError = '';
    await tick();
    document.getElementById('ads-check')?.focus();
  }
  async function endCheck() {
    checking = false;
    checkText = '';
    checkError = '';
    await tick();
    document.getElementById('ads-check-open')?.focus({ preventScroll: true });
  }
  function saveCheck(e: Event) {
    e.preventDefault();
    const r = readCheck(checkText);
    const a = r.ok ? addCheck(ads, r.line) : r;
    if (!a.ok) {
      checkError = a.reason;
      document.getElementById('ads-check')?.focus();
      return;
    }
    onchange(a.ads);
    said = `Site check line added${r.ok ? `: ${r.line.name}` : ''}.`;
    void endCheck();
  }
</script>

<Part id="pool" title={T.poolTitle} lead={T.poolLead} {errors}>
  {#snippet side()}
    {#if !empty && !adding}<Button variant="secondary" icon="plus" id="ads-add-open" disabled={ads.pool.length >= POOL_MAX} data-testid="ads-add-open" onclick={add}>{T.addAd}</Button>{/if}
  {/snippet}

  {#if empty || adding}
    <AddAd bind:this={form} {ads} {siteKind} first={empty} onadd={(next) => { adding = true; onchange(next); }} ondone={done} {ongo} oncheck={startCheck} />
  {/if}

  {#if !empty}
    <ul class="rows" data-testid="ads-list">
      {#each ads.pool as u (idOf(u))}
        {@const f = factsOf(u)}
        {@const n = useLine(ads, u, use.get(idOf(u)), siteKind, live)}
        <li class="row" data-testid="ads-row">
          <AdShape ad={u} />
          <p class="what"><span class="kind">{f.kind}</span><span class="who">{f.platform} <span class="id">{f.id}</span></span></p>
          <p class="use"><span class="line">{n.line}</span><span class="detail">{n.detail}</span></p>
          <div class="row-acts">
            <Button size="sm" variant="ghost" aria-label="{T.replace}: {adName(u)}, {f.id}" aria-expanded={replacing === idOf(u)} data-swap={idOf(u)} data-testid="ads-replace" onclick={() => (replacing = replacing === idOf(u) ? '' : idOf(u))}>{T.replace}</Button>
            <Button size="sm" variant="ghost" aria-label="{T.remove}: {adName(u)}, {f.id}" data-testid="ads-remove" onclick={() => wantsRemove(u)}>{T.remove}</Button>
          </div>
          {#if replacing === idOf(u)}<ReplaceTag {ads} unit={u} ontake={replaced} oncancel={() => endReplace(idOf(u))} />{/if}
        </li>
      {/each}
    </ul>
  {/if}

  {#if advice.length}
    <div class="missing" data-testid="ads-missing">
      <h3>{T.missingTitle}</h3>
      <ul>{#each advice as line (line)}<li>{line}</li>{/each}</ul>
    </div>
  {/if}

  <p class="pupils"><Icon name="shield-check" size={18} /><span>{T.pupils}</span></p>

  <div class="checks">
    {#if ads.verify.length}
      <h3 id="ads-checks-h">{T.checkTitle}</h3>
      <ul class="rows" aria-labelledby="ads-checks-h" data-testid="ads-checks">
        {#each ads.verify as v, i (`${v.name} ${v.content}`)}
          <li class="row">
            <p class="what"><span class="kind">{v.name}</span><span class="who id">{v.content}</span></p>
            <Button size="sm" variant="ghost" aria-label="{T.remove}: {T.checkLabel.toLowerCase()} {v.name}" onclick={() => { onchange(removeCheck(ads, i)); said = `Site check line removed: ${v.name}.`; }}>{T.remove}</Button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if checking}
      <form class="check-form" onsubmit={saveCheck}>
        <label for="ads-check">{T.checkLabel}</label>
        <input id="ads-check" class="mono" type="text" maxlength="400" autocomplete="off" spellcheck="false" bind:value={checkText} oninput={() => (checkError = '')}
          aria-invalid={checkError ? 'true' : undefined} aria-describedby={describedBy('ads-check-h', checkError && 'ads-check-e')} />
        <p class="hint" id="ads-check-h">{T.checkHint}</p>
        {#if checkError}<p class="field-error" id="ads-check-e" role="alert">{checkError}</p>{/if}
        <div class="acts">
          <Button type="submit" size="sm" variant="secondary">{T.checkSave}</Button>
          <Button size="sm" variant="ghost" onclick={endCheck}>{T.cancel}</Button>
        </div>
      </form>
    {:else if ads.verify.length < VERIFY_MAX}
      <div class="open-check"><Button size="sm" variant="ghost" icon="plus" id="ads-check-open" data-testid="ads-check-open" onclick={startCheck}>{T.checkAdd}</Button></div>
    {/if}
  </div>
  <p class="visually-hidden" role="status" data-testid="ads-pool-said">{said}</p>
</Part>

{#if ask}
  {@const u = ask}
  <ConfirmDialog title="Remove {adName(u)}?" text={removeText(ads, use.get(idOf(u)))} confirmLabel={T.remove} onConfirm={() => remove(u)} onCancel={() => (ask = null)} />
{/if}

<style>
  .rows { list-style: none; margin: 0; padding: 0; }
  .row { display: grid; grid-template-columns: auto minmax(0, 1fr) minmax(0, 16rem) auto; align-items: center; gap: 0.25rem 1rem; padding: 0.625rem 0; border-top: 1px solid var(--t-hairline); }
  .row-acts { display: flex; justify-content: flex-end; }
  .checks .row { grid-template-columns: minmax(0, 1fr) auto; }
  .row:first-child { border-top: 0; }
  p { margin: 0; }
  .what, .use { display: grid; gap: 0.0625rem; min-width: 0; }
  .kind { font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .who, .detail { font-size: var(--fs-small); color: var(--t-text-muted); overflow-wrap: anywhere; }
  .id { font-variant-numeric: tabular-nums; }
  .line { font-size: 0.875rem; font-weight: 500; font-variant-numeric: tabular-nums; }
  h3 { margin: 0; font-size: 0.875rem; font-weight: 600; }
  .missing { display: grid; gap: 0.375rem; padding: 0.875rem 1rem; border-radius: var(--radius-sm); background: var(--t-hover); }
  .missing ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 0.25rem; font-size: 0.875rem; }
  .pupils { display: flex; align-items: flex-start; gap: 0.625rem; max-width: 46rem; font-size: 0.875rem; }
  .pupils :global(.icon) { margin-top: 0.125rem; color: var(--t-text-muted); }
  .checks { display: grid; gap: 0.5rem; }
  .open-check { margin-left: -0.75rem; }
  .check-form { display: grid; gap: 0.5rem; }
  .check-form label { font-size: 0.875rem; font-weight: 500; }
  .mono { font-family: var(--font-mono); font-size: 0.8125rem; }
  .acts { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  @media (max-width: 40rem) {
    .row { grid-template-columns: auto minmax(0, 1fr) auto; }
    .use { grid-column: 2 / -1; grid-row: 2; }
    .row-acts { grid-column: 2 / -1; grid-row: 3; justify-content: flex-start; margin-left: -0.75rem; }
  }
  @media (prefers-reduced-motion: no-preference) {
    .row { animation: mbx-rise var(--dur-enter) var(--ease) backwards; }
  }
</style>
