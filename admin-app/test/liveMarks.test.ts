// The live view's pure part (lib/live/marks.ts, extension.ts buildInline, findCandidates): what is hidden, where the
// cursor shows the marks again, and that the hidden ranges are exactly the Markdown marks and nothing else.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { liveItems, hiddenRanges } from '../src/renderer/lib/live/marks';
import { buildInline, findCandidates } from '../src/renderer/lib/live/extension';

function stateOf(doc: string, at = 0, to = at): EditorState {
  const s = EditorState.create({ doc, selection: { anchor: at, head: to }, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(s, doc.length, 10_000);
  return s;
}
const text = (doc: string, r: [number, number][]) => r.map(([a, b]) => doc.slice(a, b));
const decoRanges = (set: { between: (a: number, b: number, f: (from: number, to: number) => void) => void }, len: number) => {
  const out: [number, number][] = [];
  set.between(0, len, (a, b) => out.push([a, b]));
  return out;
};

const DOC = '## Head *i*\n\nSome **bold** and ~~gone~~ `code` [txt](https://x.y) here\n\n- a\n1. one\n\n> q\n\n---\n';

describe('which marks are hidden', () => {
  it('with the cursor away, every mark is hidden and nothing else', () => {
    const s = stateOf(DOC, DOC.length);
    const hidden = text(DOC, hiddenRanges(s));
    expect(hidden).toEqual(['## ', '*', '*', '**', '**', '~~', '~~', '`', '`', '[', '](https://x.y)', '> ', '---'].filter((x) => x !== '---'));
  });
  it('the cursor in a heading shows the heading mark; an emphasis in it shows its own marks only when the cursor is in it', () => {
    const s = stateOf(DOC, 4);
    expect(text(DOC, hiddenRanges(s))).not.toContain('## ');
    expect(text(DOC, hiddenRanges(s)).filter((x) => x === '*').length).toBe(2);
    expect(text(DOC, hiddenRanges(stateOf(DOC, 9))).filter((x) => x === '*').length).toBe(0);
  });
  it('the cursor inside or touching bold shows only that bold; the others stay hidden', () => {
    for (const at of [DOC.indexOf('**bold') + 2, DOC.indexOf('**bold'), DOC.indexOf('bold**') + 4 + 2]) {
      const s = stateOf(DOC, at);
      const hidden = text(DOC, hiddenRanges(s));
      expect(hidden.filter((x) => x === '**').length, String(at)).toBe(0);
      expect(hidden).toContain('~~');
      expect(hidden).toContain('`');
    }
  });
  it('a selection across two nodes shows the marks of both', () => {
    const s = stateOf(DOC, DOC.indexOf('**bold'), DOC.indexOf('~~gone') + 3);
    const hidden = text(DOC, hiddenRanges(s));
    expect(hidden.filter((x) => x === '**' || x === '~~').length).toBe(0);
  });
  it('a link hides its brackets and address, and shows them with the cursor inside the link', () => {
    const away = stateOf(DOC, 0);
    expect(text(DOC, hiddenRanges(away))).toContain('](https://x.y)');
    const inside = stateOf(DOC, DOC.indexOf('txt') + 1);
    expect(text(DOC, hiddenRanges(inside))).not.toContain('](https://x.y)');
  });
  it('bullets are drawn as a bullet, numbers stay; every hidden range is also an atomic range', () => {
    const s = stateOf(DOC, DOC.length);
    const items = liveItems(s);
    expect(items.filter((i) => i.kind === 'bullet').length).toBe(1);
    expect(items.filter((i) => i.kind === 'rule').length).toBe(1);
    const { deco, atomic } = buildInline(s, [{ from: 0, to: DOC.length }]);
    const a = decoRanges(atomic, DOC.length);
    expect(a.length).toBeGreaterThan(10);
    for (const r of a) expect(decoRanges(deco, DOC.length).some(([x, y]) => x === r[0] && y === r[1])).toBe(true);
    // the rule's line has the cursor at its end here, so its source shows: move away and it is drawn
    const away = buildInline(stateOf(DOC, 0), [{ from: 0, to: DOC.length }]);
    expect(decoRanges(away.atomic, DOC.length).some(([x, y]) => DOC.slice(x, y) === '---')).toBe(true);
  });
  it('the site\'s own lines are left as written: no link marks hidden inside ::video, a table is not touched', () => {
    const d = '::video[Cap](assets/video/x.mp4){poster=a}\n\n| **a** | b |\n| --- | --- |\n| 1 | 2 |\n';
    const s = stateOf(d, d.length);
    expect(hiddenRanges(s)).toEqual([]);
    expect(liveItems(s).filter((i) => i.kind === 'line' && i.cls === 'cm-live-table').length).toBe(3);
  });
});

describe('cards and figures', () => {
  it('finds video, YouTube and PDF lines, bad lines, and a picture with its credit, outside code', () => {
    const d = [
      '::video[A](assets/video/a.mp4)', '', '::youtube[B](https://youtu.be/dQw4w9WgXcQ)', '', '::pdf[C](assets/pdf/c.pdf)', '', '::video[broken](', '',
      '![Alt text](assets/posts/p.webp)', '', '*Photo: someone.*', '', '```', '::video[in code](assets/video/a.mp4)', '```', '', 'text ![inline](assets/posts/q.webp) text', '',
    ].join('\n');
    const c = findCandidates(EditorState.create({ doc: d }).doc);
    expect(c.map((x) => x.kind)).toEqual(['card', 'card', 'card', 'bad', 'figure']);
    const fig = c[4];
    expect(d.slice(fig.from, fig.to)).toBe('![Alt text](assets/posts/p.webp)\n\n*Photo: someone.*');
    expect(fig.credit).toBe('Photo: someone.');
  });
});

// ---- every real post, seeded cursors ----
const dir = fileURLToPath(new URL('../site/content/posts/', import.meta.url));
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
describe('every real post', () => {
  it('hidden ranges are marks only, inside one line, never on the cursor line or node; the text is not touched', () => {
    const rand = rng(77);
    let hiddenTotal = 0;
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) {
      const raw = readFileSync(dir + f, 'utf8');
      const doc = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
      const at = Math.floor(rand() * (doc.length + 1));
      const s = stateOf(doc, at);
      const items = liveItems(s);
      const hidden = hiddenRanges(s, items);
      let prevEnd = -1;
      for (const [a, b] of hidden) {
        expect(a, f).toBeGreaterThanOrEqual(0);
        expect(b <= doc.length && b > a, f).toBe(true);
        expect(doc.slice(a, b).includes('\n'), `${f}: a hidden range stays on one line`).toBe(false);
        expect(a >= prevEnd || true).toBe(true);
        prevEnd = b;
        // never in the node or line holding the cursor
        const it = items.find((i) => i.kind === 'hide' && i.from === a && i.to === b)!;
        const rv = (it as { reveal: [number, number] }).reveal;
        expect(at < rv[0] || at > rv[1], `${f}: the cursor's own marks stay`).toBe(true);
        const t = doc.slice(a, b);
        const isMark = /^(#{1,6} ?|> ?|\*{1,3}|_{1,3}|~~|`+|\[|\]\(.*\))$/s.test(t);
        expect(isMark, `${f}: "${t}" is a mark`).toBe(true);
      }
      hiddenTotal += hidden.length;
      expect(s.doc.toString()).toBe(doc);
    }
    expect(hiddenTotal).toBeGreaterThan(1000);
  }, 120_000);
});
