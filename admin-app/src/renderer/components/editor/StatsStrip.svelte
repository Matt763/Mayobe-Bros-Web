<script lang="ts">
  // The strip over the editor (old panel's stats bar, spec 5.9): words, sentences, paragraphs, reading time and the
  // reading grade (all from lib/textstats.ts, counted the way the site's build counts them), "N of M checks passed"
  // (a button that opens the Checks card) and the save state. Every number names its source in its tooltip.
  import Icon from '../../ui/Icon.svelte';
  import type { TextStats } from '../../lib/textstats';

  let { stats, grade, passed, total, saveText, saveWarn, onChecks }: {
    stats: TextStats;
    grade: number | null;
    passed: number;
    total: number;
    saveText: string;
    saveWarn: boolean;
    onChecks: () => void;
  } = $props();

  const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
  const allPassed = $derived(passed === total);
</script>

<div class="strip" role="group" aria-label="About this text">
  <ul class="facts">
    <li title="Counted the way the site's build counts words">{plural(stats.words, 'word', 'words')}</li>
    <li title="Sentences end at a full stop, question mark or exclamation mark">{plural(stats.sentences, 'sentence', 'sentences')}</li>
    <li title="Paragraph blocks of the text, counted like the build's long-paragraph check (headings not counted)">{plural(stats.paragraphs, 'paragraph', 'paragraphs')}</li>
    <li title="At 200 words a minute"><Icon name="clock" size={16} />{stats.minutes} min read</li>
    {#if grade !== null}
      <li title="Reading grade from the site's build (Flesch-Kincaid). The writing guide asks for 8 or lower." class:warn={grade > 9.5}>Reading grade {grade}</li>
    {/if}
  </ul>
  <div class="end">
    <button type="button" class="checks" class:ok={allPassed} onclick={onChecks} aria-controls="checks-card"
      title="The site's build checks and the writing guide's rules. Open the Checks card.">
      <Icon name={allPassed ? 'circle-check' : 'circle-alert'} size={16} />{passed} of {total} checks passed
    </button>
    <span class="state" data-testid="save-state" role="status" class:warn={saveWarn}>{saveText}</span>
  </div>
</div>

<style>
  .strip {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem 1.25rem;
    padding: 0.5rem 1.25rem; border-bottom: 1px solid var(--t-hairline); font-size: 0.8125rem; color: var(--t-text-muted);
  }
  .facts { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; }
  .facts li { display: inline-flex; align-items: center; gap: 0.25rem; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .facts li.warn { color: var(--t-warn); font-weight: 500; }
  .end { display: flex; align-items: center; gap: 1rem; flex-wrap: wrap; }
  .checks {
    display: inline-flex; align-items: center; gap: 0.25rem; min-height: 1.9rem; padding: 0.125rem 0.5rem; font: inherit; font-weight: 500;
    color: var(--t-warn); background: var(--t-warn-bg); border: 0; border-radius: var(--radius-sm); cursor: pointer; white-space: nowrap;
  }
  .checks.ok { color: var(--t-ok); background: var(--t-ok-bg); }
  .checks:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .state { font-weight: 500; color: var(--t-ok); }
  .state.warn { color: var(--t-danger); }
</style>
