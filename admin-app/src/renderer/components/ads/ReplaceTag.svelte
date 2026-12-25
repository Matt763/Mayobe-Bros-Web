<script lang="ts">
  // "Replace tag" of one ad: a box for its new tag, read at once by the websites' own reading (lib/ads.ts replaceTag). The new tag
  // takes the ad's spot in the list and its places. The pasted text lives in this box only; nothing of it is run, framed or drawn.
  import { onMount } from 'svelte';
  import { ADS_TEXT as T, adName, factsOf, idOf, replaceTag, type Ads, type Unit } from '../../lib/ads';
  import { describedBy } from '../../lib/focus';
  import Button from '../../ui/Button.svelte';
  import AdShape from './AdShape.svelte';

  let { ads, unit, ontake, oncancel }: { ads: Ads; unit: Unit; ontake: (next: Ads, unit: Unit) => void; oncancel: () => void } = $props();

  let text = $state('');
  let area: HTMLTextAreaElement | undefined = $state();
  const read = $derived(text.trim() ? replaceTag(ads, idOf(unit), text) : null);
  const reason = $derived(read && !read.ok ? read.reason : '');

  onMount(() => area?.focus({ preventScroll: true }));
  function take(e: Event) {
    e.preventDefault();
    if (read?.ok) ontake(read.ads, read.unit);
  }
</script>

<form class="replace" onsubmit={take} data-testid="ads-replace-box">
  <div class="field">
    <label for="ads-replace-tag">{T.replaceLabel}<span class="visually-hidden">: {adName(unit)}, {factsOf(unit).id}</span></label>
    <textarea id="ads-replace-tag" rows="3" maxlength="2100" spellcheck="false" autocomplete="off" autocapitalize="off" bind:this={area} bind:value={text}
      onkeydown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); oncancel(); } }}
      aria-invalid={reason ? 'true' : undefined} aria-describedby={describedBy('ads-replace-h', reason && 'ads-replace-e')} data-testid="ads-replace-tag"></textarea>
    <p class="hint" id="ads-replace-h">{T.replaceHint}</p>
  </div>
  <div role="status" class="answer">
    {#if reason}
      <p class="field-error" id="ads-replace-e" data-testid="ads-replace-reason">{reason}</p>
    {:else if read?.ok}
      <div class="became" data-testid="ads-replace-read"><AdShape ad={read.unit} /><p><strong>{adName(read.unit)}</strong><span>{factsOf(read.unit).id}</span></p></div>
    {/if}
  </div>
  <div class="acts">
    <Button type="submit" size="sm" variant="secondary" disabled={!read?.ok} data-testid="ads-replace-save">{T.replace}</Button>
    <Button size="sm" variant="ghost" data-testid="ads-replace-cancel" onclick={oncancel}>{T.cancel}</Button>
  </div>
</form>

<style>
  .replace { grid-column: 1 / -1; display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.75rem; margin: 0.5rem 0; padding: 1rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); background: var(--t-surface-strong); }
  .field { margin: 0; gap: 0.375rem; }
  textarea { font-family: var(--font-mono); font-size: 0.8125rem; background: var(--t-surface); }
  p { margin: 0; }
  .answer:empty { display: none; }
  .became { display: flex; align-items: center; gap: 0.875rem; }
  .became p { display: grid; gap: 0.125rem; }
  .became span { font-size: 0.875rem; color: var(--t-text-muted); }
  .acts { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  @media (prefers-reduced-motion: no-preference) {
    .replace { animation: mbx-fade var(--dur-small) var(--ease-move) backwards; }
  }
</style>
