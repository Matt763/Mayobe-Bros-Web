<script lang="ts" generics="Id extends string">
  // One choice out of a few short ones, drawn as a row of pills: native radio buttons, so the arrow keys, the name of the group
  // and the chosen one are the browser's own. Used for the platform, the size and the page that is drawn.
  let { name, label, options, value, onchange, hideLabel = false, invalid = '', 'data-testid': testid }: {
    /** the group's name on the page (one of its kind) */
    name: string;
    label: string;
    options: readonly { id: Id; label: string; note?: string }[];
    value: Id | '';
    onchange: (id: Id) => void;
    hideLabel?: boolean;
    /** the id of the message that says what is wrong with the choice */
    invalid?: string;
    'data-testid'?: string;
  } = $props();
</script>

<fieldset class="choices" data-testid={testid} aria-describedby={invalid || undefined}>
  <legend class:visually-hidden={hideLabel}>{label}</legend>
  <div class="row">
    {#each options as o (o.id)}
      <label class="pill" class:on={value === o.id}>
        <input type="radio" {name} value={o.id} checked={value === o.id} onchange={() => onchange(o.id)} />
        <span>{o.label}</span>{#if o.note}<span class="note">{o.note}</span>{/if}
      </label>
    {/each}
  </div>
</fieldset>

<style>
  .choices { margin: 0; padding: 0; border: 0; min-width: 0; }
  legend { padding: 0; margin-bottom: 0.5rem; font-size: 0.875rem; font-weight: 500; }
  .row { display: flex; flex-wrap: wrap; gap: 0.375rem; }
  .pill {
    position: relative; display: inline-flex; align-items: center; gap: 0.375rem; min-height: 2.25rem; padding: 0.25rem 0.875rem; border: 1px solid var(--t-border); border-radius: 999px;
    background: var(--t-surface-strong); color: var(--t-text); font-size: 0.875rem; font-weight: 500; font-variant-numeric: tabular-nums; cursor: pointer;
  }
  .pill:hover { background: var(--t-hover); }
  .pill.on { background: var(--t-accent-fill); border-color: var(--t-accent-fill); color: var(--t-accent-text); }
  .note { font-size: var(--fs-caption); font-weight: 400; }
  input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: inherit; }
  .pill:has(input:focus-visible) { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  @media (prefers-reduced-motion: no-preference) {
    .pill { transition: background-color var(--dur-fast) var(--ease-move), color var(--dur-fast) var(--ease-move), border-color var(--dur-fast) var(--ease-move), transform var(--dur-press) var(--ease-move); }
    .pill:active { transform: scale(0.97); }
  }
</style>
