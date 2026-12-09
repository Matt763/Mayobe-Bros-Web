<script lang="ts">
  // The cover on top of the canvas (old panel). Pressing it opens the cover's picture picker in the Featured image card
  // (choose, alt text, credit, link-preview focus); pointing at it or focusing it shows the 1200 x 630 crop the link
  // preview takes (imageFocus: 0 top, 100 bottom; the site's default 40).
  import Icon from '../../ui/Icon.svelte';
  import { focusOf } from '../../lib/picture';
  import { SITE_ORIGIN } from '../../lib/preview';

  let { data, media, onOpen }: { data: Record<string, unknown>; media: Map<string, string>; onOpen: () => void } = $props();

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

<button type="button" class="cover" class:empty={!url} onclick={onOpen} aria-label={url ? 'Change the cover picture' : 'Add a cover picture'}>
  {#if url}
    <span class="frame" style:aspect-ratio={natural ? String(natural) : '16 / 9'} style:max-width="calc(22rem * {natural || 16 / 9})">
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
    display: block; width: 100%; padding: 0; font: inherit; color: var(--t-text-muted); background: transparent;
    border: 0; border-radius: 14px; cursor: pointer; overflow: hidden;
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
    display: grid; place-items: center; align-content: center; gap: 0.4rem; height: 9rem; font-weight: 600;
    border: 2px dashed var(--t-border); border-radius: 14px;
  }
  .cover.empty:hover .blank { background: var(--t-accent-soft); color: var(--t-text); }
</style>
