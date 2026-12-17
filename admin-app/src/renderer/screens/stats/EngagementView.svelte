<script lang="ts">
  // Stats > Engagement: TWO separate groups of cards, never added together and with no total row: events counted on the
  // site (source: our counter, Dar es Salaam days) and reads and comments (source: reads count, UTC days). Each card
  // has the change vs previous only when the floors hold; a card that may not say it shows nothing (the reason is its
  // tooltip). Each group is a chart frame, so the table (with CSV) is one press away.
  import ChartFrame from '../../charts/ChartFrame.svelte';
  import Figure from './Figure.svelte';
  import StatStrip from './StatStrip.svelte';
  import { failedCard, clampedNote, type Loaded } from '../../lib/stats';
  import { engagementGroups, vsNote, engageVsNote } from '../../lib/statsPanels';
  import { chipLabel } from '../../lib/statsCompare';
  import type { StatsRange } from '../../lib/statsView';

  let { loaded, range, today }: { loaded: Loaded | null; range: StatsRange; today: string } = $props();
  const fail = $derived(failedCard(loaded));
  const data = $derived(loaded?.state === 'ok' ? loaded.data : null);
  const groups = $derived(data ? engagementGroups(data, range, today) : null);
  const clamp = $derived(data ? clampedNote(data) : null);
  const label = $derived(data ? chipLabel(range, data.complete) : '');
  const items = $derived(
    data && groups
      ? [
          { g: groups.counter, id: 'counter', vs: vsNote(data, range) },
          { g: groups.engage, id: 'engage', vs: engageVsNote(data, range) },
        ]
      : [],
  );
</script>

{#if fail}
  <p class="none" role="status" data-testid="engagement-fail">{fail.value}</p>
{:else}
  {#if clamp}<p class="clamp" data-testid="part-clamp">{clamp}</p>{/if}
  {#each items as item (item.id)}
    <section class="panel" data-testid="engagement-{item.id}">
      <ChartFrame title={item.g.title} source={item.g.source} note={item.g.note ?? undefined} footer={item.g.footer} about={[item.vs]} table={item.g.table}>
        <StatStrip flat cols={2}>
          {#each item.g.cards as c (c.key)}
            <Figure label={c.label} value={c.value} tip={c.vs.show ? undefined : c.vs.reason} testid="event-card-{c.key}" tipClass="">
              {#if c.note}<p class="note">{c.note}</p>{/if}
              {#if c.vs.show}<p class="vs" data-testid="event-vs">{c.vs.text}<span class="visually-hidden"> ({label})</span></p>{/if}
            </Figure>
          {/each}
        </StatStrip>
      </ChartFrame>
    </section>
  {/each}
{/if}

<style>
  .panel { padding: 1.1rem 1.25rem 1.25rem; border: 1px solid var(--t-hairline); border-radius: var(--radius); background: var(--t-surface); min-width: 0; color: var(--t-text); }
  .vs { margin: 0.1rem 0 0; font-size: 0.8125rem; font-weight: 500; color: var(--t-text); }
  .clamp { margin: 0 0 0.75rem; font-size: 0.8125rem; font-weight: 500; }
  .none { margin: 0; font-size: 0.9375rem; color: var(--t-text-muted); }
</style>
