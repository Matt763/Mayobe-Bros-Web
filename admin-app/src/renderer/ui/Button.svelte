<script lang="ts">
  // The app's button. primary: the role accent (one per view); secondary: outlined; ghost: text only; danger: red fill.
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons';

  type Props = HTMLButtonAttributes & {
    variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
    size?: 'sm' | 'md';
    icon?: IconName;
    children?: Snippet;
    el?: HTMLButtonElement;
  };
  let { variant = 'secondary', size = 'md', icon, children, type = 'button', class: cls = '', el = $bindable(), ...rest }: Props = $props();
</script>

<button bind:this={el} {type} class="ui-btn {variant} {size} {cls}" {...rest}>
  {#if icon}<Icon name={icon} size={size === 'sm' ? 15 : 17} />{/if}
  {#if children}<span class="txt">{@render children()}</span>{/if}
</button>

<style>
  .ui-btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 0.45rem; min-height: 2.5rem; padding: 0.5rem 1rem;
    font: inherit; font-weight: 600; line-height: 1.2; border-radius: 10px; border: 1px solid transparent; cursor: pointer;
    transition: background-color 0.18s, color 0.18s, border-color 0.18s, transform 0.2s; /* colour fades are feedback (at most 200 ms); the press movement 200 ms (Task 9 ruling) */
  }
  .ui-btn.sm { min-height: 2rem; padding: 0.3rem 0.75rem; font-size: 0.875rem; border-radius: 8px; }
  .ui-btn:active:not(:disabled) { transform: translateY(1px); }
  .ui-btn:disabled { opacity: 0.55; cursor: not-allowed; }
  /* busy but kept focusable (a Refresh that is running): looks off, the click is ignored by the caller */
  .ui-btn[aria-disabled='true'] { opacity: 0.55; cursor: progress; }
  .ui-btn:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .primary { background: var(--t-accent-fill); color: var(--t-accent-text); }
  .primary:hover:not(:disabled) { background: var(--t-accent-hover); }
  .secondary { background: var(--t-surface-strong); color: var(--t-text); border-color: var(--t-border); }
  .secondary:hover:not(:disabled) { background: var(--t-accent-soft); }
  .ghost { background: transparent; color: var(--t-text); }
  .ghost:hover:not(:disabled) { background: var(--t-accent-soft); }
  .danger { background: var(--t-danger-fill); color: var(--t-danger-fill-text); }
  .danger:hover:not(:disabled) { filter: brightness(0.94); }
  .txt { min-width: 0; }
  @media (prefers-reduced-motion: reduce) { .ui-btn { transition: none; } .ui-btn:active:not(:disabled) { transform: none; } }
</style>
