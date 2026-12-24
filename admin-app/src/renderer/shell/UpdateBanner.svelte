<script lang="ts">
  // A discreet notice in the corner when a new version is available or ready ("Version 0.3.0 is ready. Restart to update.").
  // It never covers the page's work, never takes focus, and closing it hides it for that version (the Account card still has it).
  import { cms } from '../lib/cms';
  import { bannerText, closeBanner, dismissed, runUpdate, updateState } from '../lib/updates';
  import Icon from '../ui/Icon.svelte';

  const b = $derived(bannerText($updateState, $dismissed));
</script>

{#if b}
  <div class="upd-banner" role="status" aria-live="polite" data-testid="update-banner" data-action={b.action}>
    <Icon name={b.action === 'download' ? 'download' : 'circle-check'} size={18} />
    <p class="text">{b.text}</p>
    <button type="button" class="act" data-testid="update-banner-action" onclick={() => void runUpdate(cms, b.action)}>{b.label}</button>
    <button type="button" class="x" aria-label="Close this notice" title="Close" onclick={() => closeBanner(b.version)}><Icon name="x" size={16} /></button>
  </div>
{/if}

<style>
  .upd-banner {
    position: fixed; right: 1rem; bottom: 1rem; z-index: 50; display: flex; align-items: center; gap: 0.5rem; max-width: min(30rem, calc(100vw - 2rem));
    padding: 0.5rem 0.5rem 0.5rem 1rem; border-radius: var(--radius); background: var(--t-surface-strong); color: var(--t-text);
    border: 1px solid var(--t-border); border-left: 4px solid var(--t-accent); box-shadow: var(--t-shadow-lg);
  }
  .upd-banner > :global(.icon) { color: var(--t-accent); }
  .text { flex: 1; min-width: 0; margin: 0; font-weight: 500; overflow-wrap: anywhere; }
  .act {
    min-height: 2.75rem; padding: 0.5rem 1rem; border-radius: var(--radius-sm); border: 1px solid transparent; font: inherit; font-weight: 500; cursor: pointer;
    background: var(--t-accent-fill); color: var(--t-accent-text); white-space: nowrap;
  }
  .act:hover { background: var(--t-accent-hover); }
  .x { display: grid; place-items: center; width: 2.75rem; height: 2.75rem; border: 0; border-radius: var(--radius-sm); background: none; color: var(--t-text); cursor: pointer; }
  .x:hover { background: var(--t-accent-soft); }
  .act:focus-visible, .x:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  @media (prefers-reduced-motion: no-preference) {
    .upd-banner { animation: upd-banner-in 0.35s cubic-bezier(0.2, 0.9, 0.3, 1) backwards; }
  }
  @keyframes upd-banner-in { from { opacity: 0; transform: translateY(14px); } }
</style>
