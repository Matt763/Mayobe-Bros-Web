<script lang="ts">
  // A glass card over the mesh (opaque when transparency is reduced: theme.css .glass).
  import type { Snippet } from 'svelte';
  import type { HTMLAttributes } from 'svelte/elements';

  let { children, class: cls = '', ...rest }: HTMLAttributes<HTMLElement> & { children?: Snippet } = $props();
</script>

<section class="ui-card glass {cls}" {...rest}>
  {@render children?.()}
</section>

<style>
  .ui-card { padding: 1.5rem; border-radius: var(--radius); min-width: 0; }
</style>
