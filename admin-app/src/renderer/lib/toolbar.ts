// The editor's toolbar: writes exactly the site's syntax at the cursor (scripts/lib/markdown.mjs; CLAUDE.md
// "Videos in a post", "PDF downloads in a post", "Tables in a post"). Pure: given the text and the selection it answers
// one change and where the selection goes, so CodeMirror (or a test) applies it. No tool offers what the site cannot
// render: no font size, colour or alignment.
import type { IconName } from '../ui/icons';
import { SHORTCUTS, shortcutHint } from './shortcuts';

export type ToolKind =
  | 'p' | 'h2' | 'h3' | 'bold' | 'italic' | 'strike' | 'ul' | 'ol' | 'quote' | 'link'
  | 'picture' | 'table' | 'video' | 'youtube' | 'pdf' | 'carousel' | 'code' | 'hr';

export interface Tool {
  kind: ToolKind;
  /** The button's accessible name (and the start of its tooltip). */
  label: string;
  icon: IconName;
  /** Keyboard shortcut (CodeMirror key name), when there is one. */
  key?: string;
  /** How the shortcut reads in a tooltip. */
  keyHint?: string;
  /** The toolbar group it sits in (a thin divider between groups). */
  group: 'block' | 'inline' | 'list' | 'insert' | 'other';
}

export const TOOLS: readonly Tool[] = Object.freeze([
  { kind: 'p', label: 'Paragraph', icon: 'pilcrow', key: 'Mod-Alt-0', keyHint: 'Ctrl+Alt+0', group: 'block' },
  { kind: 'h2', label: 'Heading 2', icon: 'heading-2', key: 'Mod-Alt-2', keyHint: 'Ctrl+Alt+2', group: 'block' },
  { kind: 'h3', label: 'Heading 3', icon: 'heading-3', key: 'Mod-Alt-3', keyHint: 'Ctrl+Alt+3', group: 'block' },
  { kind: 'bold', label: 'Bold', icon: 'bold', key: 'Mod-b', keyHint: 'Ctrl+B', group: 'inline' },
  { kind: 'italic', label: 'Italic', icon: 'italic', key: 'Mod-i', keyHint: 'Ctrl+I', group: 'inline' },
  { kind: 'strike', label: 'Strikethrough', icon: 'strikethrough', key: 'Mod-Shift-x', keyHint: 'Ctrl+Shift+X', group: 'inline' },
  { kind: 'ul', label: 'Bulleted list', icon: 'list', key: 'Mod-Shift-8', keyHint: 'Ctrl+Shift+8', group: 'list' },
  { kind: 'ol', label: 'Numbered list', icon: 'list-ordered', key: 'Mod-Shift-7', keyHint: 'Ctrl+Shift+7', group: 'list' },
  { kind: 'quote', label: 'Quote', icon: 'text-quote', key: 'Mod-Shift-9', keyHint: 'Ctrl+Shift+9', group: 'list' },
  { kind: 'link', label: 'Link', icon: 'link', key: 'Mod-k', keyHint: 'Ctrl+K', group: 'insert' },
  { kind: 'picture', label: 'Picture', icon: 'image', group: 'insert' },
  { kind: 'video', label: 'Video', icon: 'video', group: 'insert' },
  { kind: 'youtube', label: 'YouTube video', icon: 'circle-play', group: 'insert' },
  { kind: 'pdf', label: 'PDF', icon: 'file-type', group: 'insert' },
  { kind: 'table', label: 'Table', icon: 'table', group: 'insert' },
  { kind: 'carousel', label: 'Table carousel', icon: 'gallery-horizontal', group: 'insert' },
  { kind: 'code', label: 'Monospace text', icon: 'code-xml', key: 'Mod-e', keyHint: 'Ctrl+E', group: 'other' },
  { kind: 'hr', label: 'Divider', icon: 'minus', group: 'other' },
]);

/** The toolbar's buttons that are not text changes: CodeMirror's own commands and the editor's focus mode. */
export interface Command {
  id: 'undo' | 'redo' | 'find' | 'focus';
  label: string;
  icon: IconName;
  keyHint: string;
}

export const COMMANDS: readonly Command[] = Object.freeze([
  { id: 'undo', label: 'Undo', icon: 'undo-2', keyHint: 'Ctrl+Z' },
  { id: 'redo', label: 'Redo', icon: 'redo-2', keyHint: 'Ctrl+Y' },
  { id: 'find', label: 'Find and replace', icon: 'text-search', keyHint: 'Ctrl+F' },
  { id: 'focus', label: 'Focus mode', icon: 'maximize-2', keyHint: shortcutHint('focus') },
]);

/** The tooltip of a button: its name and its shortcut. */
export const tooltip = (t: { label: string; keyHint?: string }): string => (t.keyHint ? `${t.label} (${t.keyHint})` : t.label);

/** The tools' shortcuts for the text (CodeMirror keymap, ahead of basicSetup). Each is handled in the text and goes no
 * further (preventDefault and stopPropagation): Ctrl+K inside the text is the link; the app-wide Ctrl+K (the command
 * palette, Task 5) only sees a Ctrl+K pressed elsewhere, and inside the text the palette is Ctrl+Shift+K. */
export function toolKeymap(run: (kind: ToolKind) => boolean): { key: string; run: (v: unknown) => boolean; preventDefault: true; stopPropagation: true }[] {
  return TOOLS.filter((t) => t.key).map((t) => ({ key: t.key!, run: () => run(t.kind), preventDefault: true, stopPropagation: true }));
}

/** The line under the toolbar: the main shortcuts, each "<keys> <name>", taken from TOOLS, COMMANDS and the app's
 * shortcut table (lib/shortcuts.ts). Inside the text Ctrl+K is the link, so the palette is named by Ctrl+Shift+K. */
export function shortcutLine(): string {
  const tools = [
    ...(['bold', 'link'] as const).map((k) => TOOLS.find((t) => t.kind === k)!),
    COMMANDS.find((c) => c.id === 'find')!,
  ].map((t) => `${t.keyHint} ${t.label.toLowerCase()}`);
  const app = SHORTCUTS.filter((s) => s.id === 'save' || s.id === 'panel' || s.keys === 'Ctrl+Shift+K').map((s) => `${s.keys} ${s.label}`);
  return `Markdown. ${[...tools, ...app].join(', ')}.`;
}

export interface Edit {
  from: number;
  to: number;
  insert: string;
  /** The selection after the change (absolute positions in the new text). */
  anchor: number;
  head: number;
}

/** How many of the toolbar's entries (their widths in px, gaps included) fit in `avail` px. When not all fit, the
 * "More" button's width is kept free and the entries after the last one that fits go into its menu. */
export function fitCount(widths: number[], avail: number, moreWidth: number): number {
  const total = widths.reduce((a, b) => a + b, 0);
  if (total <= avail) return widths.length;
  let used = 0;
  let n = 0;
  for (const w of widths) {
    if (used + w > avail - moreWidth) break;
    used += w;
    n++;
  }
  return n;
}

const TABLE = '| Column | Column |\n| --- | --- |\n| Text | Text |';

type BlockKind = 'picture' | 'table' | 'video' | 'youtube' | 'pdf' | 'carousel';

/** Blocks that must stand on their own lines, with the part to select first. */
const BLOCKS: Record<BlockKind, (sel: string) => { text: string; pick: string }> = {
  picture: (sel) => ({ text: `![${sel || 'Describe the picture'}](assets/posts/picture-name.webp)`, pick: sel || 'Describe the picture' }),
  table: () => ({ text: TABLE, pick: 'Column' }),
  video: (sel) => ({
    text: `::video[${sel || 'Caption that says what the video shows'}](assets/video/clip.mp4){poster=assets/posts/clip.webp captions=assets/video/clip.vtt}`,
    pick: sel || 'Caption that says what the video shows',
  }),
  youtube: (sel) => ({ text: `::youtube[${sel || 'Caption'}](https://youtu.be/VIDEOID){poster=assets/posts/clip.webp}`, pick: sel || 'Caption' }),
  pdf: (sel) => ({
    text: `::pdf[${sel || 'Caption'}](assets/pdf/file.pdf){title="Name" pages=1 size="1 MB" poster=assets/posts/cover.webp}`,
    pick: sel || 'Caption',
  }),
  carousel: (sel) => ({ text: `:::carousel[${sel || 'Name of the set'}]\n#### Group title\n\n${TABLE}\n:::`, pick: sel || 'Name of the set' }),
};

/** Marks that wrap the selection, and the word put in when nothing is selected. */
const WRAPS: Record<'bold' | 'italic' | 'strike' | 'code', { mark: string; word: string }> = {
  bold: { mark: '**', word: 'bold text' },
  italic: { mark: '*', word: 'italic text' },
  strike: { mark: '~~', word: 'struck text' },
  code: { mark: '`', word: 'text' },
};

/** Line prefixes, how to spot one already there, and the other list marks a line loses when it takes this one. */
const PREFIXES: Record<'ul' | 'ol' | 'quote', { make: (n: number) => string; has: RegExp }> = {
  ul: { make: () => '- ', has: /^[-*+]\s+/ },
  ol: { make: (n) => `${n}. `, has: /^\d+[.)]\s+/ },
  quote: { make: () => '> ', has: /^>\s?/ },
};
const LIST_MARK = /^(?:[-*+]|\d+[.)])\s+/;

function lineBounds(doc: string, from: number, to: number) {
  const start = doc.lastIndexOf('\n', from - 1) + 1;
  // a selection that ends at the very start of a line does not take that line
  const endAt = to > from && doc[to - 1] === '\n' ? to - 1 : to;
  const nl = doc.indexOf('\n', endAt);
  return { start, end: nl === -1 ? doc.length : nl };
}

/** True when `mark` sits right outside [from, to] (and, for a one-character mark, is not part of a longer run). */
function wrappedBy(doc: string, from: number, to: number, mark: string): boolean {
  if (doc.slice(from - mark.length, from) !== mark || doc.slice(to, to + mark.length) !== mark) return false;
  if (mark.length === 1) return doc[from - 2] !== mark && doc[to + 1] !== mark;
  return true;
}

function wrap(kind: keyof typeof WRAPS, doc: string, from: number, to: number): Edit {
  const { mark, word } = WRAPS[kind];
  const sel = doc.slice(from, to);
  if (kind === 'code' && sel.includes('\n')) {
    // several lines: a fenced block on its own lines
    const pre = from === 0 || doc[from - 1] === '\n' ? '' : '\n';
    const body = sel.replace(/\n$/, '');
    const insert = `${pre}\`\`\`\n${body}\n\`\`\`\n`;
    const at = from + pre.length + 4;
    return { from, to, insert, anchor: at, head: at + body.length };
  }
  if (sel && wrappedBy(doc, from, to, mark)) {
    // the same marks again: they come off, the words stay selected
    return { from: from - mark.length, to: to + mark.length, insert: sel, anchor: from - mark.length, head: to - mark.length };
  }
  const text = sel || word;
  return { from, to, insert: `${mark}${text}${mark}`, anchor: from + mark.length, head: from + mark.length + text.length };
}

function prefix(kind: keyof typeof PREFIXES, doc: string, from: number, to: number): Edit {
  const { make, has } = PREFIXES[kind];
  const { start, end } = lineBounds(doc, from, to);
  const lines = doc.slice(start, end).split('\n');
  const filled = lines.filter((l) => l.trim() !== '');
  if (filled.length && filled.every((l) => has.test(l))) {
    const insert = lines.map((l) => l.replace(has, '')).join('\n');
    return { from: start, to: end, insert, anchor: start, head: start + insert.length };
  }
  if (!filled.length) {
    // an empty line: the mark, and the cursor after it
    const mark = make(1);
    return { from: start, to: end, insert: mark, anchor: start + mark.length, head: start + mark.length };
  }
  let n = 0;
  const insert = lines
    .map((l) => {
      if (l.trim() === '') return l;
      const bare = kind === 'quote' ? l : l.replace(LIST_MARK, '');
      n += 1;
      return `${make(n)}${bare}`;
    })
    .join('\n');
  return { from: start, to: end, insert, anchor: start, head: start + insert.length };
}

/** The change for one toolbar button at selection [from, to] of `doc`. */
export function toolEdit(kind: ToolKind, doc: string, from: number, to: number): Edit {
  const sel = doc.slice(from, to);
  const lineStart = doc.lastIndexOf('\n', from - 1) + 1;
  if (kind === 'h2' || kind === 'h3' || kind === 'p') {
    // the whole line becomes the heading (an earlier heading mark is replaced), or plain text
    const lineEnd = doc.indexOf('\n', to) === -1 ? doc.length : doc.indexOf('\n', to);
    const line = doc.slice(lineStart, lineEnd).replace(/^#{1,6}\s*/, '');
    const mark = kind === 'h2' ? '## ' : kind === 'h3' ? '### ' : '';
    const insert = `${mark}${line}`;
    const end = lineStart + insert.length;
    // the cursor goes to the end of the line (typing goes on after it; nothing is selected and replaced)
    return { from: lineStart, to: lineEnd, insert, anchor: end, head: end };
  }
  if (kind === 'bold' || kind === 'italic' || kind === 'strike' || kind === 'code') return wrap(kind, doc, from, to);
  if (kind === 'ul' || kind === 'ol' || kind === 'quote') return prefix(kind, doc, from, to);
  if (kind === 'hr') {
    const insert = '\n\n---\n\n';
    return { from: to, to, insert, anchor: to + insert.length, head: to + insert.length };
  }
  if (kind === 'link') {
    const text = sel || 'link text';
    const insert = `[${text}](https://)`;
    const urlAt = from + text.length + 3; // after "[text]("
    return sel
      ? { from, to, insert, anchor: urlAt, head: urlAt + 'https://'.length }
      : { from, to, insert, anchor: from + 1, head: from + 1 + text.length };
  }
  const { text, pick } = BLOCKS[kind](sel);
  // a blank line before and after, unless the text already has one there
  const before = doc.slice(0, from);
  const after = doc.slice(to);
  const pre = before === '' ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const post = after === '' ? '\n' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  const insert = `${pre}${text}${post}`;
  const at = from + pre.length + text.indexOf(pick);
  return { from, to, insert, anchor: at, head: at + pick.length };
}
