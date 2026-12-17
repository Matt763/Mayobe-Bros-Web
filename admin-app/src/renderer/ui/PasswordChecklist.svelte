<script lang="ts">
  // The live password checklist: a visible one-line outline, five rule rows and (when the screen has a confirm field) a sixth
  // "Passwords match" row. THREE owner decisions shape it (2026-12-14):
  //  1. RING THEN CHECK. When a rule becomes satisfied its ring is drawn clockwise from 12 o'clock like a loading circle (260 ms), THEN
  //     the check is drawn inside it (140 ms) with a tiny scale settle; un-meeting un-draws the check (90 ms) then the ring (120 ms).
  //  2. ONE BY ONE. The words of the five rules appear in a fixed order (2 uppercase, 2 lowercase, 3 numbers, 1 symbol, 10 characters):
  //     the first after the first keystroke, each next only when the one before is completely drawn; a revealed rule stays for the whole
  //     visit. lib/passwordReveal.ts is the queue (one ring at a time; a paste is drawn rule by rule within about 1.6 s). Reduced motion:
  //     everything at once.
  //  3. SQUEEZE DOWN. No space is reserved for rows that have not appeared: a row grows from 0 to its own height and everything below it
  //     (the rest of the list, the confirm field, the button) is pushed down in one smooth motion. Technique: each row is a one-row grid
  //     whose `grid-template-rows` goes 0fr -> 1fr (the same technique as the Clear button of the papers search). Why not a FLIP with
  //     transforms: a CSS transition is retargeted by the browser from the CURRENT value when a second reveal arrives (no restart from zero,
  //     no snap), it never needs a measurement, it cannot leave the page in a half state if a script step is lost, and the layout stays
  //     the real layout at every frame, so the caret, the focus ring and the scroll position are never touched. This is the one deliberate
  //     exception to "transform and opacity only" on this screen: layout is animated on this small block only (rows are a few lines of
  //     text), the test allow-list names `grid-template-rows`. The easing is a damped spring (linear()) with a cubic-bezier fallback; a
  //     fr value above 1 is the same size as 1fr in an auto-height box, so the spring can never push the button past its place.
  // The LOGIC never waits for any of this: the button's gate and the summary come from the policy at once; the drawing is a layer that
  // catches up, and a blur (or a destroy) jumps it to its final state. Nothing depends on animationend or transitionend: the queue's own
  // timer is the clock, and every class is set explicitly.
  // The ring arc and the check are drawn with stroke-dashoffset on two tiny SVG strokes (paint only, never layout; the other named
  // exception in the test allow-list). Colours change at once. A check is EARNED: at rest every ring is hollow and quiet; only AFTER the
  // field loses focus with rules unmet does the first unmet SHOWN row take a subtle emphasis (cleared by the next keystroke).
  // Rows that have not appeared have no height and are out of the accessibility tree; a screen reader gets the whole requirement from the
  // field's description (the visually-hidden sentence below) and one short polite sentence per change.
  import { onDestroy, untrack } from 'svelte';
  import { checkPassword } from '../lib/passwordPolicy';
  import { checklistRows, summaryText, calmText, createAnnouncer, OUTLINE_TEXT, REQUIREMENT_TEXT } from '../lib/passwordChecklist';
  import { createReveal, RULE_COUNT, ROW_COUNT, SLOT_MS, type Reveal } from '../lib/passwordReveal';
  import { glideBy, scrollerOf } from '../lib/glide';

  let {
    id,
    password,
    confirm = undefined,
    used = false,
    confirmUsed = false,
    blurred = false,
    confirmBlurred = false,
  }: { id: string; password: string; confirm?: string; used?: boolean; confirmUsed?: boolean; blurred?: boolean; confirmBlurred?: boolean } = $props();

  const mets = $derived(checkPassword(password).rules.map((r) => r.met));
  let visual = $state<Reveal>({ revealed: 0, drawn: Array(RULE_COUNT).fill(false), playing: -1, speed: 1 });
  let speeds = $state<number[]>(Array(RULE_COUNT).fill(1));
  let xs = $state<number[]>(Array(ROW_COUNT).fill(250)); // how long each row's collapse takes (ms)
  let host: HTMLDivElement | undefined = $state();
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const queue = createReveal({
    reduced,
    onChange: (s) => {
      if (s.playing >= 0) speeds[s.playing] = s.speed;
      if (s.collapsing >= 0) xs[s.collapsing] = s.collapseMs;
      visual = s;
    },
  });
  // The first state (a screen opened with something typed, or rendered on the server) is drawn at once, never played.
  untrack(() => {
    queue.update(mets, password.length > 0, (confirm ?? '').length > 0);
    queue.settle();
  });
  $effect(() => {
    queue.update(mets, password.length > 0, (confirm ?? '').length > 0);
  });
  // the field was left: show the final state now (a half-drawn ring is never left behind)
  $effect(() => {
    if (blurred) queue.settle();
  });

  const flags = $derived({ used, confirmUsed, blurred, confirmBlurred });
  const rows = $derived(checklistRows(password, confirm, flags, visual));
  const summary = $derived(summaryText(rows, flags));
  const calm = $derived(calmText(password, flags, visual.revealed));
  let live = $state('');
  const announcer = createAnnouncer((t) => (live = t));
  $effect(() => {
    announcer.update(rows.map((r) => ({ id: r.id, label: r.label, met: r.drawn, revealed: r.revealed })));
  });

  // The list grew: once the squeeze has settled, keep the focused field and the button reachable with the app's own glide (never the
  // browser's smooth scrolling), but only when the button would otherwise leave the visible area.
  let seen = 0;
  let keep: ReturnType<typeof setTimeout> | null = null;
  $effect(() => {
    const n = rows.filter((r) => r.revealed).length;
    if (n > seen && host) {
      const h = host;
      if (keep) clearTimeout(keep);
      keep = setTimeout(() => {
        const btn = h.closest('main, [role="dialog"], section, form')?.querySelector<HTMLElement>('[data-gated]') ?? document.querySelector<HTMLElement>('[data-gated]');
        if (!btn) return;
        const box = scrollerOf(h);
        const view = box ? box.getBoundingClientRect() : { top: 0, bottom: innerHeight };
        const over = btn.getBoundingClientRect().bottom - (view.bottom - 12);
        if (over <= 1) return;
        const field = document.activeElement instanceof HTMLElement ? document.activeElement.getBoundingClientRect().top - (view.top + 8) : over;
        glideBy(box, Math.min(over, Math.max(0, field)), reduced());
      }, reduced() ? 0 : 460);
    }
    seen = n;
  });
  onDestroy(() => {
    announcer.stop();
    queue.stop();
    if (keep) clearTimeout(keep);
  });
  const speedOf = (i: number) => (i < RULE_COUNT ? speeds[i] : 1);
  /** How long this row takes to grow: the first one 420 ms; a row revealed by a queued slot never longer than that slot. */
  const growMs = (i: number) => (i === 0 || i >= RULE_COUNT ? 420 : Math.min(420, Math.round(speeds[i - 1] * SLOT_MS)));
</script>

<div class="pwc" {id} data-testid="pw-checklist" bind:this={host}>
  <p class="outline" data-testid="pw-outline">{OUTLINE_TEXT}</p>
  <p class="visually-hidden" id="{id}-requirement" data-testid="pw-requirement">{REQUIREMENT_TEXT}</p>
  <ul class="rows" aria-label="Password rules" aria-hidden={rows.some((r) => r.revealed) ? undefined : 'true'}>
    {#each rows as r, i (r.id)}
      <li
        class="row"
        class:revealed={r.revealed}
        class:go={r.drawn || (visual.playing === i && i < RULE_COUNT)}
        class:met={r.drawn}
        class:emph={r.emph}
        data-rule={r.id}
        data-met={r.shown ? 'true' : 'false'}
        data-drawn={r.drawn ? 'true' : 'false'}
        data-revealed={r.revealed ? 'true' : 'false'}
        data-emph={r.emph ? 'true' : 'false'}
        aria-hidden={r.revealed ? undefined : 'true'}
        style:--sp={speedOf(i)}
        style:--gd="{growMs(i)}ms"
        style:--xd="{xs[i]}ms"
      >
        <div class="clip">
          <div class="line">
            <span class="ring" aria-hidden="true">
              <!-- circle.arc and path.tick are drawn with stroke-dashoffset (pathLength 1): paint only, no layout -->
              <svg viewBox="0 0 20 20" focusable="false">
                <circle class="bg" cx="10" cy="10" r="9" />
                <circle class="base" cx="10" cy="10" r="9" />
                <circle class="arc" cx="10" cy="10" r="9" pathLength="1" transform="rotate(-90 10 10)" />
                <path class="tick" pathLength="1" d="M5.8 10.4l2.9 2.9 5.5-5.8" />
              </svg>
            </span>
            <span class="rl">{r.label}</span>
            {#if r.revealed && used && !r.shown && r.need > 1 && r.id !== 'match'}<span class="count" aria-hidden="true">{r.have}/{r.need}</span>{/if}
            {#if r.revealed}<span class="visually-hidden">{r.shown ? 'done' : 'not done'}</span>{/if}
          </div>
        </div>
      </li>
    {/each}
  </ul>
  <p class="calm" data-testid="pw-calm" aria-hidden="true">{calm}</p>
  <p class="visually-hidden" id="{id}-summary">{summary}</p>
  <p class="visually-hidden" role="status" aria-live="polite" aria-atomic="true" data-testid="pw-live">{live}</p>
</div>

<style>
  .pwc { --spring: cubic-bezier(0.2, 1, 0.3, 1); display: grid; gap: 0.25rem; margin: -0.25rem 0 0.5rem; container-type: inline-size; }
  @supports (transition-timing-function: linear(0, 1)) {
    /* a damped spring; the last overshoot is absorbed because 1.01fr is the same height as 1fr in an auto-height box */
    .pwc { --spring: linear(0, 0.14, 0.38, 0.62, 0.8, 0.92, 0.99, 1.02, 1.01, 1); }
  }
  .outline { margin: 0; font-size: 0.8125rem; line-height: 1.25rem; color: var(--text-2); }
  .rows { display: grid; margin: 0; padding: 0; list-style: none; }
  /* the squeeze: a row has no height until it is revealed, then grows to its own, pushing everything below it down */
  .row { display: grid; grid-template-rows: 0fr; color: var(--text-3); transition: grid-template-rows var(--xd, 0.25s) cubic-bezier(0.2, 1, 0.3, 1) 0.08s; }
  .row.revealed { grid-template-rows: 1fr; transition: grid-template-rows var(--gd, 0.42s) var(--spring); }
  .clip { min-height: 0; overflow: hidden; visibility: hidden; transition: visibility 0s linear 0.33s; }
  .row.revealed .clip { visibility: visible; transition: visibility 0s; }
  /* the words come in a moment after the gap has opened, so they never overlap what is below */
  .line { display: flex; align-items: center; gap: 0.5rem; min-height: 1.625rem; padding-bottom: 0.125rem; font-size: 0.875rem; line-height: 1.3; opacity: 0; transform: translateY(6px); transition: opacity 0.08s ease-in, transform 0.08s ease-in; }
  .row.revealed .line { opacity: 1; transform: none; transition: opacity 0.18s ease-out 0.06s, transform 0.18s cubic-bezier(0.05, 0.7, 0.1, 1) 0.06s; }
  .row.met { color: var(--text); }
  /* after the field was left with this (shown) rule unmet: a quiet emphasis on the words only (never an icon) */
  .row.emph { color: color-mix(in srgb, var(--err) 60%, var(--text-2)); }
  .calm { margin: 0; min-height: 1.25rem; font-size: 0.8125rem; line-height: 1.25rem; color: var(--text-2); }
  .rl { min-width: 0; font-weight: 400; color: inherit; }
  .count { margin-left: auto; font-variant-numeric: tabular-nums; font-size: 0.8125rem; color: var(--text-3); }
  /* the ring: hollow and calm until the rule is met; then its arc sweeps round, then its check is drawn (.go) */
  .ring { flex: none; display: block; width: 1.25rem; height: 1.25rem; }
  .ring svg { display: block; width: 100%; height: 100%; fill: none; stroke-width: 1.5; }
  .base { stroke: color-mix(in srgb, var(--text-3) 70%, transparent); }
  .bg { stroke: none; fill: color-mix(in srgb, var(--ok) 16%, transparent); opacity: 0; transition: opacity 0.09s ease-in; }
  .arc { stroke: var(--ok); stroke-dasharray: 1 2; stroke-dashoffset: 1; transition: stroke-dashoffset 0.12s ease-in 0.09s; }
  .tick { stroke: var(--ok); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 1; stroke-dashoffset: 1; transition: stroke-dashoffset 0.09s ease-in; }
  .go .bg { opacity: 1; transition: opacity 0.14s ease-out calc(0.26s * var(--sp, 1)); }
  .go .arc { stroke-dashoffset: 0; transition: stroke-dashoffset calc(0.26s * var(--sp, 1)) cubic-bezier(0.05, 0.7, 0.1, 1); }
  .go .tick { stroke-dashoffset: 0; transition: stroke-dashoffset calc(0.14s * var(--sp, 1)) ease-out calc(0.26s * var(--sp, 1)); }
  @media (prefers-reduced-motion: no-preference) {
    .go .ring { animation: pw-ring-settle calc(0.16s * var(--sp, 1)) ease-out calc(0.26s * var(--sp, 1)) 1; }
  }
  @keyframes pw-ring-settle { 50% { transform: scale(1.08); } }
  @media (prefers-reduced-motion: reduce) {
    .row, .row.revealed, .clip, .row.revealed .clip, .line, .row.revealed .line, .bg, .arc, .tick { transition: none !important; animation: none !important; }
  }
</style>
