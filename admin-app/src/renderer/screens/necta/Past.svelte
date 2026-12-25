<script lang="ts">
  // What was done before (every run, newest first) and the exams the owner put aside.
  import { dayOf, lasts, NECTA_TEXT as T, pastState, type Found, type Past } from '../../lib/nectaResults';
  import { formatNumber } from '../../lib/format';
  import Button from '../../ui/Button.svelte';
  import Card from '../../ui/Card.svelte';
  import Chip from '../../ui/Chip.svelte';

  let { history, ignored, busy, publishing, onTakeOff, onRestore }: {
    history: Past[];
    ignored: Found[];
    busy: boolean;
    publishing: boolean;
    onTakeOff: (p: Past) => void;
    onRestore: (f: Found) => void;
  } = $props();
  const uid = $props.id();
</script>

{#if history.length}
  <Card class="list" data-testid="necta-history" aria-labelledby="{uid}-h">
    <h2 class="necta-part" id="{uid}-h">History</h2>
    <ul>
      {#each history as p (p.id)}
        {@const s = pastState(p.state)}
        <li>
          <div class="who">
            <p class="name">{p.name} {#if s.live}<Chip kind="live" />{:else}<span class="tag">{s.word}</span>{/if}</p>
            <p class="facts">{dayOf(p.at)}{#if p.schools}{` · ${formatNumber(p.schools)} schools`}{/if}{#if p.minutes}{` · took ${lasts(p.minutes)}`}{/if}</p>
            {#if p.note}<p class="facts">{p.note}</p>{/if}
          </div>
          {#if p.state === 'live'}
            <div class="acts">
              {#if p.url}<a href={p.url} target="_blank" rel="noopener noreferrer" aria-label="{T.view}: {p.name}">{T.view}</a>{/if}
              {#if publishing}<Button size="sm" variant="ghost" aria-disabled={busy} aria-label="{T.takeOff}: {p.name}" onclick={() => onTakeOff(p)}>{T.takeOff}</Button>{/if}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </Card>
{/if}

{#if ignored.length}
  <Card class="list" data-testid="necta-ignored" aria-labelledby="{uid}-i">
    <h2 class="necta-part" id="{uid}-i">Ignored</h2>
    <ul>
      {#each ignored as f (f.exam)}
        <li>
          <div class="who"><p class="name">{f.name}</p>{#if !f.supported}<p class="facts">{f.label ? T.noLabel(f) : 'Not supported yet'}</p>{/if}</div>
          <div class="acts"><Button size="sm" variant="ghost" aria-disabled={busy} aria-label="{T.restore} {f.name}" onclick={() => onRestore(f)}>{T.restore}</Button></div>
        </li>
      {/each}
    </ul>
  </Card>
{/if}

<style>
  p { margin: 0; }
  ul { margin: 0; padding: 0; list-style: none; }
  li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.25rem 1rem; min-height: 3.5rem; padding: 0.625rem 0; border-bottom: 1px solid var(--t-hairline); }
  li:last-child { padding-bottom: 0; border-bottom: 0; }
  .name { display: flex; flex-wrap: wrap; align-items: center; gap: 0.625rem; font-weight: 500; }
  .facts { font-size: 0.875rem; color: var(--t-text-muted); font-variant-numeric: tabular-nums; }
  .acts { display: flex; align-items: center; gap: 0.5rem; }
  a { padding: 0.25rem 0.5rem; font-size: 0.875rem; font-weight: 500; border-radius: var(--radius-sm); }
  a:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
</style>
