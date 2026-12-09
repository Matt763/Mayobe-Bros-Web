<script lang="ts">
  // The publish question (native <dialog>, shown with showModal: the page behind is inert). It lists the build's
  // errors (they block; each one is a button that closes the dialog and moves to its field, as in the Checks panel)
  // and its warnings; with warnings a written reason of 10+ characters is needed, which goes with the publish request
  // into the commit and the activity log. Focus starts on the first thing to do and stays inside (Tab wraps); Escape,
  // Cancel and a lock of the app cancel, except while the publish is on its way.
  import { onMount, tick } from 'svelte';
  import { locked } from '../lib/stores';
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

  let dialog: HTMLDialogElement | undefined = $state();
  let reasonEl: HTMLTextAreaElement | undefined = $state();
  let tried = $state(false);
  let done = false;
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;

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

  function close(ok: boolean) {
    if (done) return;
    done = true;
    if (dialog?.open) dialog.close();
    if (!ok && before?.isConnected) before.focus({ preventScroll: true });
  }

  function cancel() {
    if (busy) return;
    close(false);
    onCancel();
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
    close(true);
    onCancel();
    onPick(it.field, it.line);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Tab' || !dialog) return;
    const f = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), textarea:not([disabled]), a[href]')];
    if (!f.length) return;
    const first = f[0];
    const last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  onMount(() => {
    dialog?.showModal();
    // the first thing to do: the reason when one is needed, else the first error, else Publish
    const target = needReason && !errors.length ? reasonEl : dialog?.querySelector<HTMLElement>(errors.length ? '.item' : '[data-publish]');
    target?.focus();
    const off = locked.subscribe((v) => {
      if (v && !busy) cancel();
    });
    return () => {
      off();
      if (dialog?.open) dialog.close();
    };
  });
</script>

<dialog bind:this={dialog} class="publish" aria-labelledby="pd-title" aria-describedby="pd-sum"
  oncancel={(e) => { e.preventDefault(); cancel(); }} onkeydown={onKey}>
  <h2 id="pd-title">{PUBLISH_TEXT.dialogTitle(title || 'Untitled post')}</h2>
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
    <p class={busy ? 'status' : 'form-error'} role={busy ? 'status' : 'alert'} data-testid="publish-message">{message}</p>
  {/if}

  <div class="row">
    <button type="button" class="btn btn-secondary" onclick={cancel} disabled={busy}>Cancel</button>
    <button type="button" class="btn btn-primary" data-publish onclick={publish} disabled={busy || errors.length > 0}
      aria-describedby={errors.length ? 'pd-sum' : undefined}>{busy ? 'Publishing' : PUBLISH_TEXT.publish}</button>
  </div>
</dialog>

<style>
  .publish {
    width: min(40rem, calc(100vw - 2rem)); max-height: calc(100vh - 3rem); overflow: auto; padding: 1.75rem; color: var(--text);
    background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: 0 18px 50px rgb(4 12 32 / 0.35);
  }
  .publish::backdrop { background: rgb(4 10 24 / 0.55); }
  h2 { margin: 0 0 0.35rem; font-size: 1.25rem; line-height: 1.3; overflow-wrap: anywhere; }
  h3 { margin: 1rem 0 0.4rem; font-size: 0.875rem; font-weight: 700; color: var(--text-3); }
  .err-h { color: var(--err); }
  .sum { margin: 0; color: var(--text-2); }
  .lead { margin: 0 0 0.5rem; font-size: 0.875rem; color: var(--text-2); }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.35rem; max-height: 16rem; overflow: auto; }
  .item {
    display: grid; gap: 0.1rem; width: 100%; text-align: left; padding: 0.45rem 0.6rem; font: inherit; font-size: 0.875rem;
    color: var(--text-2); background: var(--surface); border: 1px solid var(--line-soft); border-left: 3px solid var(--line);
    border-radius: 8px; cursor: pointer; overflow-wrap: anywhere;
  }
  .item:hover:not(:disabled) { background: var(--bg-alt); }
  .item.err { border-left-color: var(--err); }
  .where { font-size: 0.75rem; font-weight: 700; color: var(--text-3); }
  .err .where { color: var(--err); }
  .reason { margin-top: 1rem; }
  .reason textarea { width: 100%; }
  .row { display: flex; justify-content: flex-end; gap: 0.75rem; margin-top: 1.25rem; }
  .form-error, .status { margin-top: 1rem; }
</style>
