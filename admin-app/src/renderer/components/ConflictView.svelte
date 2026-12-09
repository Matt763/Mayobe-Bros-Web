<script lang="ts">
  // The live post changed after this draft started (publish answered 409 live_changed): the two versions side by
  // side, the fields in a table and the text as a line diff (live left, this draft right; long unchanged runs folded).
  // A changed line is marked with a sign and words, not only a colour. "Use my version" publishes this draft over the
  // live one; "Start again from the live version" replaces the draft's text with the live one after a question.
  // When the live post is gone (deleted after the draft started), "Publish as a new post" asks first, then puts the
  // draft out again at its slug (the server checks it as a new post).
  import { onMount } from 'svelte';
  import ConfirmDialog from '../screens/ConfirmDialog.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import { PUBLISH_TEXT, lineDiff, sideBySide, fieldRows, type Conflict } from '../lib/publish';

  let { conflict, title = '', busy = false, onUseMine, onAsNew, onStartAgain, onBack }: {
    conflict: Conflict;
    title?: string;
    busy?: boolean;
    onUseMine: () => void;
    onAsNew: () => void;
    onStartAgain: () => void;
    onBack: () => void;
  } = $props();

  let asking = $state(false);
  let askingNew = $state(false);
  let heading: HTMLHeadingElement | undefined = $state();

  const live = $derived(conflict.live);
  const fields = $derived(live ? fieldRows(live.data, conflict.draft.data) : []);
  const changedFields = $derived(fields.filter((f) => f.changed).length);
  const rows = $derived(live ? sideBySide(lineDiff(live.body, conflict.draft.body), 2) : []);
  const changedLines = $derived(rows.filter((r) => r.kind === 'change').length);

  onMount(() => heading?.focus({ preventScroll: false }));
</script>

{#if askingNew}
  <ConfirmDialog title={PUBLISH_TEXT.asNewTitle(title || 'this post')} text={PUBLISH_TEXT.asNewText} confirmLabel={PUBLISH_TEXT.asNewButton}
    onConfirm={() => { askingNew = false; onAsNew(); }} onCancel={() => (askingNew = false)} />
{/if}

{#if asking}
  <ConfirmDialog title={PUBLISH_TEXT.startAgainTitle} text={PUBLISH_TEXT.startAgain} confirmLabel="Replace my changes"
    onConfirm={() => { asking = false; onStartAgain(); }} onCancel={() => (asking = false)} />
{/if}

<section class="conflict" aria-labelledby="cv-title" data-testid="conflict-view">
  <div class="cv-head"><span class="cv-icon"><Icon name="circle-alert" size={20} /></span><h2 id="cv-title" tabindex="-1" bind:this={heading}>{PUBLISH_TEXT.conflictTitle}</h2></div>
  {#if live}
    <p class="lead">{PUBLISH_TEXT.conflictText}</p>
    <p class="sum">
      {changedFields === 0 ? 'No field differs' : `${changedFields} ${changedFields === 1 ? 'field differs' : 'fields differ'}`},
      {changedLines} {changedLines === 1 ? 'line of text differs' : 'lines of text differ'}.
    </p>
    <div class="row actions">
      <Button variant="primary" onclick={onUseMine} disabled={busy}>{PUBLISH_TEXT.useMine}</Button>
      <Button variant="secondary" icon="refresh-cw" onclick={() => (asking = true)} disabled={busy}>{PUBLISH_TEXT.startAgainButton}</Button>
      <Button variant="ghost" onclick={onBack} disabled={busy}>Back to the draft</Button>
    </div>

    {#if changedFields > 0}
      <h3 id="cv-fields">Fields</h3>
      <div class="scroll">
        <table class="table" aria-labelledby="cv-fields">
          <thead><tr><th scope="col">Field</th><th scope="col">Live version</th><th scope="col">Your draft</th></tr></thead>
          <tbody>
            {#each fields as f (f.key)}
              <tr class:changed={f.changed}>
                <th scope="row">{f.label}{#if f.changed}<span class="flag">Differs</span>{/if}</th>
                <td>{#if f.live}{f.live}{:else}<span class="empty">Empty</span>{/if}</td>
                <td>{#if f.draft}{f.draft}{:else}<span class="empty">Empty</span>{/if}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}

    <h3 id="cv-text">Text, line by line</h3>
    <p class="hint">A line marked − is only in the live version; a line marked + is only in your draft.</p>
    <div class="scroll text">
      <table class="diff" aria-labelledby="cv-text">
        <thead><tr><th scope="col" colspan="2">Live version</th><th scope="col" colspan="2">Your draft</th></tr></thead>
        <tbody>
          {#each rows as r, i (i)}
            {#if r.kind === 'skip'}
              <tr class="skip"><td colspan="4">{r.count} unchanged {r.count === 1 ? 'line' : 'lines'}</td></tr>
            {:else}
              <tr class={r.kind}>
                <td class="n">{r.left?.n ?? ''}</td>
                <td class="t" class:del={r.kind === 'change' && r.left}>{#if r.kind === 'change' && r.left}<span class="mark" aria-hidden="true">−</span><span class="visually-hidden">Only in the live version: </span>{/if}{r.left?.text ?? ''}</td>
                <td class="n">{r.right?.n ?? ''}</td>
                <td class="t" class:add={r.kind === 'change' && r.right}>{#if r.kind === 'change' && r.right}<span class="mark" aria-hidden="true">+</span><span class="visually-hidden">Only in your draft: </span>{/if}{r.right?.text ?? ''}</td>
              </tr>
            {/if}
          {/each}
        </tbody>
      </table>
    </div>
  {:else}
    <p class="lead">{PUBLISH_TEXT.conflictGone}</p>
    <div class="row actions">
      <Button variant="primary" onclick={() => (askingNew = true)} disabled={busy}>{PUBLISH_TEXT.asNewButton}</Button>
      <Button variant="ghost" onclick={onBack} disabled={busy}>Back to the draft</Button>
    </div>
  {/if}
</section>

<style>
  .conflict {
    display: grid; gap: 0.6rem; margin-bottom: 1.5rem; padding: 1.25rem 1.4rem; border-radius: var(--radius);
    background: var(--t-surface-strong); border: 1px solid var(--t-hairline); border-left: 4px solid var(--t-danger); box-shadow: var(--t-glass-shadow);
  }
  .cv-head { display: flex; align-items: center; gap: 0.6rem; }
  .cv-icon { display: grid; place-items: center; width: 2.25rem; height: 2.25rem; flex: none; border-radius: 10px; color: var(--t-danger); background: var(--t-danger-bg); }
  .table th[scope="row"] { text-transform: none; letter-spacing: 0; font-size: 0.875rem; color: var(--t-text); }
  h2 { margin: 0; font-size: 1.25rem; }
  h3 { margin: 0.75rem 0 0; font-size: 1rem; }
  .lead, .sum, .hint { margin: 0; color: var(--text-2); }
  .sum { font-weight: 600; color: var(--text); }
  .actions { display: flex; flex-wrap: wrap; gap: 0.6rem; }
  .scroll { overflow: auto; max-height: 28rem; border: 1px solid var(--line-soft); border-radius: 8px; }
  .table { width: 100%; }
  .table th[scope='row'] { white-space: nowrap; font-weight: 600; }
  .table td { overflow-wrap: anywhere; }
  tr.changed { background: color-mix(in srgb, var(--soft) 55%, transparent); }
  .flag { display: block; font-size: 0.75rem; font-weight: 700; color: var(--err); }
  .empty { color: var(--text-3); font-style: italic; }
  .diff { width: 100%; border-collapse: collapse; table-layout: fixed; font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: 0.8125rem; }
  .diff th { position: sticky; top: 0; padding: 0.4rem 0.6rem; text-align: left; font-family: system-ui, sans-serif; background: var(--bg-alt); color: var(--text); border-bottom: 1px solid var(--line); }
  .diff td { padding: 0.15rem 0.5rem; vertical-align: top; color: var(--text-2); white-space: pre-wrap; overflow-wrap: anywhere; }
  .diff .n { width: 3.25rem; text-align: right; color: var(--text-3); user-select: none; }
  .diff .t { width: calc(50% - 3.25rem); }
  .diff td.del { background: color-mix(in srgb, var(--err) 14%, transparent); color: var(--text); }
  .diff td.add { background: color-mix(in srgb, var(--ok) 16%, transparent); color: var(--text); }
  .mark { display: inline-block; width: 1.1em; font-weight: 700; }
  .del .mark { color: var(--err); }
  .add .mark { color: var(--ok); }
  .skip td { text-align: center; font-family: system-ui, sans-serif; color: var(--text-3); background: var(--bg-alt); }
</style>
