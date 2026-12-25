<script lang="ts">
  // "Add an ad": where it is from, and one box for its tag. What is pasted is read at once (lib/ads.ts readAd, the websites' own
  // reading) and shown as what it became; nothing of it is ever run, framed or drawn. An Adcash banner's tag does not say its
  // size, another platform's may not either: then the size is asked for. The box empties after each ad and stays open, so five ads
  // are five pastes. The pasted text lives in this box only, until it is read.
  import { tick } from 'svelte';
  import { ADS_TEXT as T, NO_SIZE, adName, addAd, fitsLine, makeAd, readAd, type Ads, type Platform, type ReadAd } from '../../lib/ads';
  import { describedBy } from '../../lib/focus';
  import Button from '../../ui/Button.svelte';
  import AdShape from './AdShape.svelte';
  import Choices from './Choices.svelte';

  let { ads, siteKind, first, onadd, ondone, ongo, oncheck }: {
    ads: Ads;
    siteKind: string;
    /** the list is empty: this is the whole part, with nothing to go back to */
    first: boolean;
    onadd: (next: Ads) => void;
    ondone: () => void;
    /** the tag belongs to another part of the screen */
    ongo: (part: 'auto' | 'video') => void;
    /** the platform wants to check the website first */
    oncheck: () => void;
  } = $props();

  const PLATFORMS = (['adsterra', 'adcash', 'other'] as const).map((id) => ({ id, label: T.platforms[id] }));
  let platform = $state<Platform>('adsterra');
  let text = $state('');
  let name = $state('');
  let size = $state('');
  let read = $state.raw<ReadAd | null>(null);
  let problem = $state<{ field: 'size' | 'name' | 'tag'; reason: string } | null>(null);
  let said = $state('');
  let area: HTMLTextAreaElement | undefined = $state();
  let nameBox: HTMLInputElement | undefined = $state();

  const sizes = $derived(read?.ok && read.kind !== 'ready' ? read.sizes : []);
  const made = $derived(read?.ok ? makeAd(read, { size, name }) : null);
  const refused = $derived(read && !read.ok ? read : null);

  /** The box takes the focus (the link "Add an ad" of the steps leads here). */
  export function focus() {
    area?.focus({ preventScroll: true });
  }
  function look() {
    problem = null;
    size = '';
    read = text.trim() ? readAd(text, platform) : null;
    // the tag itself says whose it is, whichever of the two was chosen
    if (read?.ok && read.kind !== 'other') platform = read.kind === 'adcash' || read.unit.network === 'adcash' ? 'adcash' : 'adsterra';
  }
  function choose(p: Platform) {
    platform = p;
    look();
  }
  async function add() {
    if (!read?.ok) return;
    const m = makeAd(read, { size, name });
    if (!m.ok) {
      problem = m;
      if (m.field === 'name') nameBox?.focus();
      return;
    }
    const r = addAd(ads, m.unit);
    if (!r.ok) {
      problem = { field: 'tag', reason: r.reason };
      return;
    }
    onadd(r.ads);
    said = `Added: ${adName(m.unit)}. Paste the next one, or press ${T.done}.`;
    text = '';
    size = '';
    read = null;
    problem = null;
    await tick();
    area?.focus();
  }
</script>

<div class="add" class:first data-testid="ads-add">
  <Choices name="ads-platform" label={T.platform} options={PLATFORMS} value={platform} onchange={choose} data-testid="ads-platform" />

  {#if platform === 'other'}
    <div class="field">
      <label for="ads-add-name">{T.nameLabel}</label>
      <input id="ads-add-name" type="text" maxlength="30" autocomplete="off" spellcheck="false" bind:this={nameBox} bind:value={name} oninput={() => (problem = null)}
        aria-invalid={problem?.field === 'name' ? 'true' : undefined} aria-describedby={describedBy('ads-add-name-h', problem?.field === 'name' && 'ads-add-name-e')} />
      <p class="hint" id="ads-add-name-h">{T.nameHint}</p>
      {#if problem?.field === 'name'}<p class="field-error" id="ads-add-name-e" data-testid="ads-add-name-error">{problem.reason}</p>{/if}
    </div>
  {/if}

  <div class="field">
    <label for="ads-add-tag">{T.tagLabel}</label>
    <textarea id="ads-add-tag" class="paste" rows="4" maxlength="2100" spellcheck="false" autocomplete="off" autocapitalize="off" bind:this={area} bind:value={text} oninput={look}
      aria-invalid={refused || problem?.field === 'tag' ? 'true' : undefined} aria-describedby={describedBy('ads-add-hint', (refused || problem?.field === 'tag') && 'ads-add-reason')} data-testid="ads-add-tag"></textarea>
    <p class="hint" id="ads-add-hint">{T.tagHint[platform]}</p>
  </div>

  <!-- what the tag became, or why it is not taken -->
  <div role="status" class="answer">
    {#if refused}
      <p class="field-error" id="ads-add-reason" data-testid="ads-add-reason">{refused.reason}</p>
    {:else if problem?.field === 'tag'}
      <p class="field-error" id="ads-add-reason" data-testid="ads-add-reason">{problem.reason}</p>
    {:else if read?.ok}
      <div class="became" data-testid="ads-add-read">
        {#if made?.ok}
          <AdShape ad={made.unit} />
          <p><strong>{adName(made.unit)}</strong><span>{fitsLine(ads, made.unit, siteKind)}</span></p>
        {:else}
          <p><strong>{read.kind === 'adcash' ? `Adcash banner, zone ${read.zone}` : 'The tag is read'}</strong><span>{sizes.length && !size ? (read.kind === 'adcash' ? T.sizeAdcash : T.sizeOther) : T.nameLabel}</span></p>
        {/if}
      </div>
    {:else if said}
      <p class="said" data-testid="ads-add-said">{said}</p>
    {/if}
  </div>
  {#if refused?.part}<div><Button size="sm" variant="secondary" data-testid="ads-add-go" onclick={() => ongo(refused!.part!)}>{T.goAuto}</Button></div>{/if}
  {#if refused?.asOther}<div><Button size="sm" variant="secondary" data-testid="ads-add-other" onclick={() => choose('other')}>{T.readAsOther}</Button></div>{/if}

  {#if sizes.length}
    <div>
      <Choices name="ads-size" label={read?.ok && read.kind === 'adcash' ? T.sizeAdcash : T.sizeOther} value={size} data-testid="ads-sizes" invalid={problem?.field === 'size' ? 'ads-add-size-e' : ''}
        options={[...sizes.map((s) => ({ id: s, label: s })), ...(read?.ok && read.kind === 'other' ? [{ id: NO_SIZE, label: T.noSize }] : [])]} onchange={(s) => { size = s; problem = null; }} />
      {#if problem?.field === 'size'}<p class="field-error" id="ads-add-size-e">{problem.reason}</p>{/if}
    </div>
  {/if}
  {#if read?.ok && read.kind === 'other' && read.pageWide}<p class="hint" data-testid="ads-add-wide">{T.pageWide}</p>{/if}

  <div class="acts">
    <Button variant="secondary" icon="plus" disabled={!read?.ok} data-testid="ads-add-save" onclick={add}>{T.addThis}</Button>
    {#if !first}<Button variant="ghost" data-testid="ads-add-done" onclick={ondone}>{T.done}</Button>{/if}
    {#if platform === 'other'}<Button variant="ghost" data-testid="ads-add-check" onclick={oncheck}>{T.checkAdd}</Button>{/if}
  </div>
</div>

<style>
  .add { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; padding: 1.25rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); background: var(--t-surface-strong); }
  .field { margin: 0; gap: 0.375rem; }
  .field input { max-width: 22rem; }
  .paste { min-height: 6rem; font-family: var(--font-mono); font-size: 0.8125rem; background: var(--t-surface); }
  .answer:empty { display: none; }
  .answer p { margin: 0; }
  .became { display: flex; align-items: center; gap: 0.875rem; }
  .became p { display: grid; gap: 0.125rem; }
  .became span { font-size: 0.875rem; color: var(--t-text-muted); }
  .said { font-size: 0.9375rem; font-weight: 500; color: var(--t-ok); }
  .acts { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
  @media (max-width: 40rem) { .add { padding: 1rem; } }
  @media (prefers-reduced-motion: no-preference) {
    .add:not(.first) { animation: mbx-fade var(--dur-small) var(--ease-move) backwards; }
    .became { animation: mbx-rise var(--dur-small) var(--ease) backwards; }
  }
</style>
