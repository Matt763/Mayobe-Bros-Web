<script lang="ts">
  // The strip calendar of the range (Data quality): one square per day. Four looks that differ in shape, not only in
  // colour: counted (solid), estimated in part (hatched), without figures (hollow with a cross), today so far (dotted),
  // plus before counting began (faint, empty). The squares are a picture; the same facts are in the sentence and in the
  // list of days that are not plain data, which a screen reader gets in place of the squares.
  import { stripCalendar, STRIP_MAX_DAYS } from '../../lib/statsQuality';

  let { answer, today }: { answer: unknown; today: string } = $props();
  const strip = $derived(stripCalendar(answer, today));
</script>

<div class="strip" data-testid="strip-calendar">
  <p class="sum" data-testid="strip-summary">{strip.summary}</p>
  {#if strip.leftOut > 0}<p class="muted">The strip shows the newest {STRIP_MAX_DAYS} days; {strip.leftOut} older {strip.leftOut === 1 ? 'day is' : 'days are'} not drawn.</p>{/if}
  <div class="cells" aria-hidden="true">
    {#each strip.cells as c (c.day)}<span class="cell" data-kind={c.kind} data-mark-edge title={c.label}></span>{/each}
  </div>
  <ul class="legend">
    <li><span class="cell" data-kind="data" data-mark-edge aria-hidden="true"></span>Counted</li>
    <li><span class="cell" data-kind="estimated" data-mark-edge aria-hidden="true"></span>Estimated in part</li>
    <li><span class="cell" data-kind="gap" data-mark-edge aria-hidden="true"></span>No figures (a gap, not zero)</li>
    <li><span class="cell" data-kind="today" data-mark-edge aria-hidden="true"></span>Today so far</li>
    <li><span class="cell" data-kind="none" data-mark-edge aria-hidden="true"></span>Before counting began</li>
  </ul>
  {#if strip.exceptions.length}
    <ul class="exc" aria-label="Days that are not plain data">
      {#each strip.exceptions as e (e.day)}<li data-kind={e.kind}>{e.text}</li>{/each}
      {#if strip.moreExceptions > 0}<li>And {strip.moreExceptions} more.</li>{/if}
    </ul>
  {/if}
</div>

<style>
  .strip { display: grid; gap: 0.6rem; min-width: 0; }
  p { margin: 0; }
  .sum { font-size: 0.9375rem; font-weight: 600; }
  .muted { font-size: 0.8125rem; color: var(--t-text-muted); }
  .cells { display: flex; flex-wrap: wrap; gap: 3px; }
  .cell { position: relative; display: inline-block; flex: none; box-sizing: border-box; width: 0.9rem; height: 0.9rem; border-radius: 3px; border: 1.5px solid var(--t-series1); background: var(--t-series1); }
  .cell[data-kind='estimated'] { background: repeating-linear-gradient(135deg, var(--t-series1) 0 2px, transparent 2px 5px); }
  .cell[data-kind='gap'] { background: transparent; border: 1.5px dashed var(--t-text-muted); }
  .cell[data-kind='gap']::after { content: '\00d7'; position: absolute; inset: 0; display: grid; place-items: center; font-size: 0.7rem; line-height: 1; color: var(--t-text-muted); }
  .cell[data-kind='today'] { background: linear-gradient(90deg, var(--t-series1) 50%, transparent 50%); border-style: dotted; }
  .cell[data-kind='none'] { background: transparent; border: 1.5px solid var(--t-border); }
  .legend { display: flex; flex-wrap: wrap; gap: 0.3rem 1.1rem; margin: 0; padding: 0; list-style: none; font-size: 0.8125rem; color: var(--t-text-muted); }
  .legend li { display: inline-flex; align-items: center; gap: 0.4rem; }
  .exc { margin: 0; padding: 0 0 0 1.1rem; display: grid; gap: 0.15rem; font-size: 0.8125rem; color: var(--t-text); }
</style>
