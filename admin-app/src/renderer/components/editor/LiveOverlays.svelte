<script lang="ts">
  // What floats over the live text: the bubble over selected words (bold, italic, link, code, turn into), the slash
  // menu (a combobox: the focus stays in the text, aria-activedescendant names the highlighted item), the block handle
  // in the left margin (a plus and a six-dot handle with its menu and a drag) and the drop line. All of it is drawn
  // from the controller's stores (lib/live/controller.ts); nothing here writes to the text except through the controller.
  import { onMount, tick } from 'svelte';
  import type { EditorView } from '@codemirror/view';
  import Icon from '../../ui/Icon.svelte';
  import ToolMenu, { type MenuEntry } from './ToolMenu.svelte';
  import { LiveController } from '../../lib/live/controller';
  import { NO_MATCH } from '../../lib/slash';
  import type { ToolKind } from '../../lib/toolbar';

  let { controller, view, onTool }: { controller: LiveController; view: EditorView | null; onTool: (kind: ToolKind) => void } = $props();

  const slash = controller.slash;
  const bubble = controller.bubble;
  const handle = controller.handle;
  const dropLine = controller.dropLine;
  const menuRequest = controller.menuRequest;
  const bubbleRequest = controller.bubbleRequest;

  // ---------- bubble ----------
  let bubbleEl: HTMLDivElement | undefined = $state();
  const TURN: MenuEntry[] = [
    { id: 'h2', label: 'Heading 2' }, { id: 'h3', label: 'Heading 3' }, { id: 'quote', label: 'Quote' }, { id: 'ul', label: 'Bulleted list' }, { id: 'ol', label: 'Numbered list' }, { id: 'p', label: 'Paragraph' },
  ];
  function bubbleKeys(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      controller.dismissBubble();
      return;
    }
    const list = bubbleEl ? [...bubbleEl.querySelectorAll<HTMLElement>('[data-rv]')] : [];
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const to = e.key === 'ArrowRight' ? (at + 1) % list.length : e.key === 'ArrowLeft' ? (at - 1 + list.length) % list.length : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    list[to].focus();
  }
  let firstBubble = 0;
  $effect(() => {
    const n = $bubbleRequest;
    if (n === firstBubble) return;
    firstBubble = n;
    void tick().then(() => bubbleEl?.querySelector<HTMLElement>('[data-rv]')?.focus());
  });
  function bubbleOut(e: FocusEvent) {
    if (bubbleEl && !bubbleEl.contains(e.relatedTarget as Node)) {
      controller.bubbleFocus = false;
      controller.schedule();
    }
  }

  // ---------- slash ----------
  let searchInput: HTMLInputElement | undefined = $state();
  $effect(() => {
    if ($slash?.mode === 'search' && searchInput && document.activeElement !== searchInput) searchInput.focus();
  });
  // the text field names the open menu and its highlighted item (the combobox pattern, focus stays where it is)
  $effect(() => {
    const el = view?.contentDOM;
    const s = $slash;
    if (!el) return;
    if (s && s.mode === 'inline') {
      el.setAttribute('aria-controls', 'slash-list');
      el.setAttribute('aria-autocomplete', 'list');
      el.setAttribute('aria-expanded', 'true');
      if (s.items.length) el.setAttribute('aria-activedescendant', `slash-opt-${s.items[s.index].id}`);
      else el.removeAttribute('aria-activedescendant');
    } else {
      for (const a of ['aria-controls', 'aria-autocomplete', 'aria-expanded', 'aria-activedescendant']) el.removeAttribute(a);
    }
  });
  function searchKeys(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      controller.moveSlash(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const s = $slash;
      if (s?.items.length) controller.chooseSlash(s.items[s.index]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      controller.closeSlash(true);
    } else if (e.key === 'Tab') controller.closeSlash(false);
  }

  // ---------- handle ----------
  const menu = $derived($handle ? LiveController.menuItems($handle.kind) : []);
  let menuOpen = $state(false);
  let firstMenu = 0;
  $effect(() => {
    const n = $menuRequest;
    if (n === firstMenu) return;
    firstMenu = n;
    void tick().then(() => document.querySelector<HTMLButtonElement>('[data-handle-grip] .tm-btn')?.click());
  });
  let leaveTimer: ReturnType<typeof setTimeout> | null = null;
  const stay = () => leaveTimer && (clearTimeout(leaveTimer), (leaveTimer = null));
  function leave() {
    stay();
    leaveTimer = setTimeout(() => !menuOpen && controller.pointerLeft(), 220);
  }

  let suppressClick = false;
  function gripDown(e: PointerEvent) {
    if (e.button !== 0 || !$handle) return;
    const from = $handle.from;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let moved = false;
    let over: { target: number; before: boolean } | null = null;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      moved = true;
      document.body.classList.add('block-dragging');
      over = controller.dragOver(ev.clientY, view ? view.contentDOM.getBoundingClientRect().left + 80 : ev.clientX);
    };
    const end = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('keydown', esc, true);
      document.body.classList.remove('block-dragging');
      if (moved) {
        suppressClick = true;
        setTimeout(() => (suppressClick = false), 0);
        controller.drop(from, ev.type === 'pointerup' ? over : null);
      }
    };
    const esc = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        over = null;
        moved = false;
        controller.dropLine.set(null);
        end(new PointerEvent('pointercancel'));
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('keydown', esc, true);
  }
  function gripClick(e: MouseEvent) {
    if (suppressClick) {
      e.stopPropagation();
      e.preventDefault();
    }
  }

  onMount(() => {
    const dom = view?.dom;
    const move = (e: MouseEvent) => {
      stay();
      controller.pointer(e);
    };
    dom?.addEventListener('mousemove', move);
    dom?.addEventListener('mouseleave', leave);
    const re = () => controller.schedule();
    window.addEventListener('scroll', re, true);
    window.addEventListener('resize', re);
    return () => {
      dom?.removeEventListener('mousemove', move);
      dom?.removeEventListener('mouseleave', leave);
      window.removeEventListener('scroll', re, true);
      window.removeEventListener('resize', re);
      stay();
    };
  });
  import { TOOLS } from '../../lib/toolbar';
  const hintOf = (kind: string): string => TOOLS.find((t) => t.kind === kind)?.keyHint ?? '';
</script>

{#if $bubble}
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div class="bubble" role="toolbar" aria-label="Format the selected words" bind:this={bubbleEl} style:left="{$bubble.x}px" style:top="{$bubble.y}px" onkeydown={bubbleKeys} onfocusout={bubbleOut}>
    <button type="button" data-rv="bold" aria-label="Bold" title="Bold (Ctrl+B)" onmousedown={(e) => e.preventDefault()} onclick={() => onTool('bold')}><Icon name="bold" size={16} /></button>
    <button type="button" data-rv="italic" aria-label="Italic" title="Italic (Ctrl+I)" onmousedown={(e) => e.preventDefault()} onclick={() => onTool('italic')}><Icon name="italic" size={16} /></button>
    <button type="button" data-rv="link" aria-label="Link" title="Link (Ctrl+K)" onmousedown={(e) => e.preventDefault()} onclick={() => onTool('link')}><Icon name="link" size={16} /></button>
    <button type="button" data-rv="code" aria-label="Monospace text" title="Monospace text (Ctrl+E)" onmousedown={(e) => e.preventDefault()} onclick={() => onTool('code')}><Icon name="code-xml" size={16} /></button>
    <ToolMenu label="Turn into" text="Turn into" items={TURN} rv="turn" tabindex={-1} onpick={(id) => controller.turnSelection(id as 'p' | 'h2' | 'h3' | 'ul' | 'ol' | 'quote')} />
  </div>
{/if}

{#if $slash}
  <div class="slash" style:left="{Math.min($slash.x, (typeof window === 'undefined' ? 1000 : window.innerWidth) - 300)}px" style:top="{$slash.y}px" role="presentation">
    {#if $slash.mode === 'search'}
      <input bind:this={searchInput} class="slash-search" type="text" role="combobox" aria-label="Insert" aria-expanded="true" aria-controls="slash-list" aria-autocomplete="list"
        aria-activedescendant={$slash.items.length ? `slash-opt-${$slash.items[$slash.index].id}` : undefined} placeholder="Type to find what to insert" value={$slash.query}
        oninput={(e) => controller.setQuery(e.currentTarget.value)} onkeydown={searchKeys} />
    {/if}
    {#if $slash.items.length}
      <ul id="slash-list" role="listbox" aria-label="Insert">
        {#each $slash.items as it, i (it.id)}
          <li id="slash-opt-{it.id}" role="option" aria-selected={i === $slash.index} class:on={i === $slash.index}
            onmousedown={(e) => { e.preventDefault(); controller.chooseSlash(it); }} onmouseenter={() => controller.pointSlash(i)}>
            <span class="ico"><Icon name={it.icon} size={16} /></span><span class="lab">{it.label}</span>{#if hintOf(it.kind)}<span class="keys">{#each hintOf(it.kind).split("+") as k}<kbd>{k}</kbd>{/each}</span>{:else}<span class="grp">{it.group}</span>{/if}
          </li>
        {/each}
      </ul>
    {:else}
      <p class="none" id="slash-list">{NO_MATCH}</p>
    {/if}
    <p class="visually-hidden" role="status">{$slash.items.length ? `${$slash.items.length} choices` : NO_MATCH}</p>
  </div>
{/if}

{#if $handle}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="handle" style:left="{$handle.x}px" style:top="{$handle.y}px" onmouseenter={stay} onmouseleave={leave} role="presentation">
    <button type="button" class="add" aria-label="Add a block below" title="Add a block below" onmousedown={(e) => e.preventDefault()} onclick={() => controller.blockAction('add', $handle!.from)}>
      <Icon name="plus" size={16} />
    </button>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <span class="grip" data-handle-grip onpointerdown={gripDown} onclickcapture={gripClick}>
      <ToolMenu label="Block menu" icon="grip-vertical" title="Block menu (drag to move)" items={menu} bind:open={menuOpen}
        onpick={(id) => controller.blockAction(id, $handle!.from)} onclosed={() => view?.focus()} />
    </span>
  </div>
{/if}

{#if $dropLine !== null}
  <div class="dropline" style:top="{$dropLine}px" style:left="{view ? view.contentDOM.getBoundingClientRect().left + 8 : 0}px" style:width="{view ? view.contentDOM.getBoundingClientRect().width - 16 : 0}px"></div>
{/if}

<style>
  .bubble {
    position: fixed; z-index: 65; display: flex; align-items: center; gap: 2px; height: 2.75rem; padding: 0.25rem; background: var(--t-surface-strong);
    border: 1px solid var(--t-border); border-radius: var(--radius); box-shadow: var(--t-shadow-lg);
  }
  .bubble > button {
    display: grid; place-items: center; width: 2.25rem; height: 2.25rem; padding: 0; color: var(--t-text); background: transparent; border: 0; border-radius: var(--radius-sm); cursor: pointer;
  }
  .bubble > button:hover { background: var(--t-hover); }
  .bubble > button:focus-visible { outline: 2px solid var(--t-focus); outline-offset: -2px; }
  .slash {
    position: fixed; z-index: 66; width: 18.5rem; max-height: 20rem; overflow: auto; padding: 4px; background: var(--t-surface-strong);
    border: 1px solid var(--t-border); border-radius: var(--radius); box-shadow: var(--t-shadow-lg);
  }
  .slash-search { width: 100%; min-height: 2.25rem; margin: 0 0 4px; padding: 0 0.5rem; font: inherit; font-size: 0.875rem; color: var(--t-text); background: var(--t-page); border: 1px solid var(--t-border); border-radius: 6px; }
  .slash-search:focus { outline: 2px solid var(--t-focus); outline-offset: 0; }
  .slash ul { list-style: none; margin: 0; padding: 0; }
  .slash li { display: grid; grid-template-columns: 1.5rem minmax(0, 1fr) auto; align-items: center; gap: 0.5rem; min-height: 2.25rem; padding: 0 0.5rem; border-radius: var(--radius-sm); cursor: pointer; font-size: 0.875rem; color: var(--t-text); }
  .slash li.on { background: var(--t-selected); }
  .slash .ico { color: var(--t-text-muted); display: grid; place-items: center; }
  .slash .grp { font-size: 0.75rem; color: var(--t-text-muted); }
  .slash .keys { display: inline-flex; gap: 4px; }
  .slash kbd { min-width: 1.25rem; padding: 0 4px; font: inherit; font-size: 0.75rem; line-height: 1.25rem; text-align: center; color: var(--t-text-muted); background: var(--t-surface); border: 1px solid var(--t-border); border-radius: 4px; }
  @media (prefers-reduced-motion: no-preference) { .bubble, .slash { animation: ed-pop-o 120ms ease-out; } }
  @keyframes ed-pop-o { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
  .none { margin: 0; padding: 0.5rem; font-size: 0.875rem; color: var(--t-text-muted); }
  .handle { position: fixed; z-index: 40; display: flex; align-items: center; gap: 0; height: 1.75rem; }
  .handle .add, .handle :global(.tm-btn) {
    display: grid; place-items: center; width: 1.625rem; min-width: 1.625rem; height: 1.625rem; padding: 0; color: var(--t-text-muted); background: transparent; border: 0; border-radius: 6px; cursor: pointer;
  }
  .handle .add:hover, .handle :global(.tm-btn:hover), .handle :global(.tm-btn[aria-expanded='true']) { color: var(--t-text); background: var(--t-hover); }
  .handle .add:focus-visible { outline: 2px solid var(--t-focus); outline-offset: -2px; }
  .grip :global(.tm-btn) { cursor: grab; }
  :global(body.block-dragging) { cursor: grabbing; user-select: none; }
  .dropline { position: fixed; z-index: 64; height: 3px; border-radius: 2px; background: var(--t-accent); pointer-events: none; }
  @media (pointer: coarse) {
    .handle .add, .handle :global(.tm-btn) { width: 2.75rem; height: 2.75rem; }
  }
</style>
