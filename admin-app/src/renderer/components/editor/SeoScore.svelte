<script lang="ts">
  // The "SEO" card of the Wildlife editor's side panel (lib/seoScore.ts counts; this only shows): a ring with the score
  // and its caption, then the seven metrics, each with what it is now, its rate in words (Good, OK, Fix) and its target.
  // The ring is one picture for a screen reader ("SEO score 72 of 100, Solid foundation"); the metrics are a list.
  import Icon from '../../ui/Icon.svelte';
  import { RATE_NAME, seoTone, type SeoResult } from '../../lib/seoScore';

  let { result, testid = 'seo-score' }: { result: SeoResult; testid?: string } = $props();

  const tone = $derived(seoTone(result.score));
  const left = $derived(100 - Math.max(0, Math.min(100, result.score)));
</script>

<section class="seo flat" aria-labelledby="seo-title">
  <h2 class="title" id="seo-title"><Icon name="text-search" size={16} />SEO</h2>

  <div class="ring {tone}" role="img" aria-label="SEO score {result.score} of 100, {result.caption}" data-testid={testid}>
    <div class="dial">
      <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
        <circle class="track" cx="60" cy="60" r="52" />
        <circle class="arc" cx="60" cy="60" r="52" pathLength="100" stroke-dasharray="100" stroke-dashoffset={left} />
      </svg>
      <span class="num figure">{result.score}</span>
    </div>
    <p class="caption">{result.caption}</p>
  </div>

  <ul class="metrics">
    {#each result.metrics as m (m.id)}
      <li data-testid="{testid}-{m.id}">
        <span class="label">{m.label}</span>
        <span class="chip {m.rate}">{RATE_NAME[m.rate]}</span>
        <span class="value">{m.value}</span>
        <span class="want">Target: {m.want}</span>
      </li>
    {/each}
  </ul>
</section>

<style>
  .seo { padding: 1rem 1.25rem; border-radius: var(--radius); min-width: 0; }
  .title { display: flex; align-items: center; gap: 0.5rem; margin: 0 0 1rem; font-size: 1rem; font-weight: 500; }

  .ring { display: grid; justify-items: center; gap: 0.5rem; margin: 0 0 1rem; color: var(--t-danger); }
  .ring.ok { color: var(--t-warn); }
  .ring.good { color: var(--t-ok); }
  .dial { position: relative; display: grid; place-items: center; width: 7.5rem; max-width: 100%; aspect-ratio: 1; }
  .dial svg { grid-area: 1 / 1; width: 100%; height: 100%; transform: rotate(-90deg); }
  .track, .arc { fill: none; stroke-width: 8; }
  .track { stroke: var(--t-hairline); }
  .arc { stroke: currentColor; stroke-linecap: round; }
  .num { grid-area: 1 / 1; font-size: var(--fs-figure); line-height: var(--lh-tight); color: var(--t-text); }
  .caption { margin: 0; font-size: var(--fs-small); font-weight: 500; color: var(--t-text); text-align: center; }

  .metrics { display: grid; margin: 0; padding: 0; list-style: none; }
  .metrics li {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 0.125rem 0.5rem; padding: 0.625rem 0;
    border-top: 1px solid var(--t-hairline);
  }
  .metrics li:last-child { padding-bottom: 0; }
  .label { min-width: 0; font-size: var(--fs-small); font-weight: 500; color: var(--t-text); overflow-wrap: anywhere; }
  .chip {
    padding: 0.0625rem 0.5rem; font-size: var(--fs-caption); font-weight: 600; line-height: var(--lh-body); white-space: nowrap;
    color: var(--t-danger); background: var(--t-danger-bg); border-radius: var(--radius-sm);
  }
  .chip.ok { color: var(--t-warn); background: var(--t-warn-bg); }
  .chip.good { color: var(--t-ok); background: var(--t-ok-bg); }
  .value, .want { grid-column: 1 / -1; min-width: 0; font-size: var(--fs-small); overflow-wrap: anywhere; }
  .value { color: var(--t-text); font-variant-numeric: tabular-nums; }
  .want { color: var(--t-text-muted); }

  /* the ring moves to its new value like a hand settling; with reduced motion it is simply there */
  @media (prefers-reduced-motion: no-preference) {
    .arc { transition: stroke-dashoffset var(--dur-page) var(--ease), stroke var(--dur-small) var(--ease-move); }
    .chip { transition: color var(--dur-small) var(--ease-move), background-color var(--dur-small) var(--ease-move); }
  }
</style>
