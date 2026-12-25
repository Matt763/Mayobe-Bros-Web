<script lang="ts">
  // An on/off switch: a native checkbox with role="switch", so a screen reader says its name and whether it is on, Space turns
  // it, and the focus ring sits on the track. `label` is its name (read out, not drawn: the words beside it are the caller's);
  // the word On or Off is drawn beside the track so the state never rests on colour alone.
  let { checked = $bindable(false), label, disabled = false, describedBy, onchange, 'data-testid': testid }: {
    checked?: boolean;
    label: string;
    disabled?: boolean;
    describedBy?: string;
    onchange?: (on: boolean) => void;
    'data-testid'?: string;
  } = $props();
</script>

<label class="ui-switch" class:off={disabled}>
  <input type="checkbox" role="switch" bind:checked {disabled} aria-label={label} aria-describedby={describedBy} data-testid={testid}
    onchange={(e) => onchange?.(e.currentTarget.checked)} />
  <span class="track" aria-hidden="true"><span class="knob"></span></span>
  <span class="word" aria-hidden="true">{checked ? 'On' : 'Off'}</span>
</label>

<style>
  .ui-switch { display: inline-flex; align-items: center; gap: 0.5rem; position: relative; flex: none; min-height: 2.75rem; cursor: pointer; }
  .ui-switch.off { cursor: not-allowed; }
  /* switched off for now: the track fades, the word stays readable */
  .ui-switch.off .track { opacity: 0.5; }
  .ui-switch.off .word { color: var(--t-text-muted); font-weight: 400; }
  input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: inherit; }
  .track, .word { pointer-events: none; }
  .track { position: relative; width: 3rem; height: 1.75rem; border-radius: 999px; border: 1px solid var(--t-border); background: var(--t-surface-strong); }
  .knob { position: absolute; top: 0.2rem; left: 0.2rem; width: 1.25rem; height: 1.25rem; border-radius: 50%; background: var(--t-text-muted); }
  input:checked + .track { background: var(--t-accent-fill); border-color: var(--t-accent-fill); }
  input:checked + .track .knob { transform: translateX(1.25rem); background: var(--t-accent-text); }
  input:focus-visible + .track { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .word { min-width: 1.75rem; font-weight: 500; font-variant-numeric: tabular-nums; color: var(--t-text); }
  @media (prefers-reduced-motion: no-preference) {
    .track { transition: background-color var(--dur-small) var(--ease-move), border-color var(--dur-small) var(--ease-move); }
    .knob { transition: transform var(--dur-small) var(--spring-soft), background-color var(--dur-small) var(--ease-move); }
  }
</style>
