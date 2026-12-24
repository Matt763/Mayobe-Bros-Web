<script lang="ts">
  // The publish question of a "wildlife" website's post, on the app's Dialog. It lists what the post still needs (each one
  // is a button that closes the dialog and moves to its field); with nothing missing, Publish sends it. Escape, Cancel and
  // a lock of the app cancel, except while the publish is on its way.
  import Dialog from '../ui/Dialog.svelte';
  import Button from '../ui/Button.svelte';
  import Loader from '../ui/Loader.svelte';
  import { PUBLISH_TEXT } from '../lib/publish';
  import { FIELD_LABEL, type Missing, type WildField } from '../lib/wildlife';

  let { title, missing, siteName, label = PUBLISH_TEXT.publish, message = '', busy = false, onPublish, onCancel, onPick }: {
    title: string;
    missing: Missing[];
    /** The website the post goes to, said in the dialog. */
    siteName: string;
    /** Publish, Update or Re-publish. */
    label?: string;
    message?: string;
    busy?: boolean;
    onPublish: () => void;
    onCancel: () => void;
    onPick: (field: WildField) => void;
  } = $props();

  let dlg: Dialog | undefined = $state();
  const summary = $derived(
    missing.length
      ? `${missing.length} ${missing.length === 1 ? 'thing is' : 'things are'} missing. ${PUBLISH_TEXT.fixErrors}`
      : `Nothing is missing. The post goes to ${siteName}.`,
  );
  const first = () => document.querySelector<HTMLElement>(missing.length ? '.wild-publish .item' : '.wild-publish [data-publish]') ?? undefined;

  function cancel() {
    if (busy) return;
    dlg?.close(true); // calls onCancel
  }

  function pick(it: Missing) {
    if (busy) return;
    dlg?.close(false);
    onCancel();
    onPick(it.field);
  }
</script>

<Dialog bind:this={dlg} class="wild-publish" title={PUBLISH_TEXT.dialogTitle(title || 'Untitled post')} describedBy="wp-sum" {onCancel} canCancel={() => !busy} initial={first}>
  <p id="wp-sum" class="sum">{summary}</p>

  {#if missing.length}
    <h3 id="wp-missing">Missing</h3>
    <ul aria-labelledby="wp-missing">
      {#each missing as it (it.field + it.m)}
        <li><button type="button" class="item" onclick={() => pick(it)} disabled={busy}>
          <span class="where">{FIELD_LABEL[it.field]}</span>
          <span class="msg">{it.m}</span>
        </button></li>
      {/each}
    </ul>
  {/if}

  {#if message}
    <p class={busy ? 'status' : 'form-error'} role={busy ? 'status' : 'alert'} data-testid="publish-message">{#if busy}<Loader label="" size="sm" inline status={false} class="wp-load" />{/if}{message}</p>
  {/if}

  {#snippet actions()}
    <Button variant="secondary" onclick={cancel} disabled={busy}>Cancel</Button>
    <Button variant="primary" icon="circle-check" data-publish onclick={() => { if (!busy && !missing.length) onPublish(); }} disabled={busy || missing.length > 0}
      aria-describedby={missing.length ? 'wp-sum' : undefined}>{busy ? 'Publishing' : label}</Button>
  {/snippet}
</Dialog>

<style>
  :global(dialog.ui-dialog.wild-publish) { width: min(36rem, calc(100vw - 2rem)); max-height: calc(100vh - 3rem); overflow: auto; }
  h3 { margin: 1rem 0 0.5rem; font-size: 0.875rem; font-weight: 500; color: var(--t-danger); }
  .sum { margin: 0; color: var(--t-text); }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.25rem; max-height: 16rem; overflow: auto; }
  .item {
    display: grid; gap: 0.125rem; width: 100%; text-align: left; padding: 0.5rem 0.75rem; font: inherit; font-size: 0.875rem;
    color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-hairline); border-left: 3px solid var(--t-danger);
    border-radius: var(--radius-sm); cursor: pointer; overflow-wrap: anywhere;
  }
  .item:hover:not(:disabled) { background: var(--t-accent-soft); }
  .item:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .where { font-size: 0.75rem; font-weight: 500; color: var(--t-danger); }
  .status, .form-error { margin: 1rem 0 0; }
  .status { display: flex; align-items: center; gap: 0.5rem; color: var(--t-text); }
</style>
