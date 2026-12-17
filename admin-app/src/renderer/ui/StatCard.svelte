<script lang="ts">
  // A dashboard number: the label, the figure, and a short change or caveat line. Nothing else is drawn. `source` says
  // where the number comes from (the card's tooltip and its accessible description: no number without its source);
  // `title` is a longer tooltip. `sparkText` is the same days in words for a screen reader (the picture is gone, the
  // words stay). `size="lg"` is the wider card with the bigger figure.

  let { label, value, source, notes, sparkText, title, size = 'md', onclick }: {
    label: string;
    value: string | number;
    source: string;
    notes?: string[];
    sparkText?: string;
    title?: string;
    size?: 'md' | 'lg';
    onclick?: () => void;
  } = $props();
</script>

{#snippet body()}
  <span class="label">{label}</span>
  <span class="value">{value}</span>
  {#each notes ?? [] as n (n)}<span class="note">{n}</span>{/each}
  {#if sparkText}<span class="visually-hidden" data-testid="card-spark-text">{sparkText}</span>{/if}
  <span class="visually-hidden">. {source}</span>
{/snippet}

{#if onclick}
  <button type="button" class="stat flat {size}" title={title ?? source} {onclick}>{@render body()}</button>
{:else}
  <div class="stat flat {size}" title={title ?? source}>{@render body()}</div>
{/if}

<style>
  .stat {
    display: grid; align-content: start; justify-items: start; gap: 0.25rem; padding: 1rem 1.25rem; min-width: 0;
    border-radius: var(--radius); color: var(--t-text); font: inherit; text-align: left;
  }
  .stat.lg { padding: 1.25rem 1.5rem; gap: 0.375rem; }
  button.stat { cursor: pointer; }
  button.stat:hover { background: color-mix(in srgb, var(--t-text) 3%, var(--t-surface)); }
  button.stat:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .label { font-size: 0.8125rem; font-weight: 400; color: var(--t-text-muted); overflow-wrap: anywhere; }
  .value { font-size: 1.75rem; font-weight: 500; font-variant-numeric: tabular-nums; line-height: 1.15; overflow-wrap: anywhere; }
  .lg .value { font-size: 2.25rem; line-height: 1.1; }
  .note { font-size: 0.8125rem; color: var(--t-text-muted); overflow-wrap: anywhere; }
</style>
