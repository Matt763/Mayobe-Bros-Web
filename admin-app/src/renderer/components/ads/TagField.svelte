<script lang="ts">
  // The tag of one format that appears by itself, or the address of the video adverts: shown shortened once it is there, with
  // Change and Remove; before that a quiet button that opens the box. What is pasted is read at once (lib/ads.ts), only its fields
  // are handed on, and the box is emptied. Another platform's page-wide tag also needs the platform's name.
  import { tick } from 'svelte';
  import { ADS_TEXT as T, adName, factsOf, makePageTag, readAuto, readVideo, type AutoSlot, type AutoTag, type TagPart, type VideoTag } from '../../lib/ads';
  import { describedBy } from '../../lib/focus';
  import Button from '../../ui/Button.svelte';

  let { id, name, slot, value, onset }: {
    id: string;
    /** what the tag is for, for the buttons' names */
    name: string;
    /** the format; none: the video adverts' address */
    slot?: AutoSlot;
    value: AutoTag | VideoTag | null;
    onset: (tag: AutoTag | VideoTag | null) => void;
  } = $props();

  let open = $state(false);
  let text = $state('');
  let platform = $state('');
  let reason = $state('');
  let nameError = $state('');
  let parts = $state.raw<TagPart[] | null>(null);
  let said = $state('');

  async function start() {
    open = true;
    text = platform = reason = nameError = '';
    parts = null;
    await tick();
    document.getElementById(slot === 'other' ? `${id}-name` : `${id}-box`)?.focus();
  }
  async function close(back = true) {
    open = false;
    text = ''; // the pasted text is not kept
    parts = null;
    if (!back) return;
    await tick();
    document.getElementById(`${id}-open`)?.focus({ preventScroll: true });
  }
  function take(tag: AutoTag | VideoTag) {
    onset(tag);
    said = `Added: ${adName(tag)}.`;
    void close();
  }
  function look() {
    reason = '';
    parts = null;
    if (!text.trim()) return;
    const r = slot ? readAuto(text, slot) : readVideo(text);
    if (!r.ok) reason = r.reason;
    else if ('tag' in r) take(r.tag);
    else parts = r.parts;
  }
  function named() {
    if (!parts) return;
    const r = makePageTag(platform, parts);
    if (r.ok) take(r.tag);
    else {
      nameError = r.reason;
      document.getElementById(`${id}-name`)?.focus();
    }
  }
</script>

<div class="tagfield" data-testid={id}>
  {#if open}
    <div class="edit">
      {#if slot === 'other'}
        <div class="field">
          <label for="{id}-name">{T.nameLabel}</label>
          <input id="{id}-name" type="text" maxlength="30" autocomplete="off" spellcheck="false" bind:value={platform} oninput={() => (nameError = '')} aria-invalid={nameError ? 'true' : undefined}
            aria-describedby={describedBy(nameError && `${id}-name-e`)} />
          {#if nameError}<p class="field-error" id="{id}-name-e">{nameError}</p>{/if}
        </div>
      {/if}
      <div class="field">
        <label for="{id}-box">{slot ? 'Tag' : T.videoLabel}<span class="visually-hidden">: {name}</span></label>
        <textarea id="{id}-box" rows={slot ? 3 : 2} maxlength="2100" spellcheck="false" autocomplete="off" autocapitalize="off" bind:value={text} oninput={look} aria-invalid={reason ? 'true' : undefined}
          aria-describedby={describedBy(!slot && `${id}-h`, reason && `${id}-e`)}></textarea>
        {#if !slot}<p class="hint" id="{id}-h">{T.videoHint}</p>{/if}
        <div role="status">{#if reason}<p class="field-error" id="{id}-e" data-testid="{id}-reason">{reason}</p>{/if}</div>
      </div>
      <div class="acts">
        {#if slot === 'other'}<Button size="sm" variant="secondary" disabled={!parts} onclick={named}>{T.addTag}</Button>{/if}
        <Button size="sm" variant="ghost" onclick={() => close()}>{T.cancel}</Button>
      </div>
    </div>
  {:else if value}
    <p class="has"><span class="kind">{adName(value)}</span><span class="id">{factsOf(value).id}</span></p>
    <Button size="sm" variant="ghost" id="{id}-open" aria-label="{T.change}: {name}" onclick={start}>{T.change}</Button>
    <Button size="sm" variant="ghost" aria-label="{T.remove}: {name}" onclick={() => { onset(null); said = `Removed: ${name}.`; }}>{T.remove}</Button>
  {:else}
    <Button size="sm" variant="secondary" icon="plus" id="{id}-open" aria-label="{slot ? T.addTag : T.videoAdd}: {name}" onclick={start}>{slot ? T.addTag : T.videoAdd}</Button>
  {/if}
  <p class="visually-hidden" role="status">{said}</p>
</div>

<style>
  .tagfield { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.25rem; min-width: 0; }
  .has { margin: 0 0.5rem 0 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 0.5rem; font-size: 0.875rem; }
  .kind { font-weight: 500; }
  .id { font-size: var(--fs-small); color: var(--t-text-muted); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .edit { flex: 1 1 100%; display: grid; gap: 0.75rem; padding: 1rem; border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); background: var(--t-surface-strong); }
  .field { margin: 0; gap: 0.375rem; }
  .field input { max-width: 22rem; }
  textarea { min-height: 0; font-family: var(--font-mono); font-size: 0.8125rem; background: var(--t-surface); }
  .acts { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  @media (prefers-reduced-motion: no-preference) { .edit { animation: mbx-fade var(--dur-small) var(--ease-move) backwards; } }
</style>
