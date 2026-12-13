<script lang="ts">
  // Stats > Data quality (owner and admin; the server refuses a publisher): is the counter whole, and if not, why. Not the
  // Insight "Quality" report (that one checks posts). Sections, each with its source: the sources and their state, the
  // strip calendar of the range, accepted and set-aside counts per day (by reason, counts only), failed and lost days, the
  // send rate with its log, the UTC budget, and the fixed notes. A request that failed or was refused shows its sentence and
  // no figure.
  import DataTable from '../../charts/DataTable.svelte';
  import StripCalendar from './StripCalendar.svelte';
  import { failedCard, sourceLabel, clampedNote, type Loaded } from '../../lib/stats';
  import { qualitySources, qualityDays, qualityJobs, qualityRate, qualityBudget, capSentence, capDay, capResumed, qualityNotes } from '../../lib/statsQuality';
  import type { StatsRange } from '../../lib/statsView';

  let { loaded, today }: { loaded: Loaded | null; range: StatsRange; today: string } = $props();
  const fail = $derived(failedCard(loaded));
  const data = $derived(loaded?.state === 'ok' ? loaded.data : null);
  const src = $derived(sourceLabel(typeof data?.source === 'string' ? data.source : 'counter'));
  const sources = $derived(data ? qualitySources(data) : []);
  const days = $derived(data ? qualityDays(data, 31) : null);
  const jobs = $derived(data ? qualityJobs(data) : null);
  const rate = $derived(data ? qualityRate(data) : null);
  const budget = $derived(data ? qualityBudget(data) : null);
  const cap = $derived(data ? capSentence(data) : null);
  const capD = $derived(data ? capDay(data) : null);
  const resumed = $derived(data ? capResumed(data) : false);
  const notes = $derived(data ? qualityNotes(data) : []);
  const clamp = $derived(data ? clampedNote(data) : null);
</script>

{#if fail}
  <p class="none" role="status" data-testid="quality-fail">{fail.value}</p>
{:else if data && days && jobs && rate && budget}
  {#if clamp}<p class="clamp" data-testid="part-clamp">{clamp}</p>{/if}

  <section class="card glass" aria-labelledby="dq-sources" data-testid="dq-sources">
    <h3 id="dq-sources">Sources</h3>
    <p class="src">Source: {src}</p>
    <ul class="srcs">
      {#each sources as s (s.id)}
        <li>
          <span class="name">{s.name}</span>
          <span class="state" data-connected={s.connected === 'Connected'}>{s.connected}</span>
          <span class="meta">Last sync: {s.sync}.</span>
          {#if s.error}<span class="err">Last error: {s.error}</span>{/if}
        </li>
      {/each}
    </ul>
  </section>

  <section class="card glass" aria-labelledby="dq-strip">
    <h3 id="dq-strip">Days of the range</h3>
    <p class="src">Source: {src}</p>
    <StripCalendar answer={data} {today} />
  </section>

  <section class="card glass" aria-labelledby="dq-days" data-testid="dq-days">
    <h3 id="dq-days">Accepted and set aside, by day</h3>
    <p class="src">Source: {src}</p>
    <p class="muted">Counts only, by reason. Views from browsers that send Do Not Track or Global Privacy Control are counted as views and are not tied to anyone.</p>
    {#if days.leftOut > 0}<p class="muted">The newest {days.rows.length} days are listed; {days.leftOut} older {days.leftOut === 1 ? 'day is' : 'days are'} left out.</p>{/if}
    <DataTable columns={days.table.columns} rows={days.table.rows} caption="Accepted and set aside, by day. Source: {src}" />
  </section>

  <section class="card glass" aria-labelledby="dq-jobs" data-testid="dq-jobs">
    <h3 id="dq-jobs">Failed and lost days</h3>
    <p class="src">Source: {src} (its daily jobs)</p>
    {#if jobs.rows.length === 0}
      <p class="muted">No failed or lost days.</p>
    {:else}
      {#if jobs.truncated}<p class="muted">Only the newest are listed.</p>{/if}
      <DataTable columns={jobs.table.columns} rows={jobs.table.rows} caption="Failed and lost days. Source: {src}" />
    {/if}
  </section>

  <section class="card glass" aria-labelledby="dq-rate" data-testid="dq-rate">
    <h3 id="dq-rate">Send rate and budget</h3>
    <p class="src">Source: {src}</p>
    <p class="strong">{rate.now}</p>
    {#if cap}<p class="strong cap" data-testid="dq-cap">UTC day {capD}. {cap}</p>{#if resumed}<p class="muted">Counting has been switched back on since.</p>{/if}{/if}
    {#each budget.lines as line (line)}<p class="muted">{line}</p>{/each}
    {#if rate.log.length}
      <h4>Recent changes of the rate (times in UTC)</h4>
      <ul class="log">
        {#each rate.log as l (l.at + l.rate + l.reason)}<li><span class="when">{l.at}</span> <strong>{l.rate}</strong> <span class="muted">{l.reason}</span></li>{/each}
      </ul>
    {/if}
  </section>

  <section class="card glass" aria-labelledby="dq-notes" data-testid="dq-notes">
    <h3 id="dq-notes">Good to know</h3>
    <ul class="notes">{#each notes as n (n)}<li>{n}</li>{/each}</ul>
  </section>
{/if}

<style>
  .card { padding: 1.25rem; border-radius: var(--radius); min-width: 0; color: var(--t-text); display: grid; gap: 0.6rem; }
  h3 { margin: 0; font-size: 1rem; }
  h4 { margin: 0.4rem 0 0; font-size: 0.875rem; }
  p { margin: 0; }
  .src { font-size: 0.8125rem; color: var(--t-text-muted); }
  .muted { font-size: 0.8125rem; color: var(--t-text-muted); }
  .strong { font-size: 0.9375rem; font-weight: 600; }
  .cap { color: var(--t-danger); }
  .clamp { font-size: 0.8125rem; font-weight: 600; }
  .none { margin: 0; font-size: 0.9375rem; font-weight: 600; color: var(--t-text-muted); }
  .srcs { display: grid; gap: 0.5rem; margin: 0; padding: 0; list-style: none; }
  .srcs li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.2rem 0.75rem; padding: 0.5rem 0; border-bottom: 1px solid var(--t-hairline); }
  .srcs li:last-child { border-bottom: 0; }
  .name { font-weight: 600; min-width: 11rem; }
  .state { font-size: 0.8125rem; font-weight: 700; padding: 0.1rem 0.5rem; border-radius: 999px; border: 1px solid currentColor; }
  .state[data-connected='true'] { color: var(--t-ok); }
  .state[data-connected='false'] { color: var(--t-text-muted); }
  .meta { font-size: 0.8125rem; color: var(--t-text-muted); }
  .err { flex-basis: 100%; font-size: 0.8125rem; color: var(--t-danger); }
  .log { margin: 0; padding: 0; list-style: none; display: grid; gap: 0.3rem; font-size: 0.8125rem; }
  .when { font-variant-numeric: tabular-nums; }
  .notes { margin: 0; padding: 0 0 0 1.1rem; display: grid; gap: 0.3rem; font-size: 0.875rem; }
</style>
