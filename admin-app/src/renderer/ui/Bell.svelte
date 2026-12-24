<script lang="ts">
  // The alerts bell of the top bar (spec 5.5): only work that waits for this person (now: the last publish failed). A
  // disclosure (not a menu): the button opens a small panel under it listing each alert with a link to its post; Esc,
  // a click outside or choosing an item closes it, and Esc gives the focus back to the button. The red count is the
  // number of items (read through aria-describedby, so the button's name stays "Notifications").
  import { tick } from 'svelte';
  import Icon from './Icon.svelte';
  import type { PublishAlert } from '../lib/lastPublish';
  import { waiting, waitingLine } from '../lib/comments';

  let { items, onOpen, comments = null, onComments, subscribers = 0, onSubscribers }: {
    items: PublishAlert[];
    onOpen: (slug: string) => void;
    /** Held comments and unanswered questions (owner and admin); null when there is nothing to show. */
    comments?: { pending: number; needsReply: number } | null;
    onComments?: () => void;
    /** People who subscribed since the list was last looked at (the owner only). */
    subscribers?: number;
    onSubscribers?: () => void;
  } = $props();

  const uid = `bell-${Math.random().toString(36).slice(2, 8)}`;
  let open = $state(false);
  let button: HTMLButtonElement | undefined = $state();
  let panel: HTMLElement | undefined = $state();
  const cn = $derived(comments ? waiting(comments) : 0);
  const n = $derived(items.length + cn + (subscribers > 0 ? 1 : 0)); // the red count: alerts plus every waiting comment

  async function toggle() {
    open = !open;
    if (open) {
      await tick();
      panel?.querySelector<HTMLElement>('button')?.focus();
    }
  }

  function close(focus = false) {
    open = false;
    if (focus) button?.focus();
  }

  function onKey(e: KeyboardEvent) {
    if (open && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  }

  function onPointer(e: PointerEvent) {
    if (!open) return;
    const t = e.target as Node;
    if (panel?.contains(t) || button?.contains(t)) return;
    close();
  }

  function onFocusOut(e: FocusEvent) {
    const next = e.relatedTarget as Node | null;
    if (next && !panel?.contains(next) && !button?.contains(next)) close();
  }

  function choose(slug: string) {
    close();
    onOpen(slug);
  }
</script>

<svelte:window onpointerdown={onPointer} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="bell" onkeydown={onKey} onfocusout={onFocusOut}>
  <button bind:this={button} type="button" class="icon-btn" aria-label="Notifications" aria-expanded={open} aria-controls="{uid}-panel"
    aria-describedby={n > 0 ? `${uid}-n` : undefined} title="Notifications" onclick={toggle} data-testid="bell">
    <Icon name="bell" size={18} />
    {#if n > 0}<span class="count" aria-hidden="true" data-testid="bell-count">{n > 9 ? '9+' : n}</span>{/if}
  </button>
  {#if n > 0}<span id="{uid}-n" hidden>{n === 1 ? '1 item needs you' : `${n} items need you`}</span>{/if}
  {#if open}
    <div bind:this={panel} id="{uid}-panel" class="panel" role="group" aria-label="Notifications">
      <h2 class="head">Notifications</h2>
      {#if n === 0}
        <p class="none">Nothing needs you.</p>
      {:else}
        <ul>
          {#if cn > 0 && comments}
            <li class="cm" data-testid="bell-comments">
              <span class="ico"><Icon name="message-square" size={16} /></span>
              <span class="txt">{waitingLine(comments)}</span>
              <button type="button" class="go" onclick={() => { close(); onComments?.(); }}>Open comments</button>
            </li>
          {/if}
          {#if subscribers > 0}
            <li class="cm" data-testid="bell-subscribers">
              <span class="ico"><Icon name="mail" size={16} /></span>
              <span class="txt">{subscribers === 1 ? '1 new subscriber' : `${subscribers.toLocaleString('en-US')} new subscribers`}</span>
              <button type="button" class="go" onclick={() => { close(); onSubscribers?.(); }}>Open subscribers</button>
            </li>
          {/if}
          {#each items as a (a.slug + a.text)}
            <li>
              <span class="ico"><Icon name="circle-alert" size={16} /></span>
              <span class="txt">{a.text}</span>
              <button type="button" class="go" onclick={() => choose(a.slug)}>Open post</button>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</div>

<style>
  .bell { position: relative; flex: none; }
  .icon-btn {
    position: relative; display: grid; place-items: center; width: 2.5rem; height: 2.5rem; border: 0; border-radius: var(--radius-sm); background: none;
    color: var(--t-text); cursor: pointer;
  }
  .icon-btn:hover, .icon-btn[aria-expanded='true'] { background: var(--t-accent-soft); }
  .icon-btn:focus-visible, .go:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .count {
    position: absolute; top: 0.15rem; right: 0.2rem; min-width: 1.1rem; height: 1.1rem; padding: 0 0.25rem; display: grid; place-items: center;
    border-radius: 999px; font-size: 0.6875rem; font-weight: 500; line-height: 1; color: var(--t-danger-fill-text); background: var(--t-danger-fill);
  }
  .panel {
    position: absolute; right: 0; top: calc(100% + 0.4rem); z-index: 70; width: min(22rem, calc(100vw - 2rem)); padding: 0.5rem;
    border-radius: var(--radius); background: var(--t-surface-strong); border: 1px solid var(--t-border); box-shadow: var(--t-shadow-lg); color: var(--t-text);
  }
  .head { margin: 0; padding: 0.25rem 0.5rem 0.5rem; font-size: 0.8125rem; font-weight: 500; color: var(--t-text-muted); }
  .none { margin: 0; padding: 0.5rem; color: var(--t-text-muted); font-size: 0.875rem; }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.25rem; }
  li {
    display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 0.25rem 0.5rem; padding: 0.5rem; border-radius: var(--radius-sm);
    background: var(--t-danger-bg);
  }
  .ico { color: var(--t-danger); padding-top: 0.125rem; }
  li.cm { background: var(--t-accent-soft); }
  li.cm .ico { color: var(--t-text); }
  .txt { font-size: 0.875rem; overflow-wrap: anywhere; }
  .go {
    grid-column: 2; justify-self: start; padding: 0.25rem 0.75rem; font: inherit; font-size: 0.875rem; font-weight: 500; color: var(--t-text);
    background: var(--t-surface-strong); border: 1px solid var(--t-border); border-radius: var(--radius-sm); cursor: pointer;
  }
  .go:hover { background: var(--t-accent-soft); }
  @media (prefers-reduced-motion: no-preference) {
    .panel { animation: bell-in var(--dur-small) var(--spring-soft); transform-origin: top right; }
  }
  @keyframes bell-in { from { opacity: 0; transform: translateY(-6px) scale(0.96); } }
</style>
