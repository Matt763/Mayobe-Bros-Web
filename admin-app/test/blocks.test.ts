// Block transforms (lib/blocks.ts): each one answers a single change; the text outside it is never touched. The last test
// runs them at seeded random places in EVERY real post (content/posts, read only).
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EditorState } from '@codemirror/state';
import { history, undo, redo } from '@codemirror/commands';
import { linkFromPaste, findBlocks, blockAt, moveBlock, moveBlockTo, duplicateBlock, deleteBlock, turnInto, addTableRow, addTableColumn, kindOf, type TurnKind } from '../src/renderer/lib/blocks';
import { toolEdit, TOOLS, type Edit } from '../src/renderer/lib/toolbar';

const apply = (doc: string, e: { from: number; to: number; insert: string }) => doc.slice(0, e.from) + e.insert + doc.slice(e.to);
const texts = (doc: string) => findBlocks(doc).map((b) => doc.slice(b.from, b.to));

const DOC = ['## Title', '', 'First paragraph', 'two lines.', '', '- one', '- two', '', '```', 'code', '', 'more', '```', '', '> quoted', '', '| a | b |', '| --- | --- |', '| 1 | 2 |', '', ':::carousel[Set]', '#### G', '', '| a | b |', '| --- | --- |', '| 1 | 2 |', ':::', '', '::video[Cap](assets/video/x.mp4){poster=assets/posts/x.webp}', '', '---', ''].join('\n');

describe('findBlocks', () => {
  it('splits on blank lines, keeping fenced code and a carousel whole, and names the kinds', () => {
    const b = findBlocks(DOC);
    expect(b.map((x) => x.kind)).toEqual(['h2', 'paragraph', 'ul', 'code', 'quote', 'table', 'carousel', 'media', 'hr']);
    expect(DOC.slice(b[3].from, b[3].to)).toBe('```\ncode\n\nmore\n```');
    expect(DOC.slice(b[6].from, b[6].to).startsWith(':::carousel')).toBe(true);
    expect(DOC.slice(b[6].from, b[6].to).endsWith(':::')).toBe(true);
  });
  it('a block ends at its last line, not at the newline; an empty text has none', () => {
    expect(findBlocks('')).toEqual([]);
    expect(findBlocks('a\n\n\n\nb\n')).toEqual([{ from: 0, to: 1, kind: 'paragraph' }, { from: 5, to: 6, kind: 'paragraph' }]);
  });
  it('a lone picture line is a figure; kinds follow the first line', () => {
    expect(kindOf('![alt](assets/posts/a.webp)')).toBe('figure');
    expect(kindOf('### H')).toBe('h3');
    expect(kindOf('1. a')).toBe('ol');
    expect(kindOf('<div>x</div>')).toBe('html');
  });
});

describe('moveBlock, moveBlockTo, duplicateBlock, deleteBlock', () => {
  const doc = 'A\n\nB\n\n\nC';
  it('swaps with the neighbour and keeps the blank lines where they were', () => {
    const e = moveBlock(doc, 3, -1)!;
    expect(apply(doc, e)).toBe('B\n\nA\n\n\nC');
    const e2 = moveBlock(doc, 3, 1)!;
    expect(apply(doc, e2)).toBe('A\n\nC\n\n\nB');
    expect(moveBlock(doc, 0, -1)).toBeNull();
    expect(moveBlock(doc, doc.length, 1)).toBeNull();
  });
  it('the cursor goes with the moved block', () => {
    const e = moveBlock(doc, 3, -1)!;
    expect(apply(doc, e)[e.anchor]).toBe('B');
  });
  it('a drop puts a block before or after another; next to itself changes nothing', () => {
    expect(apply(doc, moveBlockTo(doc, 0, doc.length, false)!)).toBe('B\n\nC\n\n\nA');
    expect(apply(doc, moveBlockTo(doc, doc.length, 0, true)!)).toBe('C\n\nA\n\n\nB');
    expect(moveBlockTo(doc, 3, 0, false)).toBeNull();
    expect(moveBlockTo(doc, 3, 3, true)).toBeNull();
  });
  it('duplicates under the block and deletes with one run of blank lines', () => {
    const d = duplicateBlock(doc, 3)!;
    expect(apply(doc, d)).toBe('A\n\nB\n\nB\n\n\nC');
    expect(apply(doc, deleteBlock(doc, 3)!)).toBe('A\n\nC');
    expect(apply(doc, deleteBlock(doc, doc.length)!)).toBe('A\n\nB');
    expect(apply('only', deleteBlock('only', 1)!)).toBe('');
  });
});

describe('turnInto', () => {
  it('changes only the marks of a text block', () => {
    expect(apply('one\ntwo', turnInto('one\ntwo', 0, 'ul')!)).toBe('- one\n- two');
    expect(apply('- one\n- two', turnInto('- one\n- two', 0, 'ol')!)).toBe('1. one\n2. two');
    expect(apply('## Head', turnInto('## Head', 0, 'quote')!)).toBe('> Head');
    expect(apply('> a\n> b', turnInto('> a\n> b', 0, 'p')!)).toBe('a\nb');
    expect(apply('a\nb', turnInto('a\nb', 0, 'h3')!)).toBe('### a b');
    expect(apply('a', turnInto('a', 0, 'codeblock')!)).toBe('```\na\n```');
  });
  it('refuses a table, a video line, a picture, a code block; the same kind again is no change', () => {
    for (const t of ['| a |\n| - |', '::video[c](assets/video/a.mp4)', '![a](assets/posts/a.webp)', '```\nx\n```']) expect(turnInto(t, 0, 'p'), t).toBeNull();
    expect(turnInto('## A', 0, 'h2')).toBeNull();
  });
});

describe('tables as styled source', () => {
  const t = 'x\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\ny';
  it('adds a row after the row holding the cursor and a column everywhere', () => {
    const at = t.indexOf('| 1');
    expect(apply(t, addTableRow(t, at)!)).toBe('x\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n| Text | Text |\n\ny');
    // a cursor on the header adds the row under the separator, never between the two
    expect(apply(t, addTableRow(t, t.indexOf('| a'))!)).toBe('x\n\n| a | b |\n| --- | --- |\n| Text | Text |\n| 1 | 2 |\n\ny');
    expect(apply(t, addTableColumn(t, at)!)).toBe('x\n\n| a | b | Column |\n| --- | --- | --- |\n| 1 | 2 | Text |\n\ny');
    expect(addTableRow('plain', 1)).toBeNull();
  });
});

describe('pasting an address on selected words', () => {
  it('makes a link; an ordinary paste is left to the editor', () => {
    expect(linkFromPaste('the guide', 'https://mayobebros.com/post/x/')).toBe('[the guide](https://mayobebros.com/post/x/)');
    expect(linkFromPaste('', 'https://a.b')).toBeNull();
    expect(linkFromPaste('two\nlines', 'https://a.b')).toBeNull();
    expect(linkFromPaste('words', 'some text')).toBeNull();
    expect(linkFromPaste('https://old.example', 'https://a.b')).toBeNull();
    expect(linkFromPaste('words', 'javascript:alert(1)')).toBeNull();
  });
});

// ---- every real post, seeded ----
const dir = fileURLToPath(new URL('../site/content/posts/', import.meta.url));
const posts = readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
const bodyOf = (raw: string) => (/^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(raw) ? raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '') : raw);
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('every real post: no collateral edits', () => {
  it('opening and serialising without an edit returns the same string; every transform changes only its own range', () => {
    expect(posts.length).toBeGreaterThan(100);
    const rand = rng(20261216);
    let checks = 0;
    for (const f of posts) {
      const doc = bodyOf(readFileSync(dir + f, 'utf8'));
      // open, change nothing, serialise
      const st = EditorState.create({ doc });
      expect(st.doc.toString() === doc, f).toBe(true);
      const blocks = findBlocks(doc);
      // blocks tile the non-blank text: everything between them is whitespace only
      let prev = 0;
      for (const b of blocks) {
        expect(doc.slice(prev, b.from).trim(), `${f}: text between blocks`).toBe('');
        expect(b.to).toBeGreaterThan(b.from);
        prev = b.to;
      }
      expect(doc.slice(prev).trim(), f).toBe('');
      if (!blocks.length) continue;
      for (let n = 0; n < 4; n++) {
        const pos = (() => { const b = blocks[Math.floor(rand() * blocks.length)]; return b.from + Math.floor(rand() * (b.to - b.from + 1)); })();
        const i = blocks.findIndex((b) => pos >= b.from && pos <= b.to);
        const before = texts(doc);
        // moves: the same blocks in another order; moving back restores the text byte for byte
        for (const dir2 of [-1, 1] as const) {
          const e = moveBlock(doc, pos, dir2);
          if (!e) continue;
          const out = apply(doc, e);
          expect(out.slice(0, e.from) === doc.slice(0, e.from) && out.endsWith(doc.slice(e.to)), f).toBe(true);
          expect(texts(out).slice().sort(), `${f}: moved blocks are the same blocks`).toEqual(before.slice().sort());
          const back = moveBlock(out, e.anchor, (-dir2) as -1 | 1)!;
          expect(apply(out, back), `${f}: move back`).toBe(doc);
          checks++;
        }
        const dup = duplicateBlock(doc, pos)!;
        const dupDoc = apply(doc, dup);
        expect(texts(dupDoc).length).toBe(before.length + 1);
        expect(apply(dupDoc, deleteBlock(dupDoc, dup.anchor)!), `${f}: duplicate then delete`).toBe(doc);
        const del = deleteBlock(doc, pos)!;
        expect(texts(apply(doc, del)), `${f}: delete`).toEqual(before.filter((_t, k) => k !== i));
        for (const k of ['p', 'h2', 'h3', 'ul', 'ol', 'quote', 'codeblock'] as TurnKind[]) {
          const e = turnInto(doc, pos, k);
          if (!e) continue;
          const out = apply(doc, e);
          expect(out.slice(0, e.from) === doc.slice(0, e.from) && out.endsWith(doc.slice(e.to)), f).toBe(true);
          // the blocks outside the edit are the same blocks (a quote with empty lines may turn into several paragraphs)
          const end = e.from + e.insert.length;
          const after = findBlocks(out).filter((b) => b.to < e.from || b.from > end).map((b) => out.slice(b.from, b.to));
          expect(after, `${f}: only the turned block changes`).toEqual(before.filter((_t, j) => j !== i));
          checks++;
        }
        // the toolbar's own commands at a random selection
        const a = Math.floor(rand() * (doc.length + 1));
        const b2 = Math.min(doc.length, a + Math.floor(rand() * 40));
        for (const t of TOOLS) {
          if (t.kind === 'picture' || t.kind === 'video') continue;
          const e: Edit = toolEdit(t.kind, doc, a, b2);
          const out = apply(doc, e);
          expect(out.slice(0, e.from) === doc.slice(0, e.from) && out.endsWith(doc.slice(e.to)), `${f} ${t.kind}`).toBe(true);
          // undo restores the text exactly, redo brings the change back
          let s = EditorState.create({ doc, extensions: [history()] });
          s = s.update({ changes: { from: e.from, to: e.to, insert: e.insert }, userEvent: 'input' }).state;
          expect(s.doc.toString()).toBe(out);
          let cur = s;
          undo({ state: cur, dispatch: (tr) => (cur = tr.state) });
          expect(cur.doc.toString(), `${f} ${t.kind} undo`).toBe(doc);
          redo({ state: cur, dispatch: (tr) => (cur = tr.state) });
          expect(cur.doc.toString()).toBe(out);
          checks++;
        }
        void blockAt;
      }
    }
    // eslint-disable-next-line no-console
    console.log(`round-trip: ${posts.length} posts, ${checks} command checks`);
    expect(checks).toBeGreaterThan(5000);
  }, 120_000);
});
