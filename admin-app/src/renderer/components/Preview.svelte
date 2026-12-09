<script lang="ts">
  // The article as the site will show it: renderPreview (the site's own code and stylesheet) in a sandboxed frame
  // that never runs scripts (PREVIEW_SANDBOX: its own origin only, so the scroll place is kept across redraws; srcdoc
  // only: the window refuses any other frame navigation). Drawn at once when the editor hands over new text (the
  // editor waits 200 ms after the last keystroke: the only pause). Width and light or dark can be switched, and where
  // it sits (redesign spec 5.9): "Side by side" (a column beside the text) or "Drawer" (over the dimmed editor).
  import { onMount, untrack } from 'svelte';
  import { renderPreview, PREVIEW_SANDBOX, type PreviewWidth } from '../lib/preview';
  import Icon from '../ui/Icon.svelte';

  let { data, body, media, mode = $bindable('side'), onClose }: {
    data: Record<string, unknown>;
    body: string;
    media: Map<string, string>;
    mode?: 'side' | 'drawer';
    onClose: () => void;
  } = $props();

  const scheme = window.matchMedia('(prefers-color-scheme: dark)');
  let width = $state<PreviewWidth>('desktop');
  let dark = $state(scheme.matches);
  let html = $state('');
  let frame: HTMLIFrameElement | undefined = $state();
  let keepY = 0;

  $effect(() => {
    const next = renderPreview(data, body, { media, dark, width });
    untrack(() => {
      if (next === html) return;
      // remember where the reader of the preview was; put back when the new page has loaded
      try {
        keepY = frame?.contentWindow?.scrollY ?? keepY;
      } catch {
        /* no access: start at the top */
      }
      html = next;
    });
  });

  function restore() {
    try {
      if (keepY) frame?.contentWindow?.scrollTo({ top: keepY, behavior: 'instant' }); // the site's CSS scrolls smoothly
    } catch {
      /* no access */
    }
  }

  onMount(() => {
    const follow = () => (dark = scheme.matches);
    scheme.addEventListener('change', follow);
    return () => scheme.removeEventListener('change', follow);
  });
</script>

<section class="preview" aria-labelledby="pv-title">
  <div class="bar">
    <h2 id="pv-title">Preview</h2>
    <button type="button" class="close" aria-label="Close the preview" title="Close the preview{mode === 'drawer' ? ' (Esc)' : ''}" onclick={onClose}><Icon name="x" size={18} /></button>
    <div class="toggles">
      <div class="seg" role="group" aria-label="Preview place">
        <button type="button" aria-pressed={mode === 'side'} onclick={() => (mode = 'side')}><Icon name="columns-2" size={15} />Side by side</button>
        <button type="button" aria-pressed={mode === 'drawer'} onclick={() => (mode = 'drawer')}><Icon name="panel-right" size={15} />Drawer</button>
      </div>
      <div class="seg" role="group" aria-label="Preview width">
        <button type="button" aria-pressed={width === 'desktop'} onclick={() => (width = 'desktop')}>Desktop</button>
        <button type="button" aria-pressed={width === 'phone'} onclick={() => (width = 'phone')}>Phone</button>
      </div>
      <div class="seg" role="group" aria-label="Preview colours">
        <button type="button" aria-pressed={!dark} onclick={() => (dark = false)}>Light</button>
        <button type="button" aria-pressed={dark} onclick={() => (dark = true)}>Dark</button>
      </div>
    </div>
  </div>
  <div class="stage" class:phone={width === 'phone'}>
    <iframe bind:this={frame} title="Preview of the article" sandbox={PREVIEW_SANDBOX} srcdoc={html} onload={restore} data-width={width} referrerpolicy="no-referrer"></iframe>
  </div>
</section>

<style>
  .preview { display: flex; flex-direction: column; min-height: 0; height: 100%; }
  .bar { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 0.5rem 0.75rem; margin-bottom: 0.6rem; }
  .bar h2 { margin: 0 !important; font-size: 1rem !important; }
  .close {
    display: grid; place-items: center; width: 2.25rem; height: 2.25rem; color: var(--t-text); background: transparent;
    border: 1px solid transparent; border-radius: 8px; cursor: pointer;
  }
  .close:hover { background: var(--t-accent-soft); }
  .close:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .toggles { grid-column: 1 / -1; display: flex; gap: 0.5rem; flex-wrap: wrap; }
  .seg { display: inline-flex; border: 1px solid var(--t-border); border-radius: 8px; overflow: hidden; }
  .seg button {
    display: inline-flex; align-items: center; gap: 0.35rem; min-height: 2rem; padding: 0.25rem 0.7rem; font: inherit; font-size: 0.8125rem;
    font-weight: 600; color: var(--t-text); background: var(--t-surface-strong); border: 0; cursor: pointer; white-space: nowrap;
  }
  .seg button + button { border-left: 1px solid var(--t-border); }
  .seg button[aria-pressed='true'] { background: var(--t-accent-soft); box-shadow: inset 0 -2px 0 var(--t-focus); }
  .seg button:focus-visible { outline: 2px solid var(--t-focus); outline-offset: -2px; }
  .stage {
    flex: 1; min-height: 24rem; display: flex; justify-content: center; background: var(--t-surface-strong);
    border: 1px solid var(--t-hairline); border-radius: var(--radius); overflow: hidden;
  }
  iframe { width: 100%; height: 100%; min-height: 24rem; border: 0; background: #fff; }
  .stage.phone { padding: 0.75rem 0; }
  .stage.phone iframe { width: 390px; max-width: 100%; border-radius: 12px; box-shadow: 0 0 0 1px var(--t-border); }
</style>
