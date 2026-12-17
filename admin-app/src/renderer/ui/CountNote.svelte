<script lang="ts">
  // A polite live note for a counter: silent while typing, it speaks once when the value moves between empty, fewer,
  // within and more (lib/counter.ts). The visible counter itself is tied to its field by aria-describedby.
  import { untrack } from 'svelte';
  import { rangeState, rangeNote, type Range } from '../lib/counter';

  let { label, n, range }: { label: string; n: number; range: Range } = $props();

  let note = $state('');
  let last = untrack(() => rangeState(n, range));
  $effect(() => {
    const st = rangeState(n, range);
    if (st === last) return;
    last = st;
    note = rangeNote(label, n, range);
  });
</script>

<span class="visually-hidden" aria-live="polite">{note}</span>
