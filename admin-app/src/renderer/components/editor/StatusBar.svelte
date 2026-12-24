<script lang="ts">
  // The status bar under the text (spec 3.1): words and reading time (counted the way the site's build counts them,
  // lib/textstats.ts), the reading grade, the kind of block the cursor is in, "N of M checks passed" (opens the Checks
  // card), the save state and the focus toggle. It stays at the bottom of the window while the text scrolls.
  import Icon from '../../ui/Icon.svelte';
  import type { TextStats } from '../../lib/textstats';
  import { shortcutHint } from '../../lib/shortcuts';

  let { stats, grade, passed, total, saveText, saveWarn, blockLabel, focusMode, onChecks, onFocus }: {
    stats: TextStats;
    grade: number | null;
    passed: number;
    total: number;
    saveText: string;
    saveWarn: boolean;
    blockLabel: string;
    focusMode: boolean;
    onChecks: () => void;
    onFocus: () => void;
  } = $props();

  const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
  const allPassed = $derived(passed === total);
</script>

<div class="bar" role="group" aria-label="About this text">
  <ul class="facts">
    <li title="Counted the way the site's build counts words">{plural(stats.words, 'word', 'words')}</li>
    <li title="At 200 words a minute">{stats.minutes} min read</li>
    {#if grade !== null}
      <li class="opt" class:warn={grade > 9.5} title="Reading grade from the site's build (Flesch-Kincaid). The writing guide asks for 8 or lower.">Reading grade {grade}</li>
    {/if}
    <li class="opt" title="The kind of block the cursor is in" data-testid="block-kind">{blockLabel}</li>
  </ul>
  <div class="end">
    <button type="button" class="checks" class:ok={allPassed} onclick={onChecks} aria-controls="checks-card"
      title="The site's build checks and the writing guide's rules. Open the Checks card.">
      <span class="ic"><Icon name={allPassed ? 'circle-check' : 'circle-alert'} size={16} /></span>{passed} of {total} checks passed
    </button>
    <span class="state" data-testid="save-state" role="status" class:warn={saveWarn}>{saveText}</span>
    <button type="button" class="focus" aria-pressed={focusMode} onclick={onFocus} title={`Focus mode (${shortcutHint('focus')})`} aria-label="Focus mode">
      <Icon name={focusMode ? 'minimize-2' : 'maximize-2'} size={16} />
    </button>
  </div>
</div>

<style>
  .bar {
    position: sticky; bottom: 0; z-index: 12; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.25rem 1.25rem;
    padding: 0.5rem 1rem 0.5rem max(1rem, calc((100% - 56rem) / 2 + var(--gutter, 4.5rem) - 0.75rem)); font-size: 0.8125rem; color: var(--t-text-muted); background: var(--t-surface-strong); border-top: 1px solid var(--t-hairline);
    border-radius: 0 0 var(--radius-lg) var(--radius-lg);
  }
  .facts { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; }
  .facts li { white-space: nowrap; font-variant-numeric: tabular-nums; }
  .facts li.warn { color: var(--t-warn); font-weight: 500; }
  .end { display: flex; align-items: center; gap: 0.75rem; flex-wrap: wrap; }
  .checks {
    display: inline-flex; align-items: center; gap: 0.25rem; min-height: 1.75rem; padding: 0.125rem 0.5rem; font: inherit; font-weight: 500;
    color: var(--t-text-muted); background: transparent; border: 0; border-radius: var(--radius-sm); cursor: pointer; white-space: nowrap;
  }
  .checks:hover { background: var(--t-hover); }
  .checks .ic { display: grid; color: var(--t-warn); }
  .checks.ok .ic { color: var(--t-ok); }
  .checks:focus-visible, .focus:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .state { font-weight: 500; color: var(--t-ok); min-width: 3.5rem; }
  .state.warn { color: var(--t-danger); }
  .focus { display: grid; place-items: center; width: 1.75rem; height: 1.75rem; padding: 0; color: var(--t-text); background: transparent; border: 1px solid transparent; border-radius: var(--radius-sm); cursor: pointer; }
  .focus:hover, .focus[aria-pressed='true'] { background: var(--t-hover); }
</style>
