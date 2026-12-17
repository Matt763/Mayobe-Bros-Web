<script lang="ts">
  import { CAPS } from '../../shared/caps';
  // One password field with a show/hide button and a Caps Lock note (audit L-6). The value is bound by the parent,
  // which clears it once it is sent. The button keeps the focus where it is and says its state with aria-pressed.
  import Icon from '../ui/Icon.svelte';
  import { capsLockOn, MESSAGES } from '../lib/forms';
  import { describedBy } from '../lib/focus';
  import { locked } from '../lib/lockState';

  let {
    id,
    label,
    value = $bindable(''),
    autocomplete,
    error = '',
    hint = '',
    describe = '',
    oninput,
    max = CAPS.password,
    onleave,
    reserve = false,
  }: {
    id: string;
    label: string;
    value?: string;
    autocomplete: 'current-password' | 'new-password' | 'off';
    error?: string;
    hint?: string;
    /** One more id for aria-describedby (a form error, for instance). */
    describe?: string;
    /** A real input event (typing, paste, autofill). */
    oninput?: () => void;
    /** Longest value the field takes in code points (the HTML maxlength is twice that in UTF-16 units; the checklist says when it is
     * over, and main checks it again before any key is derived). */
    max?: number;
    /** The field lost focus. */
    onleave?: () => void;
    /** Keep one line of room for the error under the field, so a message appearing never moves what is below. */
    reserve?: boolean;
  } = $props();

  let shown = $state(false);
  let caps = $state(false);

  // The value never stays behind a lock: when the app locks the text is cleared and the field goes back to hidden. Show also
  // goes back to hidden as soon as the focus leaves the field and its button (and a route change unmounts the field).
  $effect(() => {
    if ($locked) {
      value = '';
      shown = false;
    }
  });
  function leaving(e: FocusEvent) {
    if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) shown = false;
  }

  function keys(e: KeyboardEvent) {
    caps = capsLockOn(e);
  }
</script>

<div class="field">
  <label for={id}>{label}</label>
  <div class="pw" onfocusout={leaving} role="presentation">
    <input {id} type={shown ? 'text' : 'password'} {autocomplete} maxlength={max * 2} spellcheck="false" autocapitalize="off" bind:value
      onkeydown={keys} onkeyup={keys} onblur={() => { caps = false; onleave?.(); }} oninput={() => oninput?.()}
      aria-invalid={error ? 'true' : undefined}
      aria-describedby={describedBy(hint && `${id}-hint`, caps && `${id}-caps`, error && `${id}-error`, describe)} />
    <button type="button" class="eye" aria-label="Show password" aria-pressed={shown} aria-controls={id}
      onmousedown={(e) => e.preventDefault()} onclick={() => (shown = !shown)}>
      <Icon name={shown ? 'eye-off' : 'eye'} />
    </button>
  </div>
  {#if hint}<p class="hint" id="{id}-hint">{hint}</p>{/if}
  {#if caps}<p class="caps" id="{id}-caps">{MESSAGES.capsLock}</p>{/if}
  {#if error}<p class="field-error" id="{id}-error">{error}</p>{:else if reserve}<p class="field-error slot" aria-hidden="true">&nbsp;</p>{/if}
</div>

<style>
  .pw { position: relative; }
  .pw input { padding-right: 2.75rem; }
  .eye {
    position: absolute; top: 50%; right: 0.25rem; transform: translateY(-50%);
    display: grid; place-items: center; width: 2.25rem; height: 2.25rem;
    color: var(--text-2); background: none; border: 0; border-radius: 6px; cursor: pointer;
  }
  .eye:hover { color: var(--text); background: var(--bg-alt); }
  .eye[aria-pressed='true'] { color: var(--link); }
  .slot { visibility: hidden; margin: 0; }
  .caps { margin: 0; font-size: 0.8125rem; font-weight: 500; color: var(--t-warn); }
</style>
