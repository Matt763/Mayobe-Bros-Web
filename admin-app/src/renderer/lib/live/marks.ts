// Live view, the pure part: which parts of the Markdown are marks to hide (and when), which lines take a style, and
// where a bullet or a rule is drawn. It reads only the syntax tree and the selection, never the DOM, so a test can check
// it in Node. Decorations built from it change how the text LOOKS; the document is never touched.
import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';

/** A part of the text the site draws itself: one line, left as source in the live view. */
export const MEDIA_LINE = /^\s{0,3}::(video|youtube|pdf)\[/;

export interface HideItem {
  kind: 'hide';
  from: number;
  to: number;
  /** The marks show again while the selection touches this range (the node, or the line, holding them). */
  reveal: [number, number];
}
export interface BulletItem {
  kind: 'bullet';
  from: number;
  to: number;
  reveal: [number, number];
  /** Width of the marker and the space after it, in characters. */
  width: number;
}
export interface RuleItem {
  kind: 'rule';
  from: number;
  to: number;
  reveal: [number, number];
}
export interface MarkItem {
  kind: 'mark';
  from: number;
  to: number;
  cls: string;
}
export interface LineItem {
  kind: 'line';
  /** Start of the line. */
  from: number;
  cls: string;
}
export type LiveItem = HideItem | BulletItem | RuleItem | MarkItem | LineItem;

const HEADING = /^ATXHeading([1-6])$/;
const INLINE_BOX = new Set(['StrongEmphasis', 'Emphasis', 'Strikethrough', 'InlineCode']);
const MARKS = new Set(['EmphasisMark', 'StrikethroughMark', 'CodeMark']);

/** The longest hanging indent class there is (marker, space and nesting in characters). */
export const HANG_MAX = 14;

/** Items for the text between `from` and `to` (whole lines are scanned). */
export function liveItems(state: EditorState, from = 0, to = state.doc.length): LiveItem[] {
  const doc = state.doc;
  const items: LiveItem[] = [];
  const lineClass = (pos: number, cls: string) => items.push({ kind: 'line', from: doc.lineAt(pos).from, cls });
  const eachLine = (a: number, b: number, cls: string) => {
    for (let l = doc.lineAt(a); ; l = doc.line(l.number + 1)) {
      items.push({ kind: 'line', from: l.from, cls });
      if (l.to >= b || l.number >= doc.lines) break;
    }
  };
  const tree = syntaxTree(state);
  tree.iterate({
    from: doc.lineAt(Math.min(from, doc.length)).from,
    to: Math.min(doc.length, doc.lineAt(Math.min(to, doc.length)).to),
    enter(node) {
      const name = node.name;
      const h = HEADING.exec(name);
      if (h) {
        const line = doc.lineAt(node.from);
        lineClass(node.from, `cm-live-h cm-live-h${h[1]}`);
        const mark = node.node.getChild('HeaderMark');
        if (mark) {
          const gap = doc.sliceString(mark.to, mark.to + 1) === ' ' ? 1 : 0;
          items.push({ kind: 'hide', from: mark.from, to: Math.min(line.to, mark.to + gap), reveal: [line.from, line.to] });
        }
        return;
      }
      if (name === 'Blockquote') {
        eachLine(node.from, node.to, 'cm-live-quote');
        return;
      }
      if (name === 'QuoteMark') {
        const line = doc.lineAt(node.from);
        const gap = doc.sliceString(node.to, node.to + 1) === ' ' ? 1 : 0;
        items.push({ kind: 'hide', from: node.from, to: Math.min(line.to, node.to + gap), reveal: [line.from, line.to] });
        return;
      }
      if (name === 'ListItem') {
        const line = doc.lineAt(node.from);
        const mark = node.node.getChild('ListMark');
        if (mark) {
          const gap = doc.sliceString(mark.to, mark.to + 1) === ' ' ? 1 : 0;
          const width = Math.min(HANG_MAX, mark.to + gap - line.from);
          lineClass(node.from, `cm-live-li cm-live-hang-${Math.max(2, width)}`);
          const bullet = node.node.parent?.name === 'BulletList';
          if (bullet && !/^\[[ xX]\]/.test(doc.sliceString(mark.to + gap, mark.to + gap + 3))) {
            items.push({ kind: 'bullet', from: mark.from, to: mark.to + gap, reveal: [line.from, line.to], width: mark.to + gap - mark.from });
          }
        }
        return;
      }
      if (name === 'HorizontalRule') {
        const line = doc.lineAt(node.from);
        items.push({ kind: 'rule', from: node.from, to: node.to, reveal: [line.from, line.to] });
        return false;
      }
      if (name === 'FencedCode' || name === 'CodeBlock') {
        eachLine(node.from, node.to, 'cm-live-fence');
        return false;
      }
      if (name === 'HTMLBlock') {
        eachLine(node.from, node.to, 'cm-live-html');
        return false;
      }
      if (name === 'Table') {
        eachLine(node.from, node.to, 'cm-live-table');
        return false;
      }
      if (name === 'Image') return false; // the picture line is a figure (block widget) or stays as written
      if (INLINE_BOX.has(name)) {
        const box: [number, number] = [node.from, node.to];
        for (let c = node.node.firstChild; c; c = c.nextSibling) {
          if (MARKS.has(c.name)) items.push({ kind: 'hide', from: c.from, to: c.to, reveal: box });
        }
        if (name === 'InlineCode') {
          const marks = node.node.getChildren('CodeMark');
          if (marks.length >= 2) items.push({ kind: 'mark', from: marks[0].to, to: marks[marks.length - 1].from, cls: 'cm-live-code' });
        }
        return;
      }
      if (name === 'Link') {
        // a link the site draws as a media line is left alone
        if (MEDIA_LINE.test(doc.lineAt(node.from).text)) return false;
        const marks = node.node.getChildren('LinkMark');
        const url = node.node.getChild('URL');
        if (!url || marks.length < 4) return;
        const box: [number, number] = [node.from, node.to];
        // "[" before the words, and "](address "title")" after them
        items.push({ kind: 'hide', from: marks[0].from, to: marks[0].to, reveal: box });
        items.push({ kind: 'hide', from: marks[1].from, to: node.to, reveal: box });
        items.push({ kind: 'mark', from: marks[0].to, to: marks[1].from, cls: 'cm-live-link' });
      }
    },
  });
  return items;
}

/** The ranges of text a given selection leaves hidden: the hide items whose reveal range the selection does not touch. */
export function hiddenRanges(state: EditorState, items: LiveItem[] = liveItems(state)): [number, number][] {
  const sel = state.selection.ranges;
  const out: [number, number][] = [];
  for (const it of items) {
    if (it.kind !== 'hide') continue;
    if (sel.some((r) => r.from <= it.reveal[1] && r.to >= it.reveal[0])) continue;
    out.push([it.from, it.to]);
  }
  return out;
}
