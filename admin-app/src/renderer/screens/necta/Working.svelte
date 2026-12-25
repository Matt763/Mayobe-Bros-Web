<script lang="ts">
  // A run on its way: the stages as a short list with the current one open, and what can be done about it. The same list shows
  // a run that is paused or has stopped (needs attention): then it says what happened, what it means and what to press.
  import { attention, missingLine, NECTA_TEXT as T, share, stageLine, stages, when, type Run } from '../../lib/nectaResults';
  import { formatNumber } from '../../lib/format';
  import Button from '../../ui/Button.svelte';
  import Card from '../../ui/Card.svelte';
  import Icon from '../../ui/Icon.svelte';

  let { run, now, busy, onPause, onResume, onAccept, onReport, onCancel }: {
    run: Run;
    /** The server's clock in the same answer. */
    now: number;
    busy: boolean;
    onPause: () => void;
    onResume: () => void;
    onAccept: () => void;
    onReport: () => void;
    onCancel: () => void;
  } = $props();
  const uid = $props.id();
  const stopped = $derived(run.state === 'needs attention');
  const paused = $derived(run.state === 'paused');
  const help = $derived(stopped ? attention(run) : null);
  const part = $derived(share(run));
  const line = $derived(stageLine(run));
  const missing = $derived(missingLine(run));
</script>

<!-- after a stop the buttons stand right under the words that name them; otherwise the way comes first -->
{#snippet actions()}
  <div class="actions">
    {#if stopped}
      <!-- with a report, trying again helps only after the program was updated: the report comes first -->
      {#if run.report}<Button variant="primary" icon="copy" aria-disabled={busy} onclick={onReport}>{T.report}</Button>{/if}
      <Button variant={run.report ? 'secondary' : 'primary'} aria-disabled={busy} onclick={onResume}>{T.retry}</Button>
      {#if run.ask === 'number'}<Button aria-disabled={busy} onclick={onAccept}>{T.accept}</Button>{/if}
    {:else if paused}
      <Button variant="primary" aria-disabled={busy} onclick={onResume}>{T.resume}</Button>
    {:else if run.state !== 'publishing'}
      <Button aria-disabled={busy} onclick={onPause}>{T.pause}</Button>
    {/if}
    {#if run.state !== 'publishing'}<Button variant="ghost" aria-disabled={busy} onclick={onCancel}>{T.cancel}</Button>{/if}
    {#if !stopped}<p class="note">{paused ? T.pausedNote : T.goesOn}</p>{/if}
  </div>
{/snippet}

<Card data-testid="necta-run" data-state={run.state} aria-labelledby="{uid}-h">
  <h2 class="necta-title" id="{uid}-h" tabindex="-1">{run.name}{#if stopped}{' needs your attention'}{:else if paused}{' is paused'}{/if}</h2>

  {#if stopped && help}
    <div class="help" data-testid="necta-attention">
      <Icon name="circle-alert" size={20} />
      <div>
        <p class="what">{run.note || 'The work stopped.'}</p>
        <p>{help.means}</p>
        <p>{help.press}</p>
      </div>
    </div>
    {@render actions()}
  {/if}

  <ol class="stages">
    {#each stages(run) as s (s.state)}
      <li class={s.status} aria-current={s.status === 'now' || s.status === 'stopped' ? 'step' : undefined}>
        <span class="mark" aria-hidden="true">{#if s.status === 'done'}<Icon name="check" size={14} />{/if}</span>
        <div class="body">
          <p class="name">{s.label}{#if s.status === 'done'}<span class="visually-hidden">, done</span>{/if}
            {#if s.at}<span class="at">{when(s.at, now)}</span>{/if}</p>
          {#if s.status === 'now' || s.status === 'stopped'}
            {#if line}<p class="line" data-testid="necta-progress">{line}</p>{/if}
            {#if part !== null}
              <div class="bar" role="progressbar" aria-label={part.of} aria-valuemin={0} aria-valuemax={part.total} aria-valuenow={part.done}
                aria-valuetext="{formatNumber(part.done)} of {formatNumber(part.total)}"><span style:transform="scaleX({part.done / part.total})"></span></div>
            {/if}
            {#if missing}<p class="line">{missing}</p>{/if}
          {/if}
        </div>
      </li>
    {/each}
  </ol>

  {#if !stopped}{@render actions()}{/if}
</Card>

<style>
  p { margin: 0; }
  .help { display: flex; gap: 0.75rem; margin-top: 1rem; padding: 1rem 1.125rem; border-radius: var(--radius-sm); background: var(--t-warn-bg); color: var(--t-text); }
  .help > :global(.icon) { margin-top: 0.125rem; color: var(--t-warn); }
  .help div { display: grid; gap: 0.375rem; max-width: 42rem; }
  .what { font-weight: 600; }

  .stages { margin: 1.5rem 0 0; padding: 0; list-style: none; }
  li { position: relative; display: flex; gap: 0.875rem; padding-bottom: 0.875rem; color: var(--t-text-muted); }
  li:last-child { padding-bottom: 0; }
  /* the way between two stages */
  li:not(:last-child)::before { content: ''; position: absolute; left: calc(0.6875rem - 0.5px); top: 1.625rem; bottom: 0.125rem; width: 1px; background: var(--t-hairline); }
  .mark { flex: none; display: grid; place-items: center; width: 1.375rem; height: 1.375rem; margin-top: 0.0625rem; border-radius: 50%; border: 1px solid var(--t-border); color: var(--t-text); }
  .done .mark { border-color: transparent; background: var(--t-ok-bg); color: var(--t-ok); }
  .now .mark { border: 0.375rem solid var(--t-accent-fill); }
  .stopped .mark { border: 0.375rem solid var(--t-warn); }
  .body { flex: 1; min-width: 0; }
  .name { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 0.75rem; }
  .now .name, .stopped .name { font-weight: 600; color: var(--t-text); }
  .done .name { color: var(--t-text); }
  .at { font-size: var(--fs-small); font-weight: 400; color: var(--t-text-muted); font-variant-numeric: tabular-nums; }
  .line { margin-top: 0.125rem; max-width: 42rem; color: var(--t-text); font-variant-numeric: tabular-nums; }
  .bar { height: 0.375rem; margin: 0.625rem 0 0.5rem; max-width: 32rem; border-radius: 999px; background: var(--t-selected); overflow: hidden; }
  .bar span { display: block; height: 100%; border-radius: inherit; background: var(--t-accent-fill); transform-origin: left; }
  @media (prefers-reduced-motion: no-preference) { .bar span { transition: transform var(--dur-page) var(--ease-move); } }

  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-top: 1.25rem; }
  .note { font-size: 0.875rem; color: var(--t-text-muted); }
  .note:not(:first-child) { margin-left: 0.5rem; }
</style>
