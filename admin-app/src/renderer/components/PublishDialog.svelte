<script lang="ts">
  // The publish question, on the app's Dialog (native <dialog>, the page behind is inert). It lists the build's errors
  // (they block; each one is a button that closes the dialog and moves to its field, as in the Checks panel) and its
  // warnings; with warnings a written reason of 10+ characters is needed, which goes with the publish request into the
  // commit and the activity log. Focus starts on the first thing to do and stays inside (Tab wraps); Escape, Cancel and
  // a lock of the app cancel, except while the publish is on its way.
  import { tick } from 'svelte';
  import Dialog from '../ui/Dialog.svelte';
  import Button from '../ui/Button.svelte';
  import Loader from '../ui/Loader.svelte';
  import { FIELD_NAMES, type CheckField, type CheckItem as Item } from '../lib/checks';
  import { PUBLISH_TEXT, REASON_MIN, reasonLength } from '../lib/publish';

  let {
    title,
    errors,
    warnings,
    message = '',
    busy = false,
    reason = $bindable(''),
    onPublish,
    onCancel,
    onPick,
  }: {
    title: string;
    errors: Item[];
    warnings: Item[];
    /** A refusal or a save that did not finish (role=alert), or the step under way while busy. */
    message?: string;
    busy?: boolean;
    reason?: string;
    onPublish: () => void;
    onCancel: () => void;
    onPick: (field: CheckField, line?: number) => void;
  } = $props();

  let dlg: Dialog | undefined = $state();
  let reasonEl: HTMLTextAreaElement | undefined = $state();
  let tried = $state(false);

  const n = $derived(reasonLength(reason));
  const needReason = $derived(warnings.length > 0);
  const reasonError = $derived(tried && needReason && n < REASON_MIN ? PUBLISH_TEXT.reasonShort : '');
  const summary = $derived(
    errors.length
      ? `${errors.length} ${errors.length === 1 ? 'error' : 'errors'}, ${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}. ${PUBLISH_TEXT.fixErrors}`
      : warnings.length
        ? `${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}.`
        : PUBLISH_TEXT.noErrors,
  );

  /** The first thing to do: the reason when one is needed, else the first error, else Publish. */
  function first(): HTMLElement | undefined {
    if (needReason && !errors.length) return reasonEl;
    return document.querySelector<HTMLElement>(errors.length ? '.publish-dlg .item' : '.publish-dlg [data-publish]') ?? undefined;
  }

  function cancel() {
    if (busy) return;
    dlg?.close(true); // calls onCancel
  }

  async function publish() {
    if (busy || errors.length) return;
    tried = true;
    if (needReason && n < REASON_MIN) {
      await tick();
      reasonEl?.focus();
      return;
    }
    onPublish();
  }

  function pick(it: Item) {
    if (busy) return;
    dlg?.close(false);
    onCancel();
    onPick(it.field, it.line);
  }
</script>

<Dialog bind:this={dlg} class="publish-dlg" title={PUBLISH_TEXT.dialogTitle(title || 'Untitled post')} titleId="pd-title" describedBy="pd-sum"
  {onCancel} canCancel={() => !busy} initial={first}>
  <p id="pd-sum" class="sum">{summary}</p>

  {#if errors.length}
    <h3 class="err-h" id="pd-errors">Errors (the build would stop)</h3>
    <ul aria-labelledby="pd-errors">
      {#each errors as it, i (i + it.m)}
        <li><button type="button" class="item err" onclick={() => pick(it)} disabled={busy}>
          <span class="where">{FIELD_NAMES[it.field]}{it.line ? `, line ${it.line}` : ''}</span>
          <span class="msg">{it.m}</span>
        </button></li>
      {/each}
    </ul>
  {/if}

  {#if warnings.length}
    <h3 id="pd-warnings">Warnings</h3>
    <p class="lead">{PUBLISH_TEXT.warningsLead}</p>
    <ul aria-labelledby="pd-warnings">
      {#each warnings as it, i (i + it.m)}
        <li><button type="button" class="item" onclick={() => pick(it)} disabled={busy}>
          <span class="where">{FIELD_NAMES[it.field]}{it.line ? `, line ${it.line}` : ''}</span>
          <span class="msg">{it.m}</span>
        </button></li>
      {/each}
    </ul>
    {#if !errors.length}
      <div class="field reason">
        <label for="pd-reason">{PUBLISH_TEXT.reasonLabel}</label>
        <textarea id="pd-reason" rows="3" bind:this={reasonEl} bind:value={reason} disabled={busy} maxlength="500"
          aria-describedby="pd-reason-hint pd-reason-count{reasonError ? ' pd-reason-err' : ''}" aria-invalid={reasonError ? 'true' : undefined}></textarea>
        <p class="hint" id="pd-reason-hint">{PUBLISH_TEXT.reasonHint}</p>
        <p class="hint count" id="pd-reason-count" class:over={n < REASON_MIN}>{n} of at least {REASON_MIN} characters</p>
        {#if reasonError}<p class="field-error" id="pd-reason-err">{reasonError}</p>{/if}
      </div>
    {/if}
  {/if}

  {#if message}
    <p class={busy ? 'status' : 'form-error'} role={busy ? 'status' : 'alert'} data-testid="publish-message">{#if busy}<Loader label="" size="sm" inline status={false} class="pd-load" />{/if}{message}</p>
  {/if}

  {#snippet actions()}
    <Button variant="secondary" onclick={cancel} disabled={busy}>Cancel</Button>
    <Button variant="primary" icon="circle-check" data-publish onclick={publish} disabled={busy || errors.length > 0}
      aria-describedby={errors.length ? 'pd-sum' : undefined}>{busy ? 'Publishing' : PUBLISH_TEXT.publish}</Button>
  {/snippet}
</Dialog>

<style>
  :global(dialog.ui-dialog.publish-dlg) { width: min(40rem, calc(100vw - 2rem)); max-height: calc(100vh - 3rem); overflow: auto; }
  h3 { margin: 1rem 0 0.4rem; font-size: 0.75rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--t-text-muted); }
  .err-h { color: var(--t-danger); }
  .sum { margin: 0; color: var(--t-text); }
  .lead { margin: 0 0 0.5rem; font-size: 0.875rem; color: var(--t-text); }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.35rem; max-height: 16rem; overflow: auto; }
  .item {
    display: grid; gap: 0.1rem; width: 100%; text-align: left; padding: 0.5rem 0.65rem; font: inherit; font-size: 0.875rem;
    color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-hairline); border-left: 3px solid var(--t-warn);
    border-radius: 10px; cursor: pointer; overflow-wrap: anywhere;
  }
  .item:hover:not(:disabled) { background: var(--t-accent-soft); }
  .item:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .item.err { border-left-color: var(--t-danger); }
  .where { font-size: 0.75rem; font-weight: 700; color: var(--t-text-muted); }
  .err .where { color: var(--t-danger); }
  .reason { margin-top: 1rem; }
  .reason textarea { width: 100%; }
  .form-error, .status { margin-top: 1rem; }
  .status { display: flex; align-items: center; gap: 0.6rem; min-height: 28px; }
</style>
