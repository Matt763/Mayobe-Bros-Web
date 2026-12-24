<script lang="ts">
  // The question before a page goes live: what changes (a line diff of the live text and this one), the reason (a policy page needs
  // 10+ characters and the owner says he has read the lines), then Publish. The page's name is in the title. Mount it to ask; it calls
  // onPublish(reason) or onCancel.
  import Dialog from '../ui/Dialog.svelte';
  import Button from '../ui/Button.svelte';
  import { lineDiff, sideBySide } from '../lib/publish';
  import { PAGES_TEXT as T, reasonLength, REASON_MIN, type Tier } from '../lib/pagesApp';

  let { title, tier, live, draft, busy = false, error = '', onPublish, onCancel }: {
    title: string;
    tier: Tier;
    live: string;
    draft: string;
    busy?: boolean;
    error?: string;
    onPublish: (reason: string) => void;
    onCancel: () => void;
  } = $props();

  const legal = $derived(tier === 'legal');
  const rows = $derived(sideBySide(lineDiff(live, draft), 2));
  let reason = $state('');
  let read = $state(false);
  let dlg: Dialog | undefined = $state();
  const need = $derived(legal ? reasonLength(reason) < REASON_MIN || !read : false);
  const shortBy = $derived(legal && reasonLength(reason) < REASON_MIN);
  const uid = `pg-${Math.random().toString(36).slice(2, 8)}`;
  const close = () => dlg?.close(true);
</script>

<Dialog bind:this={dlg} class="page-dlg" title={T.confirmTitle(title)} titleId="{uid}-title" describedBy="{uid}-sum" {onCancel} canCancel={() => !busy}>
  <p id="{uid}-sum" class="sum" data-testid="page-dialog-sum">{legal ? T.confirmLegal : T.confirmCompany}</p>
  <div class="scroll" data-testid="page-diff">
    <table class="diff" aria-label="What changes on {title}">
      <thead><tr><th scope="col" colspan="2">Live now</th><th scope="col" colspan="2">After publishing</th></tr></thead>
      <tbody>
        {#each rows as r, i (i)}
          {#if r.kind === 'skip'}
            <tr class="skip"><td colspan="4">{r.count} unchanged {r.count === 1 ? 'line' : 'lines'}</td></tr>
          {:else}
            <tr>
              <td class="n">{r.left?.n ?? ''}</td>
              <td class="t" class:del={r.kind === 'change' && r.left}>{#if r.kind === 'change' && r.left}<span class="mark" aria-hidden="true">−</span><span class="visually-hidden">Only in the live version: </span>{/if}{r.left?.text ?? ''}</td>
              <td class="n">{r.right?.n ?? ''}</td>
              <td class="t" class:add={r.kind === 'change' && r.right}>{#if r.kind === 'change' && r.right}<span class="mark" aria-hidden="true">+</span><span class="visually-hidden">Only in the new text: </span>{/if}{r.right?.text ?? ''}</td>
            </tr>
          {/if}
        {/each}
      </tbody>
    </table>
  </div>
  <div class="field reason">
    <label for="{uid}-reason">{T.reasonLabel}{legal ? '' : ' (optional)'}</label>
    <textarea id="{uid}-reason" rows="2" bind:value={reason} maxlength="500" disabled={busy} aria-describedby="{uid}-rh" data-testid="page-reason"></textarea>
    <p class="hint" id="{uid}-rh">{legal ? T.reasonHint(REASON_MIN) : 'It is kept with the change.'}</p>
  </div>
  {#if legal}
    <label class="check"><input type="checkbox" bind:checked={read} disabled={busy} data-testid="page-read" /> {T.confirmRead}</label>
  {/if}
  {#if error}<p class="form-error" role="alert" data-testid="page-dialog-error">{error}</p>{/if}
  {#snippet actions()}
    <Button variant="secondary" onclick={close} disabled={busy}>Cancel</Button>
    <Button variant="primary" icon="circle-check" data-testid="page-confirm" disabled={busy || need} aria-describedby={shortBy ? `${uid}-rh` : undefined}
      onclick={() => onPublish(reason.replace(/\s+/g, ' ').trim())}>{busy ? T.publishing : T.publish}</Button>
  {/snippet}
</Dialog>

<style>
  :global(dialog.ui-dialog.page-dlg) { width: min(56rem, calc(100vw - 2rem)); max-height: calc(100vh - 3rem); overflow: auto; }
  .sum { margin: 0 0 0.75rem; color: var(--t-text); }
  .scroll { overflow: auto; max-height: 20rem; border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); }
  .diff { width: 100%; border-collapse: collapse; table-layout: fixed; font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: 0.8125rem; }
  .diff th { position: sticky; top: 0; padding: 0.5rem 0.5rem; text-align: left; font-family: system-ui, sans-serif; background: var(--t-surface-strong); color: var(--t-text); border-bottom: 1px solid var(--t-border); }
  .diff td { padding: 0.125rem 0.5rem; vertical-align: top; color: var(--t-text-muted); white-space: pre-wrap; overflow-wrap: anywhere; }
  .diff .n { width: 3rem; text-align: right; user-select: none; }
  .diff .t { width: calc(50% - 3rem); }
  .diff td.del { background: color-mix(in srgb, var(--t-danger) 14%, transparent); color: var(--t-text); }
  .diff td.add { background: color-mix(in srgb, var(--ok, #1a7f4b) 16%, transparent); color: var(--t-text); }
  .mark { display: inline-block; width: 1.1em; font-weight: 500; }
  .skip td { text-align: center; font-family: system-ui, sans-serif; background: var(--t-surface-strong); }
  .reason { margin-top: 1rem; }
  .reason textarea { width: 100%; }
  .check { display: flex; gap: 0.5rem; align-items: center; margin-top: 0.75rem; font-weight: 500; }
  .form-error { margin-top: 0.75rem; }
</style>
