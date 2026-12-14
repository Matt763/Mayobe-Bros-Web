<script lang="ts">
  // The primary button of a form that is allowed only when its rules are met. ONE approach, decided in review round 1:
  // while the rules are unmet the button is `aria-disabled="true"` and stays FOCUSABLE (a real `disabled` button leaves the
  // tab order, and a keyboard or screen reader user would never find out why nothing happens). It is NOT `disabled` except
  // while a request is running (`busy`). Every way to activate it is refused in script: a click, Space and Enter on the
  // button, and Enter in a field (the browser's implicit submission clicks the default button, so the click handler below
  // is what stops it; the forms also re-check their own rules). A refused activation says what is missing in one sentence
  // (the text of the element `describedBy` points to) in a polite live region and calls `onblocked`, which the form uses to move
  // focus to the first field that needs attention. Look: clearly "under-highlighted": a washed, flat fill and the secondary
  // text colour (readable, >= 3:1), no hover change, not-allowed cursor. When `enabled` turns true it lifts into the full
  // style with one short spring (transform scale) and one sheen sweep (a transform on its pseudo element), 450 ms in all; the
  // class is removed when the animation ends. Reduced motion: the end state at once. The box never changes size.
  import type { Snippet } from 'svelte';

  let {
    enabled,
    busy = false,
    describedBy = '',
    type = 'submit',
    block = true,
    class: cls = '',
    onclick,
    onblocked,
    children,
  }: {
    enabled: boolean;
    busy?: boolean;
    describedBy?: string;
    type?: 'submit' | 'button';
    /** Full width (the auth cards); false in a card that holds its button beside text. */
    block?: boolean;
    class?: string;
    onclick?: (e: MouseEvent) => void;
    /** Called when the button is activated while the rules are unmet (the form moves focus to the field that needs attention). */
    onblocked?: () => boolean | void;
    children: Snippet;
  } = $props();

  let lifting = $state(false);
  let say = $state('');
  let was = enabled; // not reactive: only the change from false to true matters
  let timer: ReturnType<typeof setTimeout> | null = null;
  $effect(() => {
    const now = enabled;
    if (now && !was) {
      lifting = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => (lifting = false), 700); // backstop: an animation that never ran (reduced motion) never ends
    }
    if (!now) lifting = false;
    else say = ''; // a sentence about what was missing is stale once the button is on
    was = now;
  });
  $effect(() => () => {
    if (timer) clearTimeout(timer);
    if (sayTimer) clearTimeout(sayTimer);
  });

  let sayTimer: ReturnType<typeof setTimeout> | undefined;
  function activate(e: MouseEvent) {
    if (!enabled) {
      if (sayTimer) clearTimeout(sayTimer); // an earlier press's sentence must not arrive after this one
      e.preventDefault();
      e.stopPropagation();
      const moved = onblocked?.(); // false: the field focused now says it itself
      if (moved === false) say = '';
      else {
        const words = (describedBy && document.getElementById(describedBy)?.textContent?.trim()) || 'Fill in every field first.';
        say = '';
        sayTimer = setTimeout(() => (say = words), 30); // clear first so the same sentence is read again
      }
      return;
    }
    onclick?.(e);
  }
</script>

<button
  {type}
  class="btn btn-primary gated {cls}"
  class:btn-block={block}
  class:is-off={!enabled}
  class:is-lift={lifting}
  disabled={busy}
  aria-disabled={!enabled ? 'true' : undefined}
  aria-describedby={describedBy || undefined}
  data-gated={enabled ? 'on' : 'off'}
  onanimationend={(e) => {
    if (e.target === e.currentTarget) lifting = false;
  }}
  onclick={activate}
>
  {@render children()}
</button>
<span class="visually-hidden" role="status" aria-live="polite" data-testid="gated-say">{say}</span>

<style>
  .gated { position: relative; overflow: hidden; }
  .gated.is-off,
  .gated.is-off:hover {
    background: color-mix(in srgb, var(--t-accent-fill) 22%, var(--surface));
    color: var(--text-2);
    cursor: not-allowed;
    box-shadow: none;
    transform: none;
  }
  .gated::after {
    content: ''; position: absolute; inset: 0; pointer-events: none; opacity: 0;
    background: linear-gradient(105deg, transparent 30%, rgba(255, 255, 255, 0.4) 50%, transparent 70%);
    transform: translateX(-120%);
  }
  @media (prefers-reduced-motion: no-preference) {
    .gated.is-lift { animation: pw-lift 0.45s cubic-bezier(0.25, 0.9, 0.3, 1) both; }
    .gated.is-lift::after { animation: pw-sheen 0.45s ease-out both; }
  }
  @keyframes pw-lift {
    0% { transform: scale(0.97); }
    45% { transform: scale(1.035); }
    75% { transform: scale(0.995); }
    100% { transform: scale(1); }
  }
  @keyframes pw-sheen {
    0% { transform: translateX(-120%); opacity: 1; }
    100% { transform: translateX(120%); opacity: 1; }
  }
</style>
