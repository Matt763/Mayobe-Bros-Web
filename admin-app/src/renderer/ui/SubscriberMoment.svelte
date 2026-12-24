<script lang="ts">
  // The moment a new subscriber arrives: a card rises at the top of the window, the total counts up to its new value, and
  // soft rings open behind the mark. It never takes the focus and never blocks the page: it is read out politely, goes
  // away by itself, and pressing it opens the Subscribers screen. Numbers and the website's name only: never an address.
  // With reduced motion it only fades and the number is already the new one.
  import { onDestroy } from 'svelte';
  import Icon from './Icon.svelte';
  import { momentWords, milestoneOf } from '../lib/subscribers';

  let { arrived, total, site = '', onOpen, onDone }: {
    arrived: number;
    total: number;
    site?: string;
    onOpen: () => void;
    onDone: () => void;
  } = $props();

  const STAY_MS = 7000;
  const COUNT_MS = 900;
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  // svelte-ignore state_referenced_locally
  const before = Math.max(0, total - arrived);
  // svelte-ignore state_referenced_locally
  const words = momentWords(arrived, total, before);
  // svelte-ignore state_referenced_locally
  const big = milestoneOf(before, total) !== null || total === 1;
  // svelte-ignore state_referenced_locally
  let shown = $state(reduced ? total : before);
  let leaving = $state(false);
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hover = false;

  if (!reduced && typeof requestAnimationFrame === 'function') {
    const t0 = performance.now() + 260; // the card has landed before the number moves
    const step = (now: number) => {
      const p = Math.min(1, Math.max(0, (now - t0) / COUNT_MS));
      // svelte-ignore state_referenced_locally
      shown = Math.round(before + (total - before) * (1 - Math.pow(1 - p, 3)));
      if (p < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }

  function leave() {
    if (leaving) return;
    leaving = true;
    setTimeout(onDone, reduced ? 0 : 200);
  }
  function arm() {
    clearTimeout(timer);
    timer = setTimeout(() => (hover ? arm() : leave()), STAY_MS);
  }
  arm();

  onDestroy(() => {
    clearTimeout(timer);
    if (frame) cancelAnimationFrame(frame);
  });
</script>

<div class="sm" class:leaving class:big role="status" aria-live="polite" data-testid="subscriber-moment"
  onpointerenter={() => (hover = true)} onpointerleave={() => (hover = false)}>
  <span class="mark" aria-hidden="true">
    <span class="ring r1"></span><span class="ring r2"></span>{#if big}<span class="ring r3"></span>{/if}
    <span class="dot"><Icon name="mail" size={20} /></span>
  </span>
  <span class="words">
    <span class="title">{words.title}{#if site}<span class="site">{' · '}{site}</span>{/if}</span>
    <span class="line">{words.line}</span>
  </span>
  <span class="figure" aria-hidden="true" data-testid="subscriber-moment-total">{shown.toLocaleString('en-US')}</span>
  <span class="visually-hidden">{total.toLocaleString('en-US')} in total.</span>
  <button type="button" class="open" onclick={() => { onOpen(); leave(); }}>See subscribers</button>
  <button type="button" class="x" aria-label="Close" onclick={leave}><Icon name="x" size={16} /></button>
</div>

<style>
  .sm {
    position: fixed; z-index: 60; top: 4.5rem; left: 50%; translate: -50% 0;
    display: grid; grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: 'mark words figure' 'mark open figure'; align-items: center; column-gap: 1rem; row-gap: 0.25rem;
    width: min(30rem, calc(100vw - 2rem)); padding: 1rem 2.75rem 1rem 1.25rem;
    color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-hairline); border-radius: var(--radius-lg); box-shadow: var(--shadow-float);
  }
  .mark { grid-area: mark; position: relative; display: grid; place-items: center; width: 3rem; height: 3rem; }
  .dot { position: relative; display: grid; place-items: center; width: 3rem; height: 3rem; border-radius: 999px; color: var(--t-accent-text); background: var(--t-accent-fill); }
  .ring { position: absolute; inset: 0; border-radius: 999px; border: 2px solid var(--t-accent); opacity: 0; }
  .words { grid-area: words; display: grid; min-width: 0; }
  .title { font-weight: 600; }
  .site { font-weight: 400; color: var(--t-text-muted); }
  .line { color: var(--t-text-muted); font-size: 0.875rem; }
  .figure { grid-area: figure; font-family: var(--font-display); font-size: 2.25rem; line-height: 1; font-weight: 500; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
  .open {
    grid-area: open; justify-self: start; min-height: 2rem; padding: 0; border: 0; background: none; font: inherit; font-size: 0.875rem; font-weight: 500;
    color: var(--t-text); text-decoration: underline; text-underline-offset: 3px; cursor: pointer;
  }
  .x { position: absolute; top: 0.5rem; right: 0.5rem; display: grid; place-items: center; width: 2rem; height: 2rem; padding: 0; border: 0; border-radius: var(--radius-sm); color: var(--t-text-muted); background: none; cursor: pointer; }
  .x:hover { color: var(--t-text); background: var(--t-hover); }
  .open:focus-visible, .x:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .sm.leaving { opacity: 0; }

  @media (prefers-reduced-motion: no-preference) {
    .sm { animation: sm-in 520ms var(--spring) backwards; transition: opacity var(--dur-exit) var(--ease-exit), transform var(--dur-exit) var(--ease-exit); }
    .sm.leaving { transform: translateY(-10px) scale(0.98); }
    .dot { animation: sm-dot 620ms var(--spring) 120ms backwards; }
    .ring { animation: sm-ring 1400ms var(--ease) 240ms 1 both; }
    .ring.r2 { animation-delay: 480ms; }
    .ring.r3 { animation-delay: 720ms; }
    .big .ring { animation-iteration-count: 2; }
    .words, .open { animation: sm-rise 360ms var(--ease) 200ms backwards; }
    .figure { animation: sm-rise 420ms var(--ease) 260ms backwards; }
  }
  @media (prefers-reduced-motion: reduce) {
    .sm { transition: opacity 120ms linear; }
  }
  @keyframes sm-in { from { opacity: 0; transform: translateY(-28px) scale(0.92); } }
  @keyframes sm-dot { from { transform: scale(0.4); opacity: 0; } }
  @keyframes sm-ring { 0% { transform: scale(1); opacity: 0.55; } 100% { transform: scale(2.1); opacity: 0; } }
  @keyframes sm-rise { from { opacity: 0; transform: translateY(6px); } }
</style>
