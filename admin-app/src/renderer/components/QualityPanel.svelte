<script lang="ts">
  // The build's checks, live: errors (the build would stop) and warnings (fix them or have a reason). Each item names
  // the field it belongs to; pressing it moves the focus to that field, or the text cursor to the line when known.
  // Saving is never blocked by these: a draft may be unfinished.
  import { locate, type CheckField } from '../lib/checks';

  let { errors, warnings, body, onPick }: {
    errors: string[];
    warnings: string[];
    body: string;
    onPick: (field: CheckField, line?: number) => void;
  } = $props();

  const FIELD_NAMES: Record<CheckField, string> = {
    title: 'Title', slug: 'Slug', date: 'Date', updated: 'Updated', category: 'Category', label: 'Label', section: 'Section',
    excerpt: 'Excerpt', metaTitle: 'Search title', metaDescription: 'Search description', image: 'Cover picture', imageAlt: 'Cover alt text',
    imageFocus: 'Link preview focus', heroImage: 'Hero picture', heroImageAlt: 'Hero alt text', emailImage: 'Email picture',
    emailImageAlt: 'Email alt text', tags: 'Tags', featured: "Editor's pick", body: 'Text',
  };

  const items = (list: string[]) => list.map((m) => ({ m, ...locate(m, body) }));
  const errs = $derived(items(errors));
  const warns = $derived(items(warnings));
</script>

<section class="quality" aria-labelledby="q-title">
  <h2 id="q-title">Checks</h2>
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
</section>

<style>
  .quality { min-width: 0; }
  h2 { margin: 0 0 0.25rem; font-size: 1rem; }
  h3 { margin: 0.75rem 0 0.35rem; font-size: 0.8125rem; font-weight: 700; color: var(--text-3); }
  .err-h { color: var(--err); }
  .sum { margin: 0; font-size: 0.875rem; color: var(--text-2); }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.35rem; }
  .item {
    display: grid; gap: 0.1rem; width: 100%; text-align: left; padding: 0.45rem 0.6rem; font: inherit; font-size: 0.875rem;
    color: var(--text-2); background: var(--surface); border: 1px solid var(--line-soft); border-left: 3px solid var(--line);
    border-radius: 8px; cursor: pointer; overflow-wrap: anywhere;
  }
  .item:hover { background: var(--bg-alt); }
  .item.err { border-left-color: var(--err); }
  .where { font-size: 0.75rem; font-weight: 700; color: var(--text-3); }
  .err .where { color: var(--err); }
</style>
