// Block transforms for the post editor (live view, block handles, slash menu). Pure: they read the Markdown text and
// answer ONE change (an Edit), so nothing outside the changed range can move. The text is the only document; a block
// here is a run of non-blank lines, except a fenced code block and a ":::carousel" set, which keep their blank lines.
import type { Edit } from './toolbar';

export type BlockKind = 'paragraph' | 'h2' | 'h3' | 'heading' | 'ul' | 'ol' | 'quote' | 'code' | 'table' | 'carousel' | 'media' | 'figure' | 'hr' | 'html';

export interface Block {
  from: number;
  /** End of the last line (the newline after it is not part of the block). */
  to: number;
  kind: BlockKind;
}

const FENCE = /^\s{0,3}(\x60{3,}|~~~+)/;
const MEDIA = /^\s{0,3}::(video|youtube|pdf)\[/;

/** What kind of block a block's first line (and the text) makes. */
export function kindOf(text: string): BlockKind {
  const first = text.split('\n', 1)[0];
  if (FENCE.test(first)) return 'code';
  if (/^\s{0,3}:::carousel\b/.test(first)) return 'carousel';
  if (MEDIA.test(first)) return 'media';
  if (/^\s{0,3}##\s/.test(first) && !/^\s{0,3}###/.test(first)) return 'h2';
  if (/^\s{0,3}###\s/.test(first) && !/^\s{0,3}####/.test(first)) return 'h3';
  if (/^\s{0,3}#{1,6}\s/.test(first)) return 'heading';
  if (/^\s{0,3}>/.test(first)) return 'quote';
  if (/^\s{0,3}([-*+])\s/.test(first) && !/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(first)) return 'ul';
  if (/^\s{0,3}\d+[.)]\s/.test(first)) return 'ol';
  if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(first)) return 'hr';
  if (/^\s{0,3}!\[[^\]]*\]\([^)\s]+(?:\s+"[^"]*")?\)\s*$/.test(first) && !text.includes('\n')) return 'figure';
  if (/^\s{0,3}\|/.test(first) && text.split('\n').length > 1 && /^\s*\|?\s*:?-{2,}/.test(text.split('\n')[1] ?? '')) return 'table';
  if (/^\s{0,3}<\/?[a-zA-Z!]/.test(first)) return 'html';
  return 'paragraph';
}

/** Every block of the text, in order. */
export function findBlocks(doc: string): Block[] {
  const out: Block[] = [];
  let pos = 0;
  let start = -1;
  let fence: string | null = null; // the opening fence mark while inside a fenced block
  let carousel = false;
  let lastEnd = 0;
  const flush = () => {
    if (start >= 0) {
      out.push({ from: start, to: lastEnd, kind: kindOf(doc.slice(start, lastEnd)) });
      start = -1;
    }
  };
  while (pos <= doc.length) {
    const nl = doc.indexOf('\n', pos);
    const end = nl === -1 ? doc.length : nl;
    const line = doc.slice(pos, end);
    const blank = line.trim() === '';
    if (fence !== null) {
      lastEnd = end;
      const m = FENCE.exec(line);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) {
        fence = null;
        flush();
      }
    } else if (carousel) {
      lastEnd = end;
      if (line.trim() === ':::') {
        carousel = false;
        flush();
      }
    } else if (blank) {
      flush();
    } else {
      if (start < 0) {
        start = pos;
        const m = FENCE.exec(line);
        if (m) fence = m[1];
        else if (/^\s{0,3}:::carousel\b/.test(line)) carousel = true;
      } else if (start >= 0 && !fence && !carousel) {
        // a fence or a carousel opening right under a paragraph line still starts its own block
        const m = FENCE.exec(line);
        if (m) {
          flush();
          start = pos;
          fence = m[1];
        }
      }
      lastEnd = end;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  flush();
  return out;
}

/** The block holding `pos` (a position on its first line's start up to the end of its last line), or null in a gap. */
export function blockAt(doc: string, pos: number, blocks: Block[] = findBlocks(doc)): Block | null {
  for (const b of blocks) if (pos >= b.from && pos <= b.to) return b;
  return null;
}

/** The block holding `pos`, or the one right after the blank lines (else the one before) when `pos` is in a gap. */
export function blockNear(doc: string, pos: number, blocks: Block[] = findBlocks(doc)): Block | null {
  const at = blockAt(doc, pos, blocks);
  if (at) return at;
  return blocks.find((b) => b.from > pos) ?? blocks[blocks.length - 1] ?? null;
}

const at = (e: { from: number; to: number; insert: string }, anchor: number, head = anchor): Edit => ({ ...e, anchor, head });

/** Swap a block with the one before (dir -1) or after (dir 1). The blank lines between them stay where they were. */
export function moveBlock(doc: string, pos: number, dir: -1 | 1): Edit | null {
  const blocks = findBlocks(doc);
  const i = blocks.findIndex((b) => pos >= b.from && pos <= b.to);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= blocks.length) return null;
  const a = blocks[Math.min(i, j)];
  const b = blocks[Math.max(i, j)];
  const gap = doc.slice(a.to, b.from);
  const ta = doc.slice(a.from, a.to);
  const tb = doc.slice(b.from, b.to);
  const insert = `${tb}${gap}${ta}`;
  // the moved block keeps the cursor's place inside it
  const moved = blocks[i];
  const offset = pos - moved.from;
  const newFrom = dir === -1 ? a.from : a.from + tb.length + gap.length;
  return at({ from: a.from, to: b.to, insert }, newFrom + offset);
}

/** Move a block to just before (`before`) or after (`!before`) another block: the drop of a drag. */
export function moveBlockTo(doc: string, pos: number, target: number, before: boolean): Edit | null {
  const blocks = findBlocks(doc);
  const i = blocks.findIndex((b) => pos >= b.from && pos <= b.to);
  const t = blocks.findIndex((b) => target >= b.from && target <= b.to);
  if (i < 0 || t < 0) return null;
  const slot = before ? t : t + 1; // the block lands in front of the block now at this index
  if (slot === i || slot === i + 1) return null; // next to itself: nothing moves
  const d = slot > i ? slot - 1 : slot; // its index once it has been taken out and put back
  const lo = Math.min(i, d);
  const hi = Math.max(i, d);
  const texts = blocks.slice(lo, hi + 1).map((b) => doc.slice(b.from, b.to));
  const gaps = blocks.slice(lo, hi).map((b, k) => doc.slice(b.to, blocks[lo + k + 1].from)); // the blank lines keep their places
  const moving = texts.splice(i - lo, 1)[0];
  texts.splice(d - lo, 0, moving);
  let insert = '';
  let lead = 0;
  texts.forEach((x, n) => {
    if (n === d - lo) lead = insert.length;
    insert += x + (n < gaps.length ? gaps[n] : '');
  });
  const from = blocks[lo].from;
  return at({ from, to: blocks[hi].to, insert }, from + lead + (pos - blocks[i].from));
}

/** A copy of the block right under it, with one blank line between. */
export function duplicateBlock(doc: string, pos: number): Edit | null {
  const b = blockAt(doc, pos);
  if (!b) return null;
  const text = doc.slice(b.from, b.to);
  const insert = `\n\n${text}`;
  return at({ from: b.to, to: b.to, insert }, b.to + 2);
}

/** Remove a block and one run of blank lines next to it. */
export function deleteBlock(doc: string, pos: number): Edit | null {
  const blocks = findBlocks(doc);
  const i = blocks.findIndex((b) => pos >= b.from && pos <= b.to);
  if (i < 0) return null;
  const b = blocks[i];
  if (i + 1 < blocks.length) return at({ from: b.from, to: blocks[i + 1].from, insert: '' }, b.from);
  if (i > 0) return at({ from: blocks[i - 1].to, to: b.to, insert: '' }, blocks[i - 1].to);
  return at({ from: b.from, to: b.to, insert: '' }, b.from);
}

export type TurnKind = 'p' | 'h2' | 'h3' | 'ul' | 'ol' | 'quote' | 'codeblock';

const KINDS_THAT_TURN: ReadonlySet<BlockKind> = new Set(['paragraph', 'h2', 'h3', 'heading', 'ul', 'ol', 'quote']);

/** Whether a block can be turned into another text block (a table, a video line or a picture cannot). */
export const canTurn = (k: BlockKind): boolean => KINDS_THAT_TURN.has(k);

/** The words of a block without its heading, list or quote marks, one entry per line. */
export function plainLines(text: string): string[] {
  return text.split('\n').map((l) => l.replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, ''));
}

/** Turn a text block into another kind. The block's own lines are kept; only their marks change. */
export function turnInto(doc: string, pos: number, kind: TurnKind): Edit | null {
  const b = blockAt(doc, pos);
  if (!b || !canTurn(b.kind)) return null;
  const lines = plainLines(doc.slice(b.from, b.to));
  let out: string[];
  if (kind === 'p') out = lines;
  else if (kind === 'h2') out = [`## ${lines.join(' ').trim()}`];
  else if (kind === 'h3') out = [`### ${lines.join(' ').trim()}`];
  else if (kind === 'ul') out = lines.map((l) => `- ${l}`);
  else if (kind === 'ol') out = lines.map((l, n) => `${n + 1}. ${l}`);
  else if (kind === 'quote') out = lines.map((l) => `> ${l}`);
  else out = ['```', ...lines, '```'];
  const insert = out.join('\n');
  if (insert === doc.slice(b.from, b.to)) return null;
  const end = b.from + insert.length;
  return at({ from: b.from, to: b.to, insert }, end);
}

// ---- tables as styled source: add a row or a column to the table holding the cursor ----

const cells = (line: string): string[] => {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim());
};

/** Add a row after the row holding `pos` (or at the end of the table) with empty cells. */
export function addTableRow(doc: string, pos: number): Edit | null {
  const b = blockAt(doc, pos);
  if (!b || b.kind !== 'table') return null;
  const lines = doc.slice(b.from, b.to).split('\n');
  const n = cells(lines[0]).length;
  const row = `|${' Text |'.repeat(n)}`;
  // insert after the line holding the cursor, but never above the header or its separator
  const lineNo = doc.slice(b.from, Math.max(b.from, pos)).split('\n').length - 1;
  const after = Math.max(1, Math.min(lines.length - 1, lineNo));
  const lineEnd = b.from + lines.slice(0, after + 1).join('\n').length;
  return at({ from: lineEnd, to: lineEnd, insert: `\n${row}` }, lineEnd + 3, lineEnd + 7);
}

/** Add a column at the end of the table: every line gets one more cell. */
export function addTableColumn(doc: string, pos: number): Edit | null {
  const b = blockAt(doc, pos);
  if (!b || b.kind !== 'table') return null;
  const lines = doc.slice(b.from, b.to).split('\n');
  const out = lines.map((l, k) => {
    const t = l.replace(/\s+$/, '');
    const piped = t.endsWith('|') && !t.endsWith('\\|');
    const add = k === 1 ? ' --- |' : k === 0 ? ' Column |' : ' Text |';
    return piped ? `${t}${add}` : `${t} |${add}`;
  });
  const insert = out.join('\n');
  return at({ from: b.from, to: b.to, insert }, b.from + insert.length);
}

/** Pasting an address over selected words makes them a link: the Markdown to put in place of the selection, or null
 * when this paste is an ordinary one (nothing selected, several lines, or not one web address). */
export function linkFromPaste(selected: string, pasted: string): string | null {
  const url = pasted.trim();
  if (!selected.trim() || selected.includes('\n')) return null;
  if (!/^https?:\/\/[^\s<>()]+$/i.test(url)) return null;
  // a selection that is already an address, or already a link, is left alone
  if (/^https?:\/\//i.test(selected.trim()) || /\]\(/.test(selected)) return null;
  return `[${selected}](${url})`;
}
