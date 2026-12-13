<script lang="ts">
  // A dashboard number (old panel stat card): icon tile and 2 px top line in one of six tones, the number, its label.
  // `source` names where the number comes from (tooltip and accessible description: no number without its source).
  import Icon from './Icon.svelte';
  import type { IconName } from './icons';
  import type { Tone } from '../theme/tokens';
  import Sparkline from '../charts/Sparkline.svelte';
  import type { SparkData } from '../lib/stats';

  // Optional extras for the site figures: `sourceLine` (the source shown in words under the number), `notes` (short
  // lines under it), `spark` (a sparkline) with `sparkText` (the same days in words: the picture is never the only way
  // to read it) and `title` (a longer tooltip).
  let { label, value, icon, tone, source, sourceLine, notes, spark, sparkText, title, onclick }: {
    label: string;
    value: string | number;
    icon: IconName;
    tone: Tone;
    source: string;
    sourceLine?: string;
    notes?: string[];
    spark?: SparkData | null;
    sparkText?: string;
    title?: string;
    onclick?: () => void;
  } = $props();
</script>

{#snippet body()}
  <span class="tile"><Icon name={icon} size={18} /></span>
  <span class="value">{value}</span>
  <span class="label">{label}</span>
  {#if spark}<span class="spark" data-testid="card-spark"><Sparkline points={spark.points} est={spark.est} partial={spark.partial} width={140} height={34} /></span>{/if}
  {#if sparkText}<span class="visually-hidden" data-testid="card-spark-text">{sparkText}</span>{/if}
  {#each notes ?? [] as n (n)}<span class="note">{n}</span>{/each}
  {#if sourceLine}<span class="srcline">Source: {sourceLine}</span>{/if}
  <span class="visually-hidden">. {source}</span>
{/snippet}

{#if onclick}
  <button type="button" class="stat glass" style:--tone="var(--t-tone-{tone})" title={title ?? source} {onclick}>{@render body()}</button>
{:else}
  <div class="stat glass" style:--tone="var(--t-tone-{tone})" title={title ?? source}>{@render body()}</div>
{/if}

<style>
  .stat {
    position: relative; display: grid; justify-items: start; gap: 0.35rem; padding: 1.1rem 1.15rem 1rem; min-width: 0; overflow: hidden;
    border-radius: var(--radius); color: var(--t-text); font: inherit; text-align: left;
    transition: transform 0.25s;
  }
  .stat::before { content: ''; position: absolute; inset: 0 0 auto; height: 2px; background: var(--tone); }
  button.stat { cursor: pointer; }
  button.stat:hover { transform: translateY(-2px) scale(1.025); }
  button.stat:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .tile {
    display: grid; place-items: center; width: 2.5rem; height: 2.5rem; border-radius: 12px; color: var(--tone);
    background: color-mix(in srgb, var(--tone) 10%, transparent); margin-bottom: 0.35rem;
  }
  .value { font-size: 1.375rem; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.2; overflow-wrap: anywhere; }
  .label { font-size: 0.8125rem; font-weight: 500; color: var(--t-text-muted); overflow-wrap: anywhere; }
  .note, .srcline { font-size: 0.8125rem; color: var(--t-text-muted); overflow-wrap: anywhere; }
  .spark { display: block; max-width: 100%; margin-top: 0.1rem; }
  @media (prefers-reduced-motion: reduce) { .stat { transition: none; } button.stat:hover { transform: none; } }
</style>
