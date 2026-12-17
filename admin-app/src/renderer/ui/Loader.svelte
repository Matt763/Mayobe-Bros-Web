<script lang="ts">
  // The app's one loader: the circle logo's two halves turning against each other (brand/logo.css, mbl-*), with the
  // waiting text beside or under it. It is the wait's one polite status from the first moment (screen readers hear the
  // label once, as they heard the plain line before), but it is drawn only after SHOW_AFTER_MS and, where the parent
  // keeps it, at least MIN_SHOWN_MS (lib/loading.ts): a fast load shows nothing, and a load that ends just after it
  // appeared does not flicker. Its box is there from the start (only its opacity waits), so nothing moves when it
  // appears. Two ways to use it:
  //   - the parent keeps it its minimum time (a waiting area whose content replaces it):
  //       const wait = waitFlag(); $effect.pre(() => wait.set(loading)); const waitShown = wait.shown;
  //       {#if loading || $waitShown}<Loader label="Loading posts" shown={$waitShown} />{:else}...{/if}
  //   - on its own (a button's words, a line that goes when the work ends): <Loader label="Checking…" inline size="sm" />
  //     It appears after SHOW_AFTER_MS and goes with its block.
  // The swirl runs only while it is shown; under reduced motion the logo stands still and the label stays.
  import { readable } from 'svelte/store';
  import { delayedFlag } from '../lib/loading';

  let {
    label,
    size = 'md',
    inline = false,
    status = true,
    shown = undefined,
    class: cls = '',
    ...rest
  }: {
    /** The waiting words, shown and spoken. Empty only beside words that already say it (with status false). */
    label: string;
    size?: 'sm' | 'md' | 'lg';
    inline?: boolean;
    /** false: no live region (another element already says it, or the words are a button's own name). */
    status?: boolean;
    /** Given by a parent that keeps the loader its minimum time (lib/loading.ts waitFlag); else its own delay. */
    shown?: boolean;
    class?: string;
    [attr: string]: unknown;
  } = $props();

  // its own delay: shown SHOW_AFTER_MS after it was mounted (the block it sits in is the wait)
  const own = delayedFlag(readable(true));
  const visible = $derived(shown ?? $own);
</script>

<svelte:element this={inline ? 'span' : 'div'} {...rest} class="mbl-loader {size} {cls}" class:inline class:is-shown={visible}
  role={status ? 'status' : undefined} aria-live={status ? 'polite' : undefined}>
  <span class="mbl" aria-hidden="true"><i class="mbl-half mbl-blue"></i><i class="mbl-half mbl-green"></i></span>
  {#if label}<span class="mbl-label">{label}</span>{/if}
</svelte:element>
