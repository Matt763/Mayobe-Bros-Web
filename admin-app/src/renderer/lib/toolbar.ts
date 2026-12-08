// The editor's toolbar: inserts exactly the site's syntax at the cursor (scripts/lib/markdown.mjs; CLAUDE.md
// "Videos in a post", "PDF downloads in a post", "Tables in a post"). Pure: given the text and the selection it answers
// one change and where the selection goes, so CodeMirror (or a test) applies it.

export type ToolKind = 'h2' | 'h3' | 'link' | 'picture' | 'table' | 'video' | 'youtube' | 'pdf' | 'carousel';

export interface Tool {
  kind: ToolKind;
  label: string;
  /** Shown on the button (the label is its accessible name). */
  short: string;
  /** Keyboard shortcut (CodeMirror key name), when there is one. */
  key?: string;
  /** How the shortcut reads in a tooltip. */
  keyHint?: string;
}

export const TOOLS: readonly Tool[] = Object.freeze([
  { kind: 'h2', label: 'Heading 2', short: 'H2', key: 'Mod-Alt-2', keyHint: 'Ctrl+Alt+2' },
  { kind: 'h3', label: 'Heading 3', short: 'H3', key: 'Mod-Alt-3', keyHint: 'Ctrl+Alt+3' },
  { kind: 'link', label: 'Link', short: 'Link', key: 'Mod-k', keyHint: 'Ctrl+K' },
  { kind: 'picture', label: 'Picture', short: 'Picture' },
  { kind: 'table', label: 'Table', short: 'Table' },
  { kind: 'video', label: 'Video', short: 'Video' },
  { kind: 'youtube', label: 'YouTube video', short: 'YouTube' },
  { kind: 'pdf', label: 'PDF', short: 'PDF' },
  { kind: 'carousel', label: 'Table carousel', short: 'Carousel' },
]);

export interface Edit {
  from: number;
  to: number;
  insert: string;
  /** The selection after the change (absolute positions in the new text). */
  anchor: number;
  head: number;
}

const TABLE = '| Column | Column |\n| --- | --- |\n| Text | Text |';

/** Blocks that must stand on their own lines, with the part to select first. */
const BLOCKS: Record<Exclude<ToolKind, 'h2' | 'h3' | 'link'>, (sel: string) => { text: string; pick: string }> = {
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

/** The change for one toolbar button at selection [from, to] of `doc`. */
export function toolEdit(kind: ToolKind, doc: string, from: number, to: number): Edit {
  const sel = doc.slice(from, to);
  const lineStart = doc.lastIndexOf('\n', from - 1) + 1;
  if (kind === 'h2' || kind === 'h3') {
    // the whole line becomes the heading (an earlier heading mark is replaced)
    const lineEnd = doc.indexOf('\n', to) === -1 ? doc.length : doc.indexOf('\n', to);
    const line = doc.slice(lineStart, lineEnd).replace(/^#{1,6}\s*/, '');
    const mark = kind === 'h2' ? '## ' : '### ';
    const insert = `${mark}${line}`;
    const end = lineStart + insert.length;
    // the cursor goes to the end of the heading (typing goes on after it; nothing is selected and replaced)
    return { from: lineStart, to: lineEnd, insert, anchor: end, head: end };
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
