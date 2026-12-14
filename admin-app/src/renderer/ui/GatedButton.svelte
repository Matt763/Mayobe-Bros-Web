<script lang="ts">
  // The primary button of a form that is allowed only when its rules are met. Until then it is clearly "under-highlighted":
  // dimmed, desaturated, no hover lift, not-allowed cursor, `disabled` AND aria-disabled, and aria-describedby points at the
  // checklist summary that says what is missing. When `enabled` turns true it lifts into the full style with one short spring
  // (transform scale) and one sheen sweep (a transform on its pseudo element), 450 ms in all; the class is removed when the
  // animation ends, so nothing keeps running. Reduced motion: the end state at once. The box never changes size.
  import type { Snippet } from 'svelte';

  let {
    enabled,
    busy = false,
    describedBy = '',
    type = 'submit',
    block = true,
    class: cls = '',
    onclick,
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
    children: Snippet;
  } = $props();

  let lifting = $state(false);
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
    was = now;
  });
  $effect(() => () => {
    if (timer) clearTimeout(timer);
  });
</script>

<button
  {type}
  class="btn btn-primary gated {cls}"
  class:btn-block={block}
  class:is-off={!enabled}
  class:is-lift={lifting}
  disabled={!enabled || busy}
  aria-disabled={!enabled ? 'true' : undefined}
  aria-describedby={describedBy || undefined}
  data-gated={enabled ? 'on' : 'off'}
  onanimationend={(e) => {
    if (e.target === e.currentTarget) lifting = false;
  }}
  {onclick}
>
  {@render children()}
</button>

<style>
  .gated { position: relative; overflow: hidden; }
  .gated.is-off { opacity: 0.45; filter: saturate(0.35); cursor: not-allowed; box-shadow: none; }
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
