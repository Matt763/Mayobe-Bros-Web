<script lang="ts">
  // A modal (native <dialog> shown with showModal: the page behind is inert). Focus starts on `initial` (or the first
  // control) and stays inside (Tab and Shift+Tab wrap); Escape and a lock of the app cancel. Focus goes back to what
  // had it before. Mount it to show; it calls onCancel at most once (and never after the owner closed it on purpose).
  import { onMount, type Snippet } from 'svelte';
  import { locked } from '../lib/stores';

  let { title, titleId, describedBy, onCancel, canCancel = () => true, initial, children, actions, class: cls = '' }: {
    title: string;
    /** The heading's id when the caller needs a fixed one (otherwise one is made). */
    titleId?: string;
    describedBy?: string;
    onCancel: () => void;
    /** False while something must not be stopped (a publish on its way): Escape and a lock then do nothing. */
    canCancel?: () => boolean;
    /** The element to focus first (for a question: Cancel). */
    initial?: () => HTMLElement | undefined;
    children?: Snippet;
    actions?: Snippet;
    class?: string;
  } = $props();

  const uid = `dlg-${Math.random().toString(36).slice(2, 8)}`;
  // svelte-ignore state_referenced_locally
  const headId = titleId ?? `${uid}-title`;
  let dialog: HTMLDialogElement | undefined = $state();
  let done = false;
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  /** The browser closed the dialog by itself: Chromium lets a second Escape close it even when the first cancel was
   * prevented (no user activation in between). While canCancel() is false (a publish on its way) it opens again, with
   * the focus where it was, and nothing is cancelled. */
  let lastFocus: HTMLElement | null = null;
  function closed() {
    if (done) return;
    if (!canCancel()) {
      const at = lastFocus;
      dialog?.showModal();
      if (at?.isConnected && dialog?.contains(at)) at.focus({ preventScroll: true });
      return;
    }
    close(true);
  }

  /** Closes the dialog and puts focus back; `cancel` also calls onCancel. Used by the wrapping component. */
  export function close(cancel = false): void {
    if (done) return;
    done = true;
    if (dialog?.open) dialog.close();
    if (before?.isConnected) before.focus({ preventScroll: true });
    if (cancel) onCancel();
  }

  const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Tab' || !dialog) return;
    const f = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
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
    (initial?.() ?? dialog?.querySelector<HTMLElement>(FOCUSABLE))?.focus();
    // the lock overlay must never sit under a modal: a lock cancels it
    const off = locked.subscribe((v) => {
      if (v && canCancel()) close(true);
    });
    return () => {
      off();
      if (dialog?.open) dialog.close();
    };
  });
</script>

<dialog bind:this={dialog} class="ui-dialog {cls}" aria-labelledby={headId} aria-describedby={describedBy}
  oncancel={(e) => { e.preventDefault(); lastFocus = document.activeElement as HTMLElement | null; if (canCancel()) close(true); }} onclose={closed} onkeydown={onKey}>
  <h2 id={headId}>{title}</h2>
  {@render children?.()}
  {#if actions}<div class="row">{@render actions()}</div>{/if}
</dialog>

<style>
  .ui-dialog {
    width: min(28rem, calc(100vw - 2rem)); padding: 1.5rem; color: var(--t-text); background: var(--t-surface-strong);
    border: 1px solid var(--t-hairline); border-radius: var(--radius-lg); box-shadow: var(--shadow-float);
  }
  .ui-dialog::backdrop { background: var(--t-scrim); }
  h2 { margin: 0 0 0.75rem; font-family: var(--font-display); font-size: 1.375rem; font-weight: 500; line-height: 1.2; letter-spacing: -0.01em; overflow-wrap: anywhere; }
  .row { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 0.75rem; margin-top: 1.5rem; }
  @media (prefers-reduced-motion: no-preference) {
    /* the dialog settles into place (a small spring on its size and place); the page behind dims at the same time */
    .ui-dialog[open] { animation: ui-dialog-in var(--dur-enter) var(--spring-soft); }
    .ui-dialog[open]::backdrop { animation: ui-dialog-dim var(--dur-enter) var(--ease-move); }
  }
  @keyframes ui-dialog-in { from { opacity: 0; transform: translateY(12px) scale(0.96); } }
  @keyframes ui-dialog-dim { from { opacity: 0; } }
</style>
