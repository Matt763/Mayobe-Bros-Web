<script lang="ts">
  // The list of keyboard shortcuts (`?` outside a text field, or "Keyboard shortcuts" in the Ctrl+K palette): a modal
  // Dialog with a table read from the one shortcut table (lib/shortcuts.ts SHORTCUTS), never typed here.
  import { SHORTCUTS } from '../lib/shortcuts';
  import Dialog from './Dialog.svelte';
  import Button from './Button.svelte';

  let { onClose }: { onClose: () => void } = $props();
  let dlg: ReturnType<typeof Dialog> | undefined = $state();
  let closeBtn: HTMLButtonElement | undefined = $state();

  const where = (s: (typeof SHORTCUTS)[number]) => (s.where === 'editor' ? 'In the editor' : 'Everywhere');
</script>

<Dialog bind:this={dlg} title="Keyboard shortcuts" class="keys-help" onCancel={onClose} initial={() => closeBtn}>
  <table class="keys">
    <thead>
      <tr><th scope="col">Keys</th><th scope="col">Does</th><th scope="col">Where</th></tr>
    </thead>
    <tbody>
      {#each SHORTCUTS as s (s.keys)}
        <tr>
          <td><kbd>{s.keys}</kbd></td>
          <td>{s.action}</td>
          <td>{where(s)}{#if s.note}<span class="note">{s.note}</span>{/if}</td>
        </tr>
      {/each}
    </tbody>
  </table>
  {#snippet actions()}
    <Button variant="secondary" bind:el={closeBtn} onclick={() => dlg?.close(true)}>Close</Button>
  {/snippet}
</Dialog>

<style>
  :global(.ui-dialog.keys-help) { width: min(40rem, calc(100vw - 2rem)); }
  .keys { width: 100%; border-collapse: collapse; font-size: 0.9375rem; margin-top: 0.5rem; }
  th {
    text-align: left; font-size: 0.75rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--t-text-muted);
    padding: 0.5rem 0.6rem; border-bottom: 1px solid var(--t-hairline);
  }
  td { padding: 0.55rem 0.6rem; border-bottom: 1px solid var(--t-hairline); vertical-align: top; color: var(--t-text); }
  tbody tr:last-child td { border-bottom: 0; }
  td:first-child { white-space: nowrap; }
  kbd {
    font: inherit; font-size: 0.8125rem; font-weight: 600; padding: 0.05rem 0.4rem; color: var(--t-text); background: var(--t-surface);
    border: 1px solid var(--t-border); border-radius: 6px;
  }
  .note { display: block; font-size: 0.8125rem; color: var(--t-text-muted); }
</style>
