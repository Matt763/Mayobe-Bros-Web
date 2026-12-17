<script lang="ts">
  // A flat card: the card colour and a hairline (theme.css .flat).
  import type { Snippet } from 'svelte';
  import type { HTMLAttributes } from 'svelte/elements';

  let { children, class: cls = '', ...rest }: HTMLAttributes<HTMLElement> & { children?: Snippet } = $props();
</script>

<section class="ui-card flat {cls}" {...rest}>
  {@render children?.()}
</section>

<style>
  .ui-card { padding: 1.5rem; border-radius: var(--radius); min-width: 0; }
</style>
