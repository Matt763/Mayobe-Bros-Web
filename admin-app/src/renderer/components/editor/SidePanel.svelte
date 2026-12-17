<script lang="ts">
  // The editor's right panel (old panel, spec 5.9): 320 px of cards beside the text, folded away with Hide panel or
  // Ctrl+\. Hidden, never removed: every field, a picture being made and its words stay as they were.
  import type { Snippet } from 'svelte';

  let { open, children }: { open: boolean; children: Snippet } = $props();
</script>

<aside id="side-panel" class="side-panel" aria-label="Post settings" hidden={!open}>
  {@render children()}
</aside>

<style>
  .side-panel { display: grid; gap: 1rem; align-content: start; min-width: 0; }
  .side-panel[hidden] { display: none; }
  @media (prefers-reduced-motion: no-preference) {
    .side-panel:not([hidden]) { animation: side-in 0.3s ease-out; }
  }
  @keyframes side-in {
    from { opacity: 0; transform: translateX(14px); }
    to { opacity: 1; transform: none; }
  }
</style>
