<script lang="ts">
  // The cover, one row of 40 px above the title: "Add a cover picture", or a small thumbnail with Change. Pressing it opens the
  // cover's picture picker in the Featured image card (choose, alt text, credit, link-preview focus); a JPEG, PNG or WebP dropped
  // or pasted onto it goes to that picker (its bytes only, lib/drop.ts)
  import Icon from '../../ui/Icon.svelte';
  import { SITE_ORIGIN } from '../../lib/preview';
  import { fileOf, isFileDrag } from '../../lib/drop';

  let { data, media, onOpen, onDrop }: {
    data: Record<string, unknown>;
    media: Map<string, string>;
    onOpen: () => void;
    /** A file dropped or pasted onto the cover (null when what came was not a file); the cover picker takes it. */
    onDrop: (file: File | null) => void;
  } = $props();

  // dragging a file over the cover shows where it will land; dragging text or a link changes nothing
  let dragging = $state(false);
  function over(e: DragEvent) {
    if (!isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    dragging = true;
  }
  function drop(e: DragEvent) {
    e.preventDefault();
    dragging = false;
    onDrop(fileOf(e.dataTransfer));
  }
  function paste(e: ClipboardEvent) {
    const file = fileOf(e.clipboardData);
    if (!file) return; // pasted text is not for the cover
    e.preventDefault();
    onDrop(file);
  }

  const path = $derived(typeof data.image === 'string' ? data.image : '');
  const fileName = $derived(/^\/?assets\/posts\/([a-z0-9]+(?:-[a-z0-9]+)*\.webp)$/.exec(path)?.[1] ?? null);
  const url = $derived(
    fileName && media.has(fileName) ? (media.get(fileName) ?? '') : /^\/?assets\//.test(path) ? `${SITE_ORIGIN}/${path.replace(/^\//, '')}` : '',
  );
</script>

<button type="button" class="cover" class:dragging onclick={onOpen} aria-label={url ? 'Change the cover picture' : 'Add a cover picture'}
  title="Choose, drop or paste a JPEG, PNG or WebP picture"
  ondragenter={over} ondragover={over} ondragleave={() => (dragging = false)} ondrop={drop} onpaste={paste}>
  {#if dragging}<span class="drop-tag" aria-hidden="true">Drop the picture here</span>{/if}
  {#if url}
    <span class="thumb"><img src={url} alt="" /></span>
    <span class="what">Cover picture</span>
    <span class="act">Change</span>
  {:else}
    <Icon name="image-plus" size={16} /><span>Add a cover picture</span>
  {/if}
</button>

<style>
  /* one row of 40 px: the cover is chosen in the Cover picture card of the side panel, which this row opens in place */
  .cover {
    position: relative; display: inline-flex; align-items: center; gap: 0.5rem; width: max-content; max-width: 100%; min-height: 2.5rem; padding: 0 0.75rem 0 0.5rem;
    font: inherit; font-size: 0.875rem; color: var(--t-text-muted); background: transparent; border: 0; border-radius: var(--radius-sm); cursor: pointer;
  }
  .cover:hover { background: var(--t-hover); color: var(--t-text); }
  .cover.dragging { outline: 2px dashed var(--t-focus); outline-offset: 2px; }
  .drop-tag {
    position: absolute; inset: auto 0 calc(100% + 0.25rem); z-index: 1; width: max-content; margin: 0 auto; padding: 0.25rem 0.75rem; font-size: 0.875rem;
    font-weight: 500; color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-border); border-radius: var(--radius-sm);
  }
  .cover:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .thumb { flex: none; width: 4rem; height: 2.25rem; overflow: hidden; border-radius: 4px; background: var(--t-surface-strong); border: 1px solid var(--t-hairline); }
  .thumb img { display: block; width: 100%; height: 100%; object-fit: cover; }
  .what { color: var(--t-text); font-weight: 500; }
  .act { color: var(--t-link, var(--link)); }
</style>
