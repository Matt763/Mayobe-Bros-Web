<script lang="ts">
  // The small "i" next to a title or a figure. It holds what used to be printed under it as "Source: ..." and the
  // explanations: the text is always in the page (so a screen reader and a test can read it) and is drawn only while
  // the button is hovered or has the focus. The button is a 24 px target (the ring drawn on it is 20 px) with a wider invisible area around it. `text` may be several lines.
  let { text, label = 'About this figure', cls = '', align = 'start', testid, ids, tipTestid }: {
    text: string | string[]; label?: string; cls?: string; align?: 'start' | 'end'; testid?: string;
    /** A test id for each line (same order as `text`; a missing or empty one means none). */
    ids?: (string | undefined)[];
    /** A test id for the whole tooltip. */
    tipTestid?: string;
  } = $props();
  const id = $props.id();
  const lines = $derived(Array.isArray(text) ? text : [text]);
  let tip = $state<HTMLElement | null>(null);

  /** Once the tooltip is drawn: slide it sideways, only as far as needed, so it never runs past either edge of the window
   * (and never makes the page scroll sideways). */
  function place() {
    requestAnimationFrame(() => {
      if (!tip) return;
      tip.style.setProperty('--tip-dx', '0px');
      const r = tip.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      let dx = 0;
      if (r.right > vw - 8) dx = vw - 8 - r.right;
      if (r.left + dx < 8) dx = 8 - r.left;
      tip.style.setProperty('--tip-dx', `${Math.round(dx)}px`);
    });
  }
</script>

<span class="info" data-align={align}>
  <button type="button" class="ibtn" aria-label={label} aria-describedby="{id}-tip" data-testid={testid} onfocus={place} onpointerenter={place}>i</button>
  <span class="tip-text {cls}" role="tooltip" id="{id}-tip" data-testid={tipTestid} bind:this={tip}>{#each lines as l, i (i)}<span class="ln" data-testid={ids?.[i] || undefined}>{l}</span>{/each}</span>
</span>

<style>
  .info { position: relative; display: inline-flex; vertical-align: middle; }
  .ibtn {
    position: relative; width: 1.5rem; height: 1.5rem; display: inline-grid; place-items: center; padding: 0; font: inherit; font-size: 0.6875rem;
    font-weight: 600; font-style: italic; color: var(--t-text-muted); background: none; border: 0; border-radius: 999px; cursor: help;
  }
  .ibtn::before { content: ''; position: absolute; inset: -0.5rem; }
  .ibtn::after { content: ''; position: absolute; inset: 2px; border: 1px solid var(--t-border); border-radius: 999px; pointer-events: none; }
  .ibtn:hover, .ibtn:focus-visible { color: var(--t-text); }
  .ibtn:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  /* Not drawn (display: none) until it is wanted: a hidden box that is still laid out would widen the page when its button
     sits near the right edge. The text stays in the page, so a screen reader reads it as the button's description. */
  .tip-text {
    position: absolute; z-index: 8; top: calc(100% + 0.4rem); left: -0.6rem; width: max-content; max-width: min(21rem, 78vw); padding: 0.55rem 0.7rem;
    display: none; gap: 0.3rem; font-size: 0.8125rem; font-weight: 400; font-style: normal; line-height: 1.4; text-align: left; color: var(--t-text);
    background: var(--t-surface-strong); border: 1px solid var(--t-border); border-radius: var(--radius-sm); box-shadow: var(--t-shadow-lg);
    pointer-events: none; translate: var(--tip-dx, 0px) 0;
  }
  .info[data-align='end'] .tip-text { left: auto; right: -0.6rem; }
  .info:hover .tip-text, .ibtn:focus-visible + .tip-text { display: grid; animation: st-info-in 150ms var(--ease); }
  @keyframes st-info-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
  .ln { display: block; }
  @media (prefers-reduced-motion: reduce) { .tip-text { animation: none !important; } }
</style>
