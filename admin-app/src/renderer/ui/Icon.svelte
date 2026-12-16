<script lang="ts">
  // One Lucide icon, inline, in the text colour around it. Decorative unless `label` is given (then role="img").
  import { ICONS, type IconName } from './icons';

  let { name, size = 18, label, class: cls = '' }: { name: IconName; size?: number; label?: string; class?: string } = $props();
</script>

<svg class="icon {cls}" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"
  stroke-linecap="round" stroke-linejoin="round" aria-hidden={label ? undefined : 'true'} role={label ? 'img' : undefined}
  aria-label={label} focusable="false">
  <!-- static markup from icons.ts (never data) -->
  {@html ICONS[name]}
</svg>

<style>
  .icon { flex: none; display: block; }
</style>
