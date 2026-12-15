<script lang="ts">
  // The formatting toolbar (old panel's two-row toolbar, spec 5.9), on top of Markdown: every button writes the
  // site's own syntax (lib/toolbar.ts), undo / redo / find and replace run CodeMirror's own commands, focus mode
  // hides everything but the text. Two rows on wide windows (1180 px and more), one row that scrolls sideways below.
  // One toolbar stop for Tab; the arrow keys, Home and End move between the buttons (APG toolbar). Each button has
  // its name and, in its tooltip, its shortcut. The shortcut line closes it.
  import Icon from '../../ui/Icon.svelte';
  import { TOOLS, COMMANDS, tooltip, shortcutLine, type ToolKind, type Command } from '../../lib/toolbar';
  import { shortcutHint } from '../../lib/shortcuts';

  let { onTool, onCommand, onLinkPost, pictureOpen, videoOpen = false, focusMode }: {
    onTool: (kind: ToolKind) => void;
    onCommand: (id: Command['id']) => void;
    /** "Link to a post" (Plan 1b Task 8): opens the editor's LinksHelper dialog. */
    onLinkPost: () => void;
    pictureOpen: boolean;
    videoOpen?: boolean;
    focusMode: boolean;
  } = $props();

  const cmd = (id: Command['id']) => COMMANDS.find((c) => c.id === id)!;
  type Item = { kind: 'tool'; tool: (typeof TOOLS)[number] } | { kind: 'cmd'; cmd: Command } | { kind: 'post-link' } | { kind: 'sep' };
  const sep: Item = { kind: 'sep' };
  // the link tool is followed by "Link to a post"
  const tools = (g: string): Item[] =>
    TOOLS.filter((t) => t.group === g).flatMap((tool): Item[] => (tool.kind === 'link' ? [{ kind: 'tool', tool }, { kind: 'post-link' }] : [{ kind: 'tool', tool }]));
  const POST_LINK_TIP = `Link to a post (${shortcutHint('link')})`;
  const ITEMS: Item[] = [
    { kind: 'cmd', cmd: cmd('undo') }, { kind: 'cmd', cmd: cmd('redo') }, sep,
    ...tools('block'), sep, ...tools('inline'), sep, ...tools('list'), sep, ...tools('insert'), sep, ...tools('other'), sep,
    { kind: 'cmd', cmd: cmd('find') }, { kind: 'cmd', cmd: cmd('focus') },
  ];

  let bar: HTMLDivElement | undefined = $state();
  let current = $state(0); // the button that holds the toolbar's one Tab stop

  function buttons(): HTMLButtonElement[] {
    return bar ? [...bar.querySelectorAll<HTMLButtonElement>('button')] : [];
  }

  function keys(e: KeyboardEvent) {
    const list = buttons();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    let next = -1;
    if (e.key === 'ArrowRight') next = (at + 1) % list.length;
    else if (e.key === 'ArrowLeft') next = (at - 1 + list.length) % list.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = list.length - 1;
    if (next < 0) return;
    e.preventDefault();
    current = next;
    list[next].focus();
  }

  function track(e: FocusEvent) {
    const i = buttons().indexOf(e.target as HTMLButtonElement);
    if (i >= 0) current = i;
  }

  // the index among buttons (separators skipped) of each item
  const indexOf = (k: number) => ITEMS.slice(0, k).filter((x) => x.kind !== 'sep').length;
</script>

<div class="tb-wrap">
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div class="toolbar" role="toolbar" aria-label="Formatting" aria-controls="body-editor" bind:this={bar} onkeydown={keys} onfocusin={track}>
    {#each ITEMS as it, k (k)}
      {#if it.kind === 'sep'}
        <span class="sep" aria-hidden="true"></span>
      {:else if it.kind === 'tool'}
        <button type="button" tabindex={indexOf(k) === current ? 0 : -1} aria-label={it.tool.label} title={tooltip(it.tool)}
          onclick={() => onTool(it.tool.kind)}
          aria-expanded={it.tool.kind === 'picture' ? pictureOpen : it.tool.kind === 'video' ? videoOpen : undefined}
          aria-controls={it.tool.kind === 'picture' ? 'inline-picture' : it.tool.kind === 'video' ? 'inline-video' : undefined}>
          <Icon name={it.tool.icon} size={17} />
        </button>
      {:else if it.kind === 'post-link'}
        <button type="button" tabindex={indexOf(k) === current ? 0 : -1} aria-label="Link to a post" aria-haspopup="dialog" title={POST_LINK_TIP}
          onclick={onLinkPost}>
          <Icon name="link-2" size={17} />
        </button>
      {:else}
        <button type="button" tabindex={indexOf(k) === current ? 0 : -1} aria-label={it.cmd.label} title={tooltip(it.cmd)}
          onclick={() => onCommand(it.cmd.id)} aria-pressed={it.cmd.id === 'focus' ? focusMode : undefined}>
          <Icon name={it.cmd.id === 'focus' && focusMode ? 'minimize-2' : it.cmd.icon} size={17} />
        </button>
      {/if}
    {/each}
  </div>
  <p class="keys" id="body-hint">{shortcutLine()}</p>
</div>

<style>
  .tb-wrap {
    display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 1rem; padding: 0.4rem 0.9rem;
    background: var(--t-surface-strong); border-block: 1px solid var(--t-hairline);
  }
  .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.15rem; min-width: 0; }
  .toolbar button {
    flex: none; display: grid; place-items: center; width: 2.25rem; height: 2.25rem; padding: 0; color: var(--t-text);
    background: transparent; border: 1px solid transparent; border-radius: 8px; cursor: pointer;
  }
  .toolbar button:hover { background: var(--t-accent-soft); }
  .toolbar button[aria-pressed='true'], .toolbar button[aria-expanded='true'] { background: var(--t-accent-soft); border-color: var(--t-border); }
  .toolbar button:focus-visible { outline: 2px solid var(--t-focus); outline-offset: -2px; }
  .sep { flex: none; width: 1px; height: 1.25rem; margin: 0 0.3rem; background: var(--t-hairline); }
  .keys { flex: 1 1 16rem; margin: 0; font-size: 0.75rem; color: var(--t-text-muted); text-align: right; }
  /* narrow windows: the tools wrap onto a second row (every tool in sight, no sideways scroll bar; look pass of Plan 1b
     Task 9), the shortcut line under them, wrapping inside the canvas */
  @media (max-width: 1179.98px) {
    .tb-wrap { display: grid; grid-template-columns: minmax(0, 1fr); }
    .keys { text-align: left; overflow-wrap: anywhere; }
  }
</style>
