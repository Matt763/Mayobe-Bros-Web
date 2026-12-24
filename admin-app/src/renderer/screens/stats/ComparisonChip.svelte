<script lang="ts">
  // The comparison chip of a card: arrow, word and whole percent with what is compared, or "No comparison" with the
  // reason in a tooltip (an info button, reachable by keyboard; a 44 px target around the small button). Null: nothing.
  import { chipTip, type Chip } from '../../lib/statsCompare';

  let { chip, testid, id }: { chip: Chip | null; testid: string; id: string } = $props();
  const tid = $derived(`${id}-tip`);
</script>

{#if chip}
  <p class="chip-row" data-testid={testid}>
    {#if chip.show}
      <span class="chip" data-dir={chip.direction}>{chip.text}</span>
      <span class="chip-label">{chip.label}</span>
    {:else}
      <span class="chip none">No comparison</span>
    {/if}
    <span class="tip">
      <button type="button" class="tip-btn tip-hit" aria-label={chip.show ? 'About this comparison' : 'Why there is no comparison'} aria-describedby={tid}>i</button>
      <span class="tip-text" role="tooltip" id={tid}>{chipTip(chip)}</span>
    </span>
  </p>
{/if}

<style>
  .chip-row { margin: 0; display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap; font-size: 0.8125rem; }
  .chip { display: inline-flex; align-items: center; font-weight: 500; font-variant-numeric: tabular-nums; color: var(--t-text); }
  .chip.none { font-weight: 400; color: var(--t-text-muted); }
  .chip-label { color: var(--t-text-muted); }
  .tip { position: relative; display: inline-flex; }
  .tip-btn {
    position: relative; width: 1.5rem; height: 1.5rem; display: inline-grid; place-items: center; padding: 0; font: inherit; font-size: 0.6875rem;
    font-weight: 600; font-style: italic; color: var(--t-text-muted); background: none; border: 0;
    border-radius: 999px; cursor: help;
  }
  .tip-btn::after { content: ''; position: absolute; inset: 2px; border: 1px solid var(--t-border); border-radius: 999px; pointer-events: none; } /* the 20 px ring on a 24 px target */
  .tip-hit { position: relative; }
  .tip-btn:hover { color: var(--t-text); }
  .tip-hit::before { content: ''; position: absolute; inset: -0.65rem; } /* 24 px + 2 x 10.4 px = about 45 px around the button */
  .tip-btn:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .tip-text {
    position: absolute; z-index: 5; top: calc(100% + 0.4rem); left: -6rem; width: 17rem; padding: 0.6rem 0.7rem;
    font-size: 0.8125rem; font-weight: 400; line-height: 1.4; color: var(--t-text); background: var(--t-surface-strong);
    border: 1px solid var(--t-border); border-radius: var(--radius-sm); box-shadow: var(--t-shadow-lg);
    opacity: 0; transform: translateY(-4px); pointer-events: none; transition: opacity 0.2s, transform 0.2s;
  }
  .tip:hover .tip-text, .tip-btn:focus-visible + .tip-text { opacity: 1; transform: translateY(0); }
  @media (prefers-reduced-motion: reduce) { .tip-text { transition: none; transform: none; } }
</style>
