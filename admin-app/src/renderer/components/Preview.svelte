<script lang="ts">
  // The article as the site will show it: renderPreview (the site's own code and stylesheet) in a sandboxed frame
  // with no scripts and no same-origin rights (srcdoc only: the window refuses any other frame navigation). Drawn
  // again 250 ms after the last change. Width (desktop or phone) and light or dark can be switched.
  import { onMount } from 'svelte';
  import { renderPreview, type PreviewWidth } from '../lib/preview';

  let { data, body, media }: { data: Record<string, unknown>; body: string; media: Map<string, string> } = $props();

  const scheme = window.matchMedia('(prefers-color-scheme: dark)');
  let width = $state<PreviewWidth>('desktop');
  let dark = $state(scheme.matches);
  let html = $state('');
  let timer: ReturnType<typeof setTimeout> | null = null;

  $effect(() => {
    // read everything the page depends on, then draw after a short pause
    const page = () => renderPreview(data, body, { media, dark, width });
    void [data, body, media, dark, width, JSON.stringify(data)];
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      html = page();
    }, html ? 250 : 0);
  });

  onMount(() => {
    const follow = () => (dark = scheme.matches);
    scheme.addEventListener('change', follow);
    return () => {
      scheme.removeEventListener('change', follow);
      if (timer) clearTimeout(timer);
    };
  });
</script>

<section class="preview" aria-labelledby="pv-title">
  <div class="bar">
    <h2 id="pv-title">Preview</h2>
    <div class="toggles">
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
    <iframe title="Preview of the article" sandbox="" srcdoc={html} data-width={width} referrerpolicy="no-referrer"></iframe>
  </div>
</section>

<style>
  .preview { display: flex; flex-direction: column; min-height: 0; height: 100%; }
  .bar { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap; margin-bottom: 0.6rem; }
  .bar h2 { margin: 0; font-size: 1rem; }
  .toggles { display: flex; gap: 0.5rem; flex-wrap: wrap; }
  .seg { display: inline-flex; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
  .seg button {
    min-height: 2rem; padding: 0.25rem 0.7rem; font: inherit; font-size: 0.8125rem; font-weight: 600;
    color: var(--text-2); background: var(--surface); border: 0; cursor: pointer;
  }
  .seg button + button { border-left: 1px solid var(--line); }
  .seg button[aria-pressed='true'] { background: var(--soft); color: var(--text); }
  .seg button:focus-visible { outline: 2px solid var(--text); outline-offset: -2px; }
  .stage {
    flex: 1; min-height: 24rem; display: flex; justify-content: center; background: var(--bg-alt);
    border: 1px solid var(--line-soft); border-radius: var(--radius); overflow: hidden;
  }
  iframe { width: 100%; height: 100%; min-height: 24rem; border: 0; background: #fff; }
  .stage.phone { padding: 0.75rem 0; }
  .stage.phone iframe { width: 390px; max-width: 100%; border-radius: 12px; box-shadow: 0 0 0 1px var(--line); }
</style>
