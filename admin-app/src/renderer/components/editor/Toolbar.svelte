<script lang="ts">
  // The formatting toolbar (APG toolbar pattern): one row of grouped buttons on top of Markdown. Paragraph style, then
  // bold, italic, strikethrough and monospace, link, lists and quote, what to insert, undo, redo and find, and the
  // Live / Source switch at the end. Every button writes the site's own syntax through lib/toolbar.ts. One Tab stop;
  // Left and Right (Home, End) move between the buttons. When the window is too narrow the last tools go into a
  // "More tools" menu, never a sideways scroll. Each button has its name and, in its tooltip, its shortcut.
  import { onMount, tick } from 'svelte';
  import Icon from '../../ui/Icon.svelte';
  import type { IconName } from '../../ui/icons';
  import ToolMenu, { type MenuEntry } from './ToolMenu.svelte';
  import { TOOLS, COMMANDS, tooltip, fitCount, shortcutLine, type ToolKind, type Command } from '../../lib/toolbar';
  import { shortcutHint } from '../../lib/shortcuts';

  let { onTool, onCommand, onLinkPost, onToggleView, pictureOpen, videoOpen = false, live, styleKind }: {
    onTool: (kind: ToolKind) => void;
    onCommand: (id: Command['id']) => void;
    /** "Link to a post": opens the editor's LinksHelper dialog. */
    onLinkPost: () => void;
    onToggleView: () => void;
    pictureOpen: boolean;
    videoOpen?: boolean;
    /** Live view is on (false: Source). */
    live: boolean;
    /** The kind of block the cursor is in, for the paragraph style menu. */
    styleKind: 'p' | 'h2' | 'h3' | 'other';
  } = $props();

  const tool = (k: ToolKind) => TOOLS.find((t) => t.kind === k)!;
  const cmd = (id: Command['id']) => COMMANDS.find((c) => c.id === id)!;

  interface Entry {
    id: string;
    kind: 'btn' | 'sep';
    label: string;
    title?: string;
    icon?: IconName;
    run?: () => void;
    pressed?: boolean;
    expanded?: boolean;
    controls?: string;
    popup?: 'dialog';
  }
  const t2 = (k: ToolKind): Entry => ({ id: k, kind: 'btn', label: tool(k).label, title: tooltip(tool(k)), icon: tool(k).icon, run: () => onTool(k) });
  const c2 = (id: Command['id']): Entry => ({ id, kind: 'btn', label: cmd(id).label, title: tooltip(cmd(id)), icon: cmd(id).icon, run: () => onCommand(id) });
  const sep = (id: string): Entry => ({ id, kind: 'sep', label: '' });

  const entries: Entry[] = $derived([
    t2('bold'), t2('italic'), t2('strike'), t2('code'), sep('s1'),
    t2('link'),
    { id: 'post-link', kind: 'btn', label: 'Link to a post', title: `Link to a post (${shortcutHint('link')})`, icon: 'link-2', run: onLinkPost, popup: 'dialog' },
    sep('s2'), t2('ul'), t2('ol'), t2('quote'), t2('hr'), sep('s3'),
    { ...t2('picture'), expanded: pictureOpen, controls: 'inline-picture' }, { ...t2('video'), expanded: videoOpen, controls: 'inline-video' },
    t2('youtube'), t2('pdf'), t2('table'), t2('carousel'), sep('s4'),
    c2('undo'), c2('redo'), c2('find'), sep('s5'),
    {
      id: 'view', kind: 'btn', label: live ? 'Source view' : 'Live view', title: `${live ? 'Show the Markdown as written' : 'Show the formatted text'} (${shortcutHint('source')})`,
      icon: 'file-code', run: onToggleView, pressed: !live,
    },
  ]);

  const STYLES: MenuEntry[] = [
    { id: 'p', label: 'Paragraph', hint: 'Ctrl+Alt+0' }, { id: 'h2', label: 'Heading 2', hint: 'Ctrl+Alt+2' }, { id: 'h3', label: 'Heading 3', hint: 'Ctrl+Alt+3' },
  ];
  const styleItems = $derived(STYLES.map((s) => ({ ...s, checked: s.id === styleKind })));
  const styleText = $derived(styleKind === 'other' ? 'Paragraph' : (STYLES.find((s) => s.id === styleKind)?.label ?? 'Paragraph'));

  let bar: HTMLDivElement | undefined = $state();
  let widths: number[] = $state([]);
  let shown = $state(1000);
  let avail = 0;
  const MORE = 44;
  let currentId = $state('style');

  const first = $derived(shown < entries.length);
  const overflow = $derived(entries.slice(shown).filter((e) => e.kind === 'btn'));
  const moreItems = $derived(overflow.map((e): MenuEntry => ({ id: e.id, label: e.label, icon: e.icon, checked: e.pressed ? true : undefined })));

  function measure() {
    if (!bar) return;
    const els = [...bar.querySelectorAll<HTMLElement>('[data-entry]')];
    if (els.length !== entries.length) return;
    widths = els.map((x) => x.getBoundingClientRect().width + 2);
  }
  function refit() {
    if (!bar || !widths.length) return;
    const style = bar.querySelector<HTMLElement>('[data-style]')?.getBoundingClientRect().width ?? 140;
    avail = bar.clientWidth - style - 12;
    shown = fitCount(widths, avail, MORE);
  }

  onMount(() => {
    void tick().then(() => {
      measure();
      refit();
    });
    // the buttons' size follows the window (rem), so the widths are taken again at each size: all shown, measured, fitted
    let busy = false;
    const ro = new ResizeObserver(() => {
      if (busy) return;
      busy = true;
      shown = 1000;
      void tick().then(() => {
        measure();
        refit();
        busy = false;
      });
    });
    if (bar) ro.observe(bar);
    return () => ro.disconnect();
  });

  function stops(): HTMLElement[] {
    return bar ? [...bar.querySelectorAll<HTMLElement>('[data-rv]')].filter((x) => x.offsetParent !== null) : [];
  }
  function keys(e: KeyboardEvent) {
    const list = stops();
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    let next = -1;
    if (e.key === 'ArrowRight') next = (at + 1) % list.length;
    else if (e.key === 'ArrowLeft') next = (at - 1 + list.length) % list.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = list.length - 1;
    if (next < 0) return;
    e.preventDefault();
    currentId = list[next].dataset.rv ?? currentId;
    list[next].focus();
  }
  function track(e: FocusEvent) {
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-rv]')?.dataset.rv;
    if (id) currentId = id;
  }
  const tab = (id: string) => (id === currentId ? 0 : -1);

  function moreRun(id: string) {
    entries.find((e) => e.id === id)?.run?.();
  }
</script>

<div class="tb-wrap">
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div class="toolbar" role="toolbar" aria-label="Formatting" aria-controls="body-editor" bind:this={bar} onkeydown={keys} onfocusin={track}>
    <span data-style class="style">
      <ToolMenu label="Paragraph style" text={styleText} items={styleItems} rv="style" tabindex={tab('style')}
        title="Paragraph style" onpick={(id) => onTool(id as ToolKind)} />
    </span>
    <span class="sep" aria-hidden="true"></span>
    {#each entries as it, k (it.id)}
      {#if it.kind === 'sep'}
        <span class="sep" data-entry class:gone={k >= shown} aria-hidden="true"></span>
      {:else}
        <button type="button" data-entry data-rv={it.id} class:gone={k >= shown} tabindex={k >= shown ? -1 : tab(it.id)} aria-label={it.label} title={it.title}
          aria-pressed={it.pressed === undefined ? undefined : it.pressed} aria-expanded={it.expanded} aria-controls={it.controls} aria-haspopup={it.popup}
          onclick={it.run} onmousedown={(e) => e.preventDefault()}>
          <Icon name={it.icon!} size={16} />
        </button>
      {/if}
    {/each}
    {#if first}
      <ToolMenu label="More tools" icon="ellipsis" items={moreItems} rv="more" tabindex={tab('more')} align="end" onpick={moreRun} />
    {/if}
  </div>
  <!-- the shortcut line stays for assistive technology (the text field is described by it) -->
  <p class="visually-hidden" id="body-hint">{shortcutLine()}</p>
</div>

<style>
  /* the first tool starts where the text column starts, on a big window too */
  .tb-wrap { padding: 0.5rem 1rem 0.5rem max(1rem, calc((100% - 56rem) / 2 + var(--gutter, 4.5rem) - 0.75rem)); background: var(--t-surface-strong); border-block: 1px solid var(--t-hairline); }
  .toolbar { display: flex; flex-wrap: nowrap; align-items: center; gap: 2px; min-width: 0; overflow: visible; }
  .style { flex: none; }
  .toolbar > button {
    flex: none; display: grid; place-items: center; width: 2.25rem; height: 2.25rem; padding: 0; color: var(--t-text);
    background: transparent; border: 1px solid transparent; border-radius: var(--radius-sm); cursor: pointer;
  }
  .toolbar > button:hover { background: var(--t-hover); }
  .toolbar > button[aria-pressed='true'], .toolbar > button[aria-expanded='true'] { background: var(--t-selected); border-color: var(--t-border); }
  .toolbar > button:focus-visible { outline: 2px solid var(--t-focus); outline-offset: -2px; }
  .sep { flex: none; width: 1px; height: 1.25rem; margin: 0 0.25rem; background: var(--t-hairline); }
  .toolbar > .gone { display: none; }
</style>
