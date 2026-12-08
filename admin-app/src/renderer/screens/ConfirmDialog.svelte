<script lang="ts">
  // A modal question (native <dialog>, shown with showModal: the page behind is inert). Focus starts on Cancel and
  // stays inside (Tab and Shift+Tab wrap); Escape, Cancel and a lock of the app all cancel. Focus goes back to what
  // had it before. Mount it to ask; it calls exactly one of onConfirm or onCancel.
  import { onMount } from 'svelte';
  import { locked } from '../lib/stores';

  let { title, text, confirmLabel, onConfirm, onCancel }: {
    title: string;
    text: string;
    confirmLabel: string;
    onConfirm: () => void;
    onCancel: () => void;
  } = $props();

  let dialog: HTMLDialogElement | undefined = $state();
  let cancelBtn: HTMLButtonElement | undefined = $state();
  let done = false;
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  function finish(ok: boolean) {
    if (done) return;
    done = true;
    if (dialog?.open) dialog.close();
    if (before?.isConnected) before.focus({ preventScroll: true });
    if (ok) onConfirm();
    else onCancel();
  }

  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Tab' || !dialog) return;
    const f = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled])')];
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
    cancelBtn?.focus();
    // the lock overlay must never sit under a modal: a lock cancels the question
    const off = locked.subscribe((v) => {
      if (v) finish(false);
    });
    return () => {
      off();
      if (dialog?.open) dialog.close();
    };
  });
</script>

<dialog bind:this={dialog} class="confirm" aria-labelledby="cd-title" aria-describedby="cd-text"
  oncancel={(e) => { e.preventDefault(); finish(false); }} onclose={() => finish(false)} onkeydown={onKey}>
  <h2 id="cd-title">{title}</h2>
  <p id="cd-text">{text}</p>
  <div class="row">
    <button type="button" class="btn btn-secondary" bind:this={cancelBtn} onclick={() => finish(false)}>Cancel</button>
    <button type="button" class="btn btn-primary danger" onclick={() => finish(true)}>{confirmLabel}</button>
  </div>
</dialog>

<style>
  .confirm {
    width: min(28rem, calc(100vw - 2rem)); padding: 1.75rem; color: var(--text); background: var(--surface);
    border: 1px solid var(--line); border-radius: var(--radius); box-shadow: 0 18px 50px rgb(4 12 32 / 0.35);
  }
  .confirm::backdrop { background: rgb(4 10 24 / 0.55); }
  h2 { margin: 0 0 0.5rem; font-size: 1.25rem; line-height: 1.3; }
  p { margin: 0; color: var(--text-2); }
  .row { display: flex; justify-content: flex-end; gap: 0.75rem; margin-top: 1.5rem; }
  .danger { background: var(--err); color: var(--surface); }
  .danger:hover:not(:disabled) { background: var(--err); filter: brightness(0.92); }
</style>
