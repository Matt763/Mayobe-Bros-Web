<script lang="ts">
  // The build's checks, live: errors (the build would stop) and warnings (fix them or have a reason). Each item names
  // the field it belongs to; pressing it moves the focus to that field, or the text cursor to the line when known.
  // Saving is never blocked by these: a draft may be unfinished. It sits inside the editor's Checks card (FieldsForm),
  // which is the region its heading names.
  import { locate, FIELD_NAMES, type CheckField } from '../lib/checks';
  import Icon from '../ui/Icon.svelte';

  let { errors, warnings, body, onPick }: {
    errors: string[];
    warnings: string[];
    body: string;
    onPick: (field: CheckField, line?: number) => void;
  } = $props();

  const items = (list: string[]) => list.map((m) => ({ m, ...locate(m, body) }));
  const errs = $derived(items(errors));
  const warns = $derived(items(warnings));
</script>

<div class="quality">
  <h2 id="q-title" tabindex="-1"><Icon name="shield-check" size={16} />Checks</h2>
  <p class="sum" role="status">
    {errors.length === 0 && warnings.length === 0
      ? 'No problems found.'
      : `${errors.length} ${errors.length === 1 ? 'error' : 'errors'}, ${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}`}
  </p>
  {#if errs.length}
    <h3 class="err-h">Errors (the build would stop)</h3>
    <ul>
      {#each errs as it, i (i + it.m)}
        <li><button type="button" class="item err" onclick={() => onPick(it.field, it.line)}>
          <span class="where">{FIELD_NAMES[it.field]}{it.line ? `, line ${it.line}` : ''}</span>
          <span class="msg">{it.m}</span>
        </button></li>
      {/each}
    </ul>
  {/if}
  {#if warns.length}
    <h3>Warnings</h3>
    <ul>
      {#each warns as it, i (i + it.m)}
        <li><button type="button" class="item" onclick={() => onPick(it.field, it.line)}>
          <span class="where">{FIELD_NAMES[it.field]}{it.line ? `, line ${it.line}` : ''}</span>
          <span class="msg">{it.m}</span>
        </button></li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .quality { min-width: 0; padding-bottom: 0.85rem; }
  h2 { display: flex; align-items: center; gap: 0.45rem; margin: 0 0 0.35rem !important; font-size: 1rem !important; }
  h2:focus { outline: none; }
  h2:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  h3 { margin: 0.75rem 0 0.35rem; font-size: 0.8125rem; font-weight: 700; color: var(--t-text-muted); }
  .err-h { color: var(--t-danger); }
  .sum { margin: 0; font-size: 0.875rem; color: var(--t-text); }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.35rem; }
  .item {
    display: grid; gap: 0.1rem; width: 100%; text-align: left; padding: 0.45rem 0.6rem; font: inherit; font-size: 0.875rem;
    color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-hairline); border-left: 3px solid var(--t-warn);
    border-radius: 8px; cursor: pointer; overflow-wrap: anywhere;
  }
  .item:hover { background: var(--t-accent-soft); }
  .item:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .item.err { border-left-color: var(--t-danger); }
  .where { font-size: 0.75rem; font-weight: 700; color: var(--t-text-muted); }
  .err .where { color: var(--t-danger); }
</style>
