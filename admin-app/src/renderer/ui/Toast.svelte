<script lang="ts">
  // Where toast() notices show: top right, a status icon, the text and a close button. The live region repeats the
  // newest text for screen readers (politely: it never interrupts).
  import { fly } from 'svelte/transition';
  import { toasts, dismiss, type ToastKind } from './toast';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons';

  const ICON: Record<ToastKind, IconName> = { ok: 'circle-check', err: 'circle-alert', info: 'info' };
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const said = $derived($toasts.at(-1)?.text ?? '');
</script>

<div class="toasts" aria-hidden="true">
  {#each $toasts as t (t.id)}
    <div class="toast {t.kind}" transition:fly={{ x: reduce ? 0 : 24, duration: reduce ? 0 : 250 }}>
      <Icon name={ICON[t.kind]} size={18} />
      <span class="text">{t.text}</span>
      <button type="button" class="x" tabindex="-1" onclick={() => dismiss(t.id)}><Icon name="x" size={16} /></button>
    </div>
  {/each}
</div>
<p class="visually-hidden" role="status" aria-live="polite">{said}</p>

<style>
  .toasts { position: fixed; top: 4.25rem; right: 1rem; z-index: 80; display: grid; gap: 0.5rem; width: min(22rem, calc(100vw - 2rem)); }
  .toast {
    display: flex; align-items: flex-start; gap: 0.5rem; padding: 0.75rem 0.75rem 0.75rem 1rem; border-radius: var(--radius-sm);
    background: var(--t-surface-strong); color: var(--t-text); border: 1px solid var(--t-border); box-shadow: var(--t-shadow-lg);
  }
  .text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .ok { border-left: 4px solid var(--t-ok); }
  .ok > :global(.icon) { color: var(--t-ok); }
  .err { border-left: 4px solid var(--t-danger); }
  .err > :global(.icon) { color: var(--t-danger); }
  .info { border-left: 4px solid var(--t-info); }
  .info > :global(.icon) { color: var(--t-info); }
  .x { display: grid; place-items: center; padding: 0.125rem; border: 0; background: none; color: var(--t-text-muted); cursor: pointer; border-radius: 6px; }
</style>
