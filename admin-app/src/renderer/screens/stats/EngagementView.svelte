<script lang="ts">
  // Stats > Engagement: TWO separate groups of cards, never added together and with no total row: events counted on the
  // site (source: our counter, Dar es Salaam days) and reads and comments (source: reads count, UTC days). Each card
  // has the change vs previous only when the floors hold; a card that may not say it shows nothing (the reason is its
  // tooltip). Each group is a chart frame, so the table (with CSV) is one press away.
  import ChartFrame from '../../charts/ChartFrame.svelte';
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
    <section class="card glass" data-testid="engagement-{item.id}">
      <ChartFrame title={item.g.title} source={item.g.source} note={item.g.note ?? undefined} footer={item.g.footer} table={item.g.table}>
        <div class="cards">
          {#each item.g.cards as c (c.key)}
            <section class="mini" title={c.vs.show ? undefined : c.vs.reason} data-testid="event-card-{c.key}">
              <p class="l">{c.label}</p>
              <p class="v">{c.value}</p>
              {#if c.note}<p class="n">{c.note}</p>{/if}
              {#if c.vs.show}<p class="vs" data-testid="event-vs">{c.vs.text}<span class="visually-hidden"> ({label})</span></p>{/if}
            </section>
          {/each}
        </div>
      </ChartFrame>
      <p class="foot">{item.vs}</p>
    </section>
  {/each}
{/if}

<style>
  .card { padding: 1.25rem; border-radius: var(--radius); min-width: 0; color: var(--t-text); display: grid; gap: 0.6rem; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: 0.75rem; }
  .mini { padding: 0.75rem 0.9rem; border: 1px solid var(--t-border); border-radius: 10px; min-width: 0; }
  .l, .n, .vs, .foot { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .v { margin: 0.15rem 0; font-size: 1.5rem; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--t-text); }
  .vs { margin-top: 0.25rem; color: var(--t-text); font-weight: 600; }
  .clamp { margin: 0; font-size: 0.8125rem; font-weight: 600; }
  .none { margin: 0; font-size: 0.9375rem; font-weight: 600; color: var(--t-text-muted); }
</style>
