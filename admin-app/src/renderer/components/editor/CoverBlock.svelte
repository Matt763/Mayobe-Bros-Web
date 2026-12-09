<script lang="ts">
  // The cover on top of the canvas (old panel), at most 12rem tall. Pressing it opens the cover's picture picker in the Featured image card;
  // a JPEG, PNG or WebP dropped or pasted onto it goes to that picker (its bytes only, lib/drop.ts)
  // (choose, alt text, credit, link-preview focus); pointing at it or focusing it shows the 1200 x 630 crop the link
  // preview takes (imageFocus: 0 top, 100 bottom; the site's default 40).
  import Icon from '../../ui/Icon.svelte';
  import { focusOf } from '../../lib/picture';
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
    fileName && media.has(fileName) ? media.get(fileName)! : /^\/?assets\//.test(path) ? `${SITE_ORIGIN}/${path.replace(/^\//, '')}` : '',
  );
  const focus = $derived(focusOf(data.imageFocus));

  // the picture's own shape, then the share card's 1200 x 630 box inside it
  let natural = $state(0); // width / height
  const CARD = 1200 / 630;
  const crop = $derived.by(() => {
    if (!natural) return null;
    if (natural >= CARD) {
      const w = (CARD / natural) * 100;
      return { left: (100 - w) / 2, top: 0, width: w, height: 100 };
    }
    const h = (natural / CARD) * 100;
    return { left: 0, top: (focus / 100) * (100 - h), width: 100, height: h };
  });

  function loaded(e: Event) {
    const img = e.currentTarget as HTMLImageElement;
    natural = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 0;
  }
</script>

<button type="button" class="cover" class:empty={!url} class:dragging onclick={onOpen} aria-label={url ? 'Change the cover picture' : 'Add a cover picture'}
  title="Choose, drop or paste a JPEG, PNG or WebP picture"
  ondragenter={over} ondragover={over} ondragleave={() => (dragging = false)} ondrop={drop} onpaste={paste}>
  {#if dragging}<span class="drop-tag" aria-hidden="true">Drop the picture here</span>{/if}
  {#if url}
    <!-- at most 12rem tall (the old panel's cover), in the picture's own shape: never stretched -->
    <span class="frame" style:aspect-ratio={natural ? String(natural) : '16 / 9'} style:max-width="calc(12rem * {natural || 16 / 9})">
      <img src={url} alt="" onload={loaded} />
      {#if crop}
        <span class="crop" aria-hidden="true" style:left="{crop.left}%" style:top="{crop.top}%" style:width="{crop.width}%" style:height="{crop.height}%">
          <span class="crop-tag">Link preview 1200 x 630</span>
        </span>
      {/if}
    </span>
  {:else}
    <span class="blank"><Icon name="image-plus" size={26} /><span>Add a cover picture</span></span>
  {/if}
</button>

<style>
  .cover {
    position: relative; display: block; width: 100%; padding: 0; font: inherit; color: var(--t-text-muted); background: transparent;
    border: 0; border-radius: 14px; cursor: pointer; overflow: hidden;
  }
  .cover.dragging { outline: 2px dashed var(--t-focus); outline-offset: 3px; }
  .drop-tag {
    position: absolute; inset: auto 0 0.6rem; z-index: 1; width: max-content; margin: 0 auto; padding: 0.3rem 0.75rem; font-size: 0.875rem;
    font-weight: 700; color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-border); border-radius: 8px;
  }
  .cover:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 3px; }
  .frame { position: relative; display: block; width: 100%; margin: 0 auto; overflow: hidden; border-radius: 14px; background: var(--t-surface-strong); }
  .frame img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .crop {
    position: absolute; border: 2px dashed #fff; border-radius: 6px; box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.45);
    opacity: 0; pointer-events: none;
  }
  .crop-tag {
    position: absolute; left: 0.5rem; top: 0.5rem; padding: 0.15rem 0.5rem; font-size: 0.75rem; font-weight: 600; color: #fff;
    background: rgba(0, 0, 0, 0.72); border-radius: 6px;
  }
  .cover:hover .crop, .cover:focus-visible .crop { opacity: 1; }
  @media (prefers-reduced-motion: no-preference) { .crop { transition: opacity 0.2s ease-out; } }
  .blank {
    display: grid; place-items: center; align-content: center; gap: 0.4rem; height: 7rem; font-weight: 600;
    border: 2px dashed var(--t-border); border-radius: 14px;
  }
  .cover.empty:hover .blank { background: var(--t-accent-soft); color: var(--t-text); }
</style>
