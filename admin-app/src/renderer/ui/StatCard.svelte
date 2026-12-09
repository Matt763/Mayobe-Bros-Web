<script lang="ts">
  // A dashboard number (old panel stat card): icon tile and 2 px top line in one of six tones, the number, its label.
  // `source` names where the number comes from (tooltip and accessible description: no number without its source).
  import Icon from './Icon.svelte';
  import type { IconName } from './icons';
  import type { Tone } from '../theme/tokens';

  let { label, value, icon, tone, source, onclick }: {
    label: string;
    value: string | number;
    icon: IconName;
    tone: Tone;
    source: string;
    onclick?: () => void;
  } = $props();
</script>

{#snippet body()}
  <span class="tile"><Icon name={icon} size={18} /></span>
  <span class="value">{value}</span>
  <span class="label">{label}</span>
  <span class="visually-hidden">. {source}</span>
{/snippet}

{#if onclick}
  <button type="button" class="stat glass" style:--tone="var(--t-tone-{tone})" title={source} {onclick}>{@render body()}</button>
{:else}
  <div class="stat glass" style:--tone="var(--t-tone-{tone})" title={source}>{@render body()}</div>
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
  @media (prefers-reduced-motion: reduce) { .stat { transition: none; } button.stat:hover { transform: none; } }
</style>
