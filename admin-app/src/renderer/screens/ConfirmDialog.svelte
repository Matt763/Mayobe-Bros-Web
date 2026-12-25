<script lang="ts">
  // A yes/no question on the app's Dialog: focus starts on Cancel and stays inside; Escape, Cancel and a lock of the app
  // all cancel; focus goes back to what had it before. Mount it to ask; it calls exactly one of onConfirm or onCancel.
  import Dialog from '../ui/Dialog.svelte';
  import Button from '../ui/Button.svelte';

  let { title, text, confirmLabel, cancelLabel = 'Cancel', variant = 'danger', onConfirm, onCancel }: {
    title: string;
    text: string;
    confirmLabel: string;
    /** Other words than "Cancel", where the question itself is about cancelling something. */
    cancelLabel?: string;
    /** danger (the default) for what destroys; primary for a step forward that needs a yes. */
    variant?: 'danger' | 'primary';
    onConfirm: () => void;
    onCancel: () => void;
  } = $props();

  const uid = `cd-${Math.random().toString(36).slice(2, 8)}`;
  let dlg: Dialog | undefined = $state();
  let cancelBtn: HTMLButtonElement | undefined = $state();

  function yes() {
    dlg?.close(false);
    onConfirm();
  }
</script>

<Dialog bind:this={dlg} {title} describedBy="{uid}-text" {onCancel} initial={() => cancelBtn}>
  <p class="text" id="{uid}-text">{text}</p>
  {#snippet actions()}
    <Button variant="secondary" bind:el={cancelBtn} onclick={() => dlg?.close(true)}>{cancelLabel}</Button>
    <Button {variant} onclick={yes}>{confirmLabel}</Button>
  {/snippet}
</Dialog>

<style>
  .text { margin: 0; color: var(--t-text); overflow-wrap: anywhere; }
</style>
