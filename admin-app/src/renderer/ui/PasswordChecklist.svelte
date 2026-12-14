<script lang="ts">
  // The live password checklist: five rule rows (and a sixth "Passwords match" row when the screen has a confirm field) and a
  // slim five-segment track. A check is EARNED, never a default: at rest (nothing typed in this visit) every row is a calm hollow
  // ring with no tick, no cross and no colour, the track is empty and nothing is said. As the person types, a row's ring fills and
  // its check is drawn the moment the value satisfies that rule (stroke 220 ms ease-out, ring fill fading in; several rows at once
  // cascade 30 ms apart) and is undrawn (140 ms) when it stops being met. A row that is not met stays neutral while typing (no red,
  // no cross); only AFTER the field loses focus with rules still unmet does that row's text take a subtle emphasis, cleared by the
  // next keystroke; only the FIRST unmet row is tinted, and a calm sentence under the list says what to add. Motion is transform and
  // opacity, plus ONE stroke-dashoffset (the check being drawn: paint only, never layout; that is the single allowed exception, the
  // test allow-list names it). Colours and borders change at once (no colour transitions). Instant under reduced motion.
  // Each row also carries "done" or "not done" for a screen reader. One polite live region says ONE short sentence per change,
  // 400 ms after typing pauses, never on mount (lib/passwordChecklist.ts). The summary (hidden) is what the gated button points to.
  import { onDestroy } from 'svelte';
  import { checklistRows, trackSegments, summaryText, calmText, createAnnouncer, cascadeSteps, CASCADE_MS } from '../lib/passwordChecklist';

  let {
    id,
    password,
    confirm = undefined,
    used = false,
    confirmUsed = false,
    blurred = false,
    confirmBlurred = false,
  }: { id: string; password: string; confirm?: string; used?: boolean; confirmUsed?: boolean; blurred?: boolean; confirmBlurred?: boolean } = $props();

  const flags = $derived({ used, confirmUsed, blurred, confirmBlurred });
  const rows = $derived(checklistRows(password, confirm, flags));
  const track = $derived(trackSegments(password, used));
  const summary = $derived(summaryText(rows, flags));
  const calm = $derived(calmText(password, flags));
  let live = $state('');
  let steps = $state<Record<string, number>>({});
  let before: Record<string, boolean> = {};
  let first = $state(false); // the first time ANY row turns on in this visit: the track settles once
  const announcer = createAnnouncer((t) => (live = t));
  $effect(() => {
    steps = cascadeSteps(before, rows);
    before = Object.fromEntries(rows.map((r) => [r.id, r.shown]));
    if (rows.some((r) => r.shown)) first = true;
    announcer.update(rows.map((r) => ({ id: r.id, label: r.label, met: r.shown })));
  });
  onDestroy(() => announcer.stop());
</script>

<div class="pwc" {id} data-testid="pw-checklist" style:--cascade="{CASCADE_MS}ms">
  <ul class="rows" aria-label="Password rules">
    {#each rows as r (r.id)}
      <li class="row" class:met={r.shown} class:emph={r.emph} data-rule={r.id} data-met={r.shown ? 'true' : 'false'} data-emph={r.emph ? 'true' : 'false'} style:--k={steps[r.id] ?? 0}>
        <span class="ring" aria-hidden="true">
          <svg viewBox="0 0 20 20" focusable="false"><path class="tick" pathLength="1" d="M5.8 10.4l2.9 2.9 5.5-5.8" /></svg>
        </span>
        <span class="rl">{r.label}</span>
        {#if used && !r.shown && r.need > 1 && r.id !== 'match'}<span class="count" aria-hidden="true">{r.have}/{r.need}</span>{/if}
        <span class="visually-hidden">{r.shown ? 'done' : 'not done'}</span>
      </li>
    {/each}
  </ul>
  <div class="track" class:settle={first} aria-hidden="true" data-testid="pw-track" data-on={track.filter(Boolean).length}>
    {#each track as on, i (i)}<span class="seg" class:on></span>{/each}
  </div>
  <p class="calm" data-testid="pw-calm" aria-hidden="true">{calm}</p>
  <p class="visually-hidden" id="{id}-summary">{summary}</p>
  <p class="visually-hidden" role="status" aria-live="polite" aria-atomic="true" data-testid="pw-live">{live}</p>
</div>

<style>
  .pwc { display: grid; gap: 0.5rem; margin: -0.25rem 0 0.75rem; container-type: inline-size; }
  .rows { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.4rem 1rem; margin: 0; padding: 0; list-style: none; }
  @container (max-width: 17rem) { .rows { grid-template-columns: 1fr; } }
  .row { display: flex; align-items: center; gap: 0.5rem; min-height: 1.5rem; font-size: 0.875rem; line-height: 1.3; color: var(--text-3); }
  .row.met { color: var(--text); }
  /* after the field was left with this rule unmet: a quiet emphasis on the words only (never an icon) */
  .row.emph { color: color-mix(in srgb, var(--err) 60%, var(--text-2)); }
  .calm { margin: 0; min-height: 1.25rem; font-size: 0.8125rem; line-height: 1.25rem; color: var(--text-2); }
  .rl { min-width: 0; font-weight: 400; color: inherit; }
  .count { margin-left: auto; font-variant-numeric: tabular-nums; font-size: 0.8125rem; color: var(--text-3); }
  /* the ring: hollow and calm until the rule is met; then it fills and its check is drawn */
  .ring { position: relative; flex: none; display: grid; place-items: center; width: 1.125rem; height: 1.125rem; border-radius: 50%; border: 1.5px solid color-mix(in srgb, var(--text-3) 70%, transparent); }
  .ring::before { content: ''; position: absolute; inset: -1.5px; border-radius: 50%; background: color-mix(in srgb, var(--ok) 16%, transparent); border: 1.5px solid var(--ok); opacity: 0; transform: scale(0.6); transition: transform 0.14s ease-in, opacity 0.14s; }
  .row.met .ring { border-color: transparent; }
  .row.met .ring::before { opacity: 1; transform: scale(1); transition: transform 0.24s cubic-bezier(0.2, 0.9, 0.3, 1.25) calc(var(--k, 0) * var(--cascade)), opacity 0.16s calc(var(--k, 0) * var(--cascade)); }
  .ring svg { position: relative; width: 100%; height: 100%; fill: none; stroke: var(--ok); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .tick { stroke-dasharray: 1; stroke-dashoffset: 1; transition: stroke-dashoffset 0.14s ease-in; }
  .row.met .tick { stroke-dashoffset: 0; transition: stroke-dashoffset 0.22s ease-out calc(0.06s + var(--k, 0) * var(--cascade)); }
  .track { display: grid; grid-template-columns: repeat(5, 1fr); gap: 0.25rem; }
  .seg { position: relative; height: 0.25rem; overflow: hidden; border-radius: 99px; background: color-mix(in srgb, var(--text-3) 22%, transparent); }
  .seg::after { content: ''; position: absolute; inset: 0; border-radius: inherit; background: var(--ok); transform: scaleX(0); transform-origin: left; transition: transform 0.22s ease-out; }
  .seg.on::after { transform: scaleX(1); }
  @media (prefers-reduced-motion: no-preference) {
    .track.settle { animation: pw-track-settle 0.32s ease-out 1; }
  }
  @keyframes pw-track-settle { 40% { transform: scaleY(1.7); } }
  @media (prefers-reduced-motion: reduce) {
    .ring::before, .tick, .seg::after { transition: none !important; animation: none !important; }
    .track { animation: none; }
  }
</style>
