<script lang="ts">
  // The outline of an ad at its own proportions, so a strip, a box and a tall one are told apart at a glance. Decoration only:
  // the size stands in words beside it. An ad with no fixed size is drawn with a dashed edge.
  import type { AnyTag } from '../../lib/ads';

  let { ad, size = 40 }: { ad: AnyTag; size?: number } = $props();

  const box = $derived.by(() => {
    if (!('width' in ad)) return { w: 32, h: 16 };
    // the longer side is 34 at most; a smaller ad is drawn smaller, but never so small that its shape is lost
    const longest = Math.max(ad.width, ad.height);
    const k = (15 + 19 * Math.min(1, longest / 728)) / longest;
    return { w: Math.max(5, ad.width * k), h: Math.max(5, ad.height * k) };
  });
</script>

<svg class="shape" class:loose={!('width' in ad)} width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" focusable="false">
  <rect x={(40 - box.w) / 2} y={(40 - box.h) / 2} width={box.w} height={box.h} rx="2.5" />
</svg>

<style>
  .shape { display: block; flex: none; }
  rect { fill: var(--t-accent-soft); stroke: var(--t-accent); stroke-width: 1.25; }
  .loose rect { stroke-dasharray: 3 2.4; }
</style>
