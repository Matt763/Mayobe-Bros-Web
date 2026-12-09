<script lang="ts">
  // A status chip: always a word, an icon and a colour (never colour alone). The colours are the status colours, the
  // same in every role; a draft is neutral.
  import Icon from './Icon.svelte';
  import type { IconName } from './icons';

  type Kind = 'draft' | 'review' | 'scheduled' | 'live' | 'changed' | 'failed' | 'info';
  let { kind, text }: { kind: Kind; text?: string } = $props();

  const LOOK: Record<Kind, { word: string; icon: IconName; tone: 'muted' | 'ok' | 'warn' | 'danger' | 'info' }> = {
    draft: { word: 'Draft', icon: 'file-pen', tone: 'muted' },
    review: { word: 'In review', icon: 'eye', tone: 'warn' },
    scheduled: { word: 'Scheduled', icon: 'clock', tone: 'info' },
    live: { word: 'Live', icon: 'circle-check', tone: 'ok' },
    changed: { word: 'Changed', icon: 'refresh-cw', tone: 'warn' },
    failed: { word: 'Failed', icon: 'circle-x', tone: 'danger' },
    info: { word: 'Note', icon: 'info', tone: 'info' },
  };
  const look = $derived(LOOK[kind]);
</script>

<span class="chip {look.tone}"><Icon name={look.icon} size={13} />{text ?? look.word}</span>

<style>
  .chip {
    display: inline-flex; align-items: center; gap: 0.3rem; max-width: 100%; padding: 0.12rem 0.55rem; border-radius: 999px;
    font-size: 0.8125rem; font-weight: 600; line-height: 1.4; white-space: nowrap; border: 1px solid transparent;
  }
  .muted { color: var(--t-text-muted); background: var(--t-surface-strong); border-color: color-mix(in srgb, var(--t-border) 45%, transparent); }
  .ok { color: var(--t-ok); background: var(--t-ok-bg); }
  .warn { color: var(--t-warn); background: var(--t-warn-bg); }
  .danger { color: var(--t-danger); background: var(--t-danger-bg); }
  .info { color: var(--t-info); background: var(--t-info-bg); }
</style>
