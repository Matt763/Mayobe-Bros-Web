<script lang="ts">
  // Unpublish a live post: choose what visitors see at its address (a "back soon" notice, an "under review" notice, or
  // nothing) and, for a notice, an optional one-sentence public note. Same dialog rules as ConfirmDialog: focus starts
  // on Cancel, Escape / Cancel / a lock of the app cancel, exactly one of onConfirm or onCancel is called.
  import Dialog from '../ui/Dialog.svelte';
  import Button from '../ui/Button.svelte';
  import { PUBLISH_TEXT, noteLength, type UnpublishMode } from '../lib/publish';

  let { title, text = PUBLISH_TEXT.unpublishText, onConfirm, onCancel }: {
    title: string;
    /** What happens, in one sentence (the posts list says it for several posts at once). */
    text?: string;
    onConfirm: (mode: UnpublishMode, note: string) => void;
    onCancel: () => void;
  } = $props();

  const uid = `ud-${Math.random().toString(36).slice(2, 8)}`;
  const MODES: UnpublishMode[] = ['updating', 'review', 'removed'];
  let dlg: Dialog | undefined = $state();
  let cancelBtn: HTMLButtonElement | undefined = $state();
  let mode = $state<UnpublishMode>('updating');
  let note = $state('');
  const limit = PUBLISH_TEXT.unpublishNoteLimit;
  const used = $derived(noteLength(note));
  const tooLong = $derived(used > limit);
  const hasMarkup = $derived(/[<>]/.test(note));
  const problem = $derived(tooLong ? `Note can have at most ${limit} characters.` : hasMarkup ? 'Note cannot hold < or >.' : '');

  function yes() {
    if (problem) return;
    dlg?.close(false);
    onConfirm(mode, mode === 'removed' ? '' : note);
  }
</script>

<Dialog bind:this={dlg} {title} describedBy="{uid}-text" {onCancel} initial={() => cancelBtn} class="unpublish-dialog">
  <p class="text" id="{uid}-text">{text}</p>
  <fieldset class="modes">
    <legend>{PUBLISH_TEXT.unpublishChoose}</legend>
    {#each MODES as m (m)}
      <label class="mode" class:on={mode === m}>
        <input type="radio" name="{uid}-mode" value={m} checked={mode === m} onchange={() => (mode = m)} />
        <span class="mode-text">
          <span class="mode-label">{PUBLISH_TEXT.unpublishModes[m].label}</span>
          <span class="mode-hint">{PUBLISH_TEXT.unpublishModes[m].hint}</span>
        </span>
      </label>
    {/each}
  </fieldset>
  {#if mode !== 'removed'}
    <div class="field note-field">
      <div class="label-row">
        <label for="{uid}-note">{PUBLISH_TEXT.unpublishNote}</label>
        <span class="count" class:over={tooLong}>{used} of {limit}</span>
      </div>
      <input id="{uid}-note" type="text" bind:value={note} autocomplete="off" aria-describedby="{uid}-note-hint{problem ? ` ${uid}-note-err` : ''}" aria-invalid={problem ? 'true' : undefined} />
      <p class="hint" id="{uid}-note-hint">{PUBLISH_TEXT.unpublishNoteHint}</p>
      {#if problem}<p class="field-error" id="{uid}-note-err" role="alert">{problem}</p>{/if}
    </div>
  {/if}
  {#snippet actions()}
    <Button variant="secondary" bind:el={cancelBtn} onclick={() => dlg?.close(true)}>Cancel</Button>
    <Button variant="danger" onclick={yes} aria-disabled={problem ? 'true' : undefined}>{PUBLISH_TEXT.unpublishConfirm}</Button>
  {/snippet}
</Dialog>

<style>
  .text { margin: 0 0 1rem; color: var(--t-text); overflow-wrap: anywhere; }
  .modes { margin: 0 0 1rem; padding: 0; border: 0; display: grid; gap: 0.5rem; min-width: 0; }
  .modes legend { padding: 0; margin-bottom: 0.5rem; font-size: 0.875rem; font-weight: 500; color: var(--t-text); }
  .mode {
    display: flex; gap: 0.75rem; align-items: flex-start; padding: 0.75rem 0.75rem; border: 1px solid var(--t-border);
    border-radius: var(--radius-sm); cursor: pointer; transition: background-color 0.18s, border-color 0.18s;
  }
  .mode:hover { background: var(--t-accent-soft); }
  .mode.on { border-color: var(--t-accent-fill); background: var(--t-accent-soft); }
  .mode:has(input:focus-visible) { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .mode input { margin: 0.25rem 0 0; width: 1.05rem; height: 1.05rem; flex: none; accent-color: var(--t-accent-fill); }
  .mode-text { display: grid; gap: 0.125rem; min-width: 0; }
  .mode-label { font-weight: 500; color: var(--t-text); }
  .mode-hint { font-size: 0.8125rem; color: var(--t-text-muted); overflow-wrap: anywhere; }
  .note-field { margin-bottom: 0; }
</style>
