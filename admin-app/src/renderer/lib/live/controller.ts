// The live view's behaviour on top of the text: the formatting bubble over selected words, the slash menu, the block
// handle in the left margin (with its menu and its drag) and the block keys. It holds NO text of its own: every change
// is one transaction made from the pure transforms in lib/blocks.ts and lib/toolbar.ts, so the Markdown stays the only
// document. The Svelte parts (components/editor/LiveOverlays.svelte) draw what the stores say.
import { writable, type Writable } from 'svelte/store';
import { EditorView, keymap, type KeyBinding, type ViewUpdate } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import {
  blockAt, canTurn, moveBlock, moveBlockTo, duplicateBlock, deleteBlock, turnInto, addTableRow, addTableColumn, linkFromPaste, type Block, type BlockKind, type TurnKind,
} from '../blocks';
import { blocksOf, blockOf as blockAtState } from './extension';
import { filterSlash, slashQuery, loadRecent, pushRecent, codeBlockEdit, type SlashItem } from '../slash';
import type { Edit, ToolKind } from '../toolbar';

export interface SlashState {
  mode: 'inline' | 'search';
  query: string;
  items: SlashItem[];
  index: number;
  x: number;
  y: number;
}
export interface BubbleState {
  x: number;
  y: number;
  kind: BlockKind;
}
export interface HandleState {
  from: number;
  kind: BlockKind;
  x: number;
  y: number;
}

export interface Deps {
  /** Runs a toolbar tool at the selection (the screen's applyTool: pickers, link, blocks...). */
  runTool: (kind: ToolKind) => boolean;
  /** Opens the card's Edit dialog for the line. */
  editLine: (line: { from: number; to: number; text: string }) => void;
  live: () => boolean;
  storage: Storage | undefined;
}

const TEXT_KINDS: ReadonlySet<BlockKind> = new Set(['paragraph', 'h2', 'h3', 'heading', 'ul', 'ol', 'quote']);
const MEDIA_KINDS: ReadonlySet<BlockKind> = new Set(['media']);

export class LiveController {
  slash: Writable<SlashState | null> = writable(null);
  bubble: Writable<BubbleState | null> = writable(null);
  handle: Writable<HandleState | null> = writable(null);
  /** Counts up when a key asks for the block menu to open. */
  menuRequest: Writable<number> = writable(0);
  /** Counts up when a key asks for the bubble to take the focus. */
  bubbleRequest: Writable<number> = writable(0);
  /** The place of the drop line while a block is dragged (viewport y), else null. */
  dropLine: Writable<number | null> = writable(null);
  bubbleFocus = false;

  private view: EditorView | null = null;
  private slashDismissed = -1;
  private bubbleDismissed = false;
  private hover: Block | null = null;
  private slashState: SlashState | null = null;
  private recent: string[];
  private raf = 0;

  constructor(private deps: Deps) {
    this.recent = loadRecent(deps.storage);
  }

  attach(view: EditorView) {
    this.view = view;
  }

  /** CodeMirror extension: the keys of the menus and the blocks, and the paste of an address over selected words. */
  extension() {
    const bind = (key: string, run: () => boolean): KeyBinding => ({ key, run, preventDefault: true });
    return [
      Prec.highest(
        EditorView.domEventHandlers({
          paste: (e, view) => {
            const sel = view.state.selection.main;
            const link = linkFromPaste(view.state.sliceDoc(sel.from, sel.to), e.clipboardData?.getData('text/plain') ?? '');
            if (!link) return false;
            e.preventDefault();
            view.dispatch({ changes: { from: sel.from, to: sel.to, insert: link }, selection: { anchor: sel.from + link.length }, scrollIntoView: true, userEvent: 'input.paste' });
            return true;
          },
        }),
      ),
      Prec.highest(
        // the open slash menu takes these keys first; with it closed they fall through to the text
        EditorView.domEventHandlers({
          keydown: (e) => {
            const s = this.slashState;
            if (!s || s.mode !== 'inline') return false;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              if (!s.items.length) return false;
              e.preventDefault();
              this.moveSlash(e.key === 'ArrowDown' ? 1 : -1);
              return true;
            }
            if ((e.key === 'Enter' || e.key === 'Tab') && s.items.length && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
              e.preventDefault();
              this.chooseSlash(s.items[s.index]);
              return true;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              this.closeSlash(true);
              return true;
            }
            return false;
          },
        }),
      ),
      Prec.high(keymap.of([
        bind('Alt-ArrowUp', () => this.move(-1)),
        bind('Alt-ArrowDown', () => this.move(1)),
      ])),
    ];
  }

  // ---------- refresh from the editor ----------

  update(u: ViewUpdate) {
    if (!u.docChanged && !u.selectionSet && !u.viewportChanged && !u.focusChanged && !u.geometryChanged) return;
    if (u.selectionSet || u.docChanged) this.bubbleDismissed = false;
    this.schedule();
  }

  /** Redraws everything that depends on the text and the window (also on scroll and resize). */
  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.refresh();
    });
  }

  refresh() {
    const view = this.view;
    if (!view) return;
    this.refreshSlash(view);
    this.refreshBubble(view);
    this.refreshHandle(view);
  }

  private refreshSlash(view: EditorView) {
    const cur = this.slashState;
    if (cur?.mode === 'search') return;
    const sel = view.state.selection.main;
    if (!sel.empty || !view.hasFocus) return this.setSlash(null);
    const line = view.state.doc.lineAt(sel.head);
    const q = slashQuery(line.text, sel.head - line.from);
    if (q === null) {
      this.slashDismissed = -1;
      return this.setSlash(null);
    }
    if (this.slashDismissed === line.from) return this.setSlash(null);
    const items = filterSlash(q, this.recent);
    const at = view.coordsAtPos(sel.head);
    if (!at) return this.setSlash(null);
    const index = cur && cur.query === q ? Math.min(cur.index, Math.max(0, items.length - 1)) : 0;
    this.setSlash({ mode: 'inline', query: q, items, index, x: at.left, y: at.bottom + 6 });
  }

  private setSlash(s: SlashState | null) {
    this.slashState = s;
    this.slash.set(s);
  }

  private refreshBubble(view: EditorView) {
    const sel = view.state.selection.main;
    if (!this.deps.live() || sel.empty || this.bubbleDismissed || (!view.hasFocus && !this.bubbleFocus)) return void this.bubble.set(null);
    const a = blockAtState(view.state, sel.from);
    const b = blockAtState(view.state, sel.to);
    if (!a || !b || a.from !== b.from || !TEXT_KINDS.has(a.kind)) return void this.bubble.set(null);
    const s = view.coordsAtPos(sel.from);
    const e = view.coordsAtPos(sel.to);
    if (!s || !e) return void this.bubble.set(null);
    const limit = (document.querySelector('.tb-wrap')?.getBoundingClientRect().bottom ?? 0) + 6;
    const H = 44;
    const above = s.top - H - 6;
    const y = above >= limit ? above : e.bottom + 8; // under the selection when there is no room above it
    this.bubble.set({ x: Math.max(8, Math.min(s.left, window.innerWidth - 340)), y, kind: a.kind });
  }

  private refreshHandle(view: EditorView) {
    const block = this.hover ?? (view.hasFocus ? blockAtState(view.state, view.state.selection.main.head) : null);
    if (!block) return void this.handle.set(null);
    const top = view.documentTop + view.lineBlockAt(block.from).top;
    const left = view.contentDOM.getBoundingClientRect().left;
    // the handle (52 px wide) ends 12 px before the text: it sits in the left padding of the column, never on the first letters
    const pad = parseFloat(getComputedStyle(view.contentDOM).paddingLeft) || 0;
    // a block scrolled under the sticky toolbar or the status bar gets no handle (it would float over them)
    const bar = document.querySelector('.canvas > .tools')?.getBoundingClientRect().bottom ?? 0;
    const foot = document.querySelector('.canvas .bar')?.getBoundingClientRect().top ?? window.innerHeight;
    if (top + 2 < bar || top + 2 > foot - 24) return void this.handle.set(null);
    this.handle.set({ from: block.from, kind: block.kind, x: left + Math.max(4, pad - 64), y: top + 2 });
  }

  /** The pointer is over the text: the handle follows the block under it. */
  pointer(e: MouseEvent) {
    const view = this.view;
    if (!view) return;
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
    const block = pos === null ? null : (blocksOf(view.state).find((b) => pos >= b.from && pos <= b.to) ?? null);
    if (block?.from !== this.hover?.from) {
      this.hover = block;
      this.schedule();
    }
  }
  pointerLeft() {
    if (!this.hover) return;
    this.hover = null;
    this.schedule();
  }

  // ---------- slash menu ----------

  openSlash(): boolean {
    const view = this.view;
    if (!view) return false;
    const sel = view.state.selection.main;
    const line = view.state.doc.lineAt(sel.head);
    // an empty line takes the inline menu (type "/" there); anywhere else the menu has its own search box
    if (line.text === '' ) {
      view.dispatch({ changes: { from: sel.head, insert: '/' }, selection: { anchor: sel.head + 1 }, userEvent: 'input.slash' });
      view.focus();
      return true;
    }
    const at = view.coordsAtPos(sel.head);
    if (!at) return false;
    this.setSlash({ mode: 'search', query: '', items: filterSlash('', this.recent), index: 0, x: at.left, y: at.bottom + 6 });
    return true;
  }
  setQuery(q: string) {
    const s = this.slashState;
    if (!s) return;
    this.setSlash({ ...s, query: q, items: filterSlash(q, this.recent), index: 0 });
  }
  moveSlash(d: 1 | -1) {
    const s = this.slashState;
    if (!s || !s.items.length) return;
    this.setSlash({ ...s, index: (s.index + d + s.items.length) % s.items.length });
  }
  pointSlash(i: number) {
    const s = this.slashState;
    if (s && s.index !== i) this.setSlash({ ...s, index: i });
  }
  closeSlash(dismiss: boolean) {
    const view = this.view;
    if (view && dismiss && this.slashState?.mode === 'inline') this.slashDismissed = view.state.doc.lineAt(view.state.selection.main.head).from;
    this.setSlash(null);
    view?.focus();
  }

  chooseSlash(item: SlashItem) {
    const view = this.view;
    const s = this.slashState;
    if (!view || !s) return;
    this.recent = pushRecent(this.deps.storage, item.id);
    const inline = s.mode === 'inline';
    this.setSlash(null);
    if (inline) {
      // the typed "/word" goes; what is chosen is made on the empty line
      const line = view.state.doc.lineAt(view.state.selection.main.head);
      view.dispatch({ changes: { from: line.from, to: line.to, insert: '' }, selection: { anchor: line.from }, userEvent: 'delete.slash' });
    }
    view.focus();
    if (item.kind === 'codeblock') {
      const sel = view.state.selection.main;
      const l = view.state.doc.lineAt(sel.head);
      const e = codeBlockEdit(l.from, l.to);
      view.dispatch({ changes: { from: e.from, to: e.to, insert: e.insert }, selection: { anchor: e.anchor }, scrollIntoView: true, userEvent: 'input.slash' });
      return;
    }
    this.deps.runTool(item.kind as ToolKind);
  }

  // ---------- bubble ----------

  focusBubble(): boolean {
    this.bubbleFocus = true;
    this.bubbleRequest.update((n) => n + 1);
    return true;
  }
  dismissBubble() {
    this.bubbleFocus = false;
    this.bubbleDismissed = true;
    this.bubble.set(null);
    this.view?.focus();
  }
  turnSelection(kind: TurnKind) {
    const view = this.view;
    if (!view) return;
    const e = turnInto(view.state.doc.toString(), view.state.selection.main.from, kind);
    if (e) this.apply(e);
    view.focus();
  }

  // ---------- blocks ----------

  /** One change from a pure transform, as one undo step. */
  apply(e: Edit) {
    const view = this.view;
    if (!view) return;
    view.dispatch({ changes: { from: e.from, to: e.to, insert: e.insert }, selection: { anchor: e.anchor, head: e.head }, scrollIntoView: true, userEvent: 'input.block' });
  }

  private posForAction(from?: number): number {
    return from ?? this.view?.state.selection.main.head ?? 0;
  }

  move(dir: -1 | 1, from?: number): boolean {
    const view = this.view;
    if (!view) return false;
    const e = moveBlock(view.state.doc.toString(), this.posForAction(from), dir);
    if (e) this.apply(e);
    return true; // the key is ours either way (never CodeMirror's own line move)
  }

  /** A choice of the block menu. */
  blockAction(id: string, from: number) {
    const view = this.view;
    if (!view) return;
    const doc = view.state.doc.toString();
    let e: Edit | null = null;
    if (id === 'up') e = moveBlock(doc, from, -1);
    else if (id === 'down') e = moveBlock(doc, from, 1);
    else if (id === 'dup') e = duplicateBlock(doc, from);
    else if (id === 'del') e = deleteBlock(doc, from);
    else if (id === 'addrow') e = addTableRow(doc, from);
    else if (id === 'addcol') e = addTableColumn(doc, from);
    else if (id === 'edit') {
      const line = view.state.doc.lineAt(from);
      this.deps.editLine({ from: line.from, to: line.to, text: line.text });
      return;
    } else if (id === 'add') {
      // a new empty line under the block, with a slash on it (the insert menu opens there)
      const b = blockAt(doc, from);
      if (b) e = { from: b.to, to: b.to, insert: '\n\n/', anchor: b.to + 3, head: b.to + 3 };
    } else if (['p', 'h2', 'h3', 'ul', 'ol', 'quote', 'codeblock'].includes(id)) e = turnInto(doc, from, id as TurnKind);
    if (e) this.apply(e);
    view.focus();
  }

  openBlockMenu(): boolean {
    this.menuRequest.update((n) => n + 1);
    this.schedule();
    return true;
  }

  /** The block menu's items for a block kind. */
  static menuItems(kind: BlockKind): { id: string; label: string; checked?: boolean; danger?: boolean; hint?: string }[] {
    const turn = canTurn(kind)
      ? [
          { id: 'p', label: 'Paragraph', checked: kind === 'paragraph' }, { id: 'h2', label: 'Heading 2', checked: kind === 'h2' }, { id: 'h3', label: 'Heading 3', checked: kind === 'h3' },
          { id: 'ul', label: 'Bulleted list', checked: kind === 'ul' }, { id: 'ol', label: 'Numbered list', checked: kind === 'ol' }, { id: 'quote', label: 'Quote', checked: kind === 'quote' },
        ]
      : [];
    const extra = kind === 'table' ? [{ id: 'addrow', label: 'Add row' }, { id: 'addcol', label: 'Add column' }] : MEDIA_KINDS.has(kind) ? [{ id: 'edit', label: 'Edit this block' }] : [];
    return [...turn, ...extra, { id: 'up', label: 'Move up', hint: 'Alt+Up' }, { id: 'down', label: 'Move down', hint: 'Alt+Down' }, { id: 'dup', label: 'Duplicate' }, { id: 'del', label: 'Delete', danger: true }];
  }

  // ---------- drag ----------

  /** While a block is dragged: where the drop would go. Returns the target for `drop`. */
  dragOver(y: number, x: number): { target: number; before: boolean } | null {
    const view = this.view;
    if (!view) return null;
    const pos = view.posAtCoords({ x, y }, false);
    if (pos === null) return null;
    const b = blocksOf(view.state).find((q) => pos >= q.from && pos <= q.to) ?? blocksOf(view.state).find((q) => q.from > pos);
    if (!b) return null;
    const top = view.documentTop + view.lineBlockAt(b.from).top;
    const bottom = view.documentTop + view.lineBlockAt(b.to).bottom;
    const before = y < (top + bottom) / 2;
    this.dropLine.set(before ? top - 3 : bottom + 3);
    return { target: b.from, before };
  }
  drop(from: number, over: { target: number; before: boolean } | null) {
    this.dropLine.set(null);
    const view = this.view;
    if (!view || !over) return;
    const e = moveBlockTo(view.state.doc.toString(), from, over.target, over.before);
    if (e) this.apply(e);
    view.focus();
  }

  destroy() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.view = null;
  }
}
