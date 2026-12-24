<script lang="ts">
  // A label that may be longer than its place (a Swahili page title, an 80-character campaign, a referrer, a 404 path):
  // one line with an ellipsis. When the text really is cut, the full text is also in a tooltip that opens on hover AND
  // on keyboard focus (the cut text takes a Tab stop of its own, unless it holds a control that already has one: `own`),
  // stays while the pointer is on it, and Escape closes it (WCAG 1.4.13). The text itself is always whole in the page
  // (the ellipsis is only drawn), so a screen reader reads it all and the tooltip is hidden from it. The same text is
  // in the table behind every chart. `lines` > 1 clamps to that many lines instead of one.
  import type { Snippet } from 'svelte';
  let {
    text, full, tag = 'span', lines = 1, own = false, children,
  }: { text: string; full?: string; tag?: string; lines?: number; own?: boolean; children?: Snippet } = $props();

  let box: HTMLElement | undefined = $state();
  let cut = $state(false);
  let off = $state(false);
  let end = $state(false); // the tooltip would run past the right edge of the window: open it leftwards
  let wrap: HTMLElement | undefined = $state();
  function place() {
    if (!wrap) return;
    const l = wrap.getBoundingClientRect().left;
    const w = Math.min(30 * 16, innerWidth * 0.85);
    end = l + w > innerWidth - 8;
  }

  function measure() {
    // `own`: the clipped thing is the control inside (it draws its own ellipsis), not the wrapper
    const el = own ? (box?.firstElementChild as HTMLElement | null) : box;
    if (!el) return;
    cut = lines > 1 ? el.scrollHeight > el.clientHeight + 1 : el.scrollWidth > el.clientWidth + 1;
  }
  $effect(() => {
    void text;
    if (!box) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    if (own && box.firstElementChild) ro.observe(box.firstElementChild);
    return () => ro.disconnect();
  });
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape' && cut && !off) {
      off = true;
      e.stopPropagation();
    }
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<span class="trunc" class:off bind:this={wrap} onkeydown={key} onmouseenter={place} onfocusin={place} onmouseleave={() => (off = false)} onfocusout={() => (off = false)}>
  <svelte:element
    this={tag}
    bind:this={box}
    class="t"
    class:multi={lines > 1}
    style:--lines={lines}
    tabindex={cut && !own ? 0 : undefined}
  >{#if children}{@render children()}{:else}{text}{/if}</svelte:element>
  {#if cut}<span class="tip" class:end aria-hidden="true">{full ?? text}</span>{/if}
</span>

<style>
  .trunc { position: relative; display: block; min-width: 0; max-width: 100%; }
  .t { display: block; min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin: 0; font: inherit; color: inherit; }
  .t.multi { white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: var(--lines); line-clamp: var(--lines); }
  .t:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; border-radius: 4px; }
  .tip {
    display: none; position: absolute; left: 0; top: calc(100% + 0.2rem); z-index: 40; width: max-content;
    max-width: min(30rem, 85vw); padding: 0.5rem 0.75rem; border-radius: var(--radius-sm); white-space: normal; overflow-wrap: anywhere;
    background: var(--t-surface-strong); color: var(--t-text); border: 1px solid var(--t-border);
    font-size: 0.8125rem; font-weight: 400; line-height: 1.4; box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
  }
  .tip.end { left: auto; right: 0; }
  .trunc:not(.off):hover > .tip, .trunc:not(.off):focus-within > .tip { display: block; }
</style>
