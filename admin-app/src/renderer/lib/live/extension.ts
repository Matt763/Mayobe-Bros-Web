// The live view of the post editor: a CodeMirror extension that draws headings, emphasis, links, lists, quotes, rules,
// pictures with their credit and the site's video, YouTube and PDF lines as they will read, hiding the Markdown marks
// except where the cursor or selection is (the Obsidian Live Preview model). It only DECORATES: the document stays the
// Markdown text, byte for byte. Marks are hidden with replace decorations that are registered as atomic ranges, so the
// arrow keys skip them; nothing is rebuilt while an input method is composing (the text being composed is never touched).
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { EditorState, Facet, StateEffect, StateField, type Range } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { liveItems, type LiveItem } from './marks';
import { parseLine, cardOf, type LineFields } from '../siteblocks';
import { findBlocks, type Block } from '../blocks';

/** What the live view needs from the screen. */
export interface LiveConfig {
  /** This draft's pictures by file name -> data address. */
  media: () => Map<string, string>;
  /** The card's Edit button: the line's range and its fields. */
  edit: (line: { from: number; to: number; text: string }) => void;
}
export const liveConfig = Facet.define<LiveConfig, LiveConfig>({
  combine: (v) => v[0] ?? { media: () => new Map(), edit: () => {} },
});

const SITE = 'https://mayobebros.com';

// ---------- inline decorations (the part that depends on the viewport) ----------

class BulletWidget extends WidgetType {
  constructor(readonly width: number) {
    super();
  }
  eq(o: BulletWidget) {
    return o.width === this.width;
  }
  toDOM() {
    const s = document.createElement('span');
    s.className = `cm-live-bullet cm-live-bw-${Math.min(14, Math.max(2, this.width))}`;
    s.textContent = '•';
    s.setAttribute('aria-hidden', 'true');
    return s;
  }
}
class RuleWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-live-rule';
    s.setAttribute('role', 'separator');
    return s;
  }
}

const hideDeco = Decoration.replace({});
const ruleDeco = Decoration.replace({ widget: new RuleWidget() });

function touches(sel: EditorState['selection'], a: number, b: number): boolean {
  return sel.ranges.some((r) => r.from <= b && r.to >= a);
}

export function buildInline(state: EditorState, ranges: readonly { from: number; to: number }[]): { deco: DecorationSet; atomic: DecorationSet } {
  const decos: Range<Decoration>[] = [];
  const atomic: Range<Decoration>[] = [];
  const seenLine = new Map<number, string>();
  const seen = new Set<string>();
  for (const r of ranges) {
    const items: LiveItem[] = liveItems(state, r.from, r.to);
    for (const it of items) {
      if (it.kind === 'line') {
        const prev = seenLine.get(it.from);
        if (prev === undefined) seenLine.set(it.from, it.cls);
        else if (!prev.split(' ').includes(it.cls)) seenLine.set(it.from, `${prev} ${it.cls}`);
      } else if (it.kind === 'mark') {
        const key = `m${it.from}:${it.to}`;
        if (!seen.has(key)) {
          seen.add(key);
          decos.push(Decoration.mark({ class: it.cls }).range(it.from, it.to));
        }
      } else {
        const key = `${it.kind}${it.from}:${it.to}`;
        if (seen.has(key) || it.to <= it.from) continue;
        seen.add(key);
        if (touches(state.selection, it.reveal[0], it.reveal[1])) continue;
        const d = it.kind === 'hide' ? hideDeco : it.kind === 'rule' ? ruleDeco : Decoration.replace({ widget: new BulletWidget(it.width) });
        decos.push(d.range(it.from, it.to));
        atomic.push(d.range(it.from, it.to));
      }
    }
  }
  for (const [pos, cls] of seenLine) decos.push(Decoration.line({ class: cls }).range(pos));
  // an empty line is the gap between two blocks, not a whole line of text: a shorter line (live.css), so the page keeps a paragraph rhythm
  const lineSeen = new Set<number>();
  for (const r of ranges) {
    for (let pos = r.from; pos <= r.to; ) {
      const line = state.doc.lineAt(pos);
      if (line.length === 0 && !lineSeen.has(line.from)) {
        lineSeen.add(line.from);
        decos.push(Decoration.line({ class: 'cm-live-empty' }).range(line.from));
      }
      pos = line.to + 1;
    }
  }
  return { deco: Decoration.set(decos, true), atomic: Decoration.set(atomic, true) };
}

const inlinePlugin = ViewPlugin.fromClass(
  class {
    deco: DecorationSet;
    atomic: DecorationSet;
    constructor(view: EditorView) {
      ({ deco: this.deco, atomic: this.atomic } = buildInline(view.state, view.visibleRanges));
    }
    update(u: ViewUpdate) {
      if (u.view.composing || u.view.compositionStarted) {
        // an input method is at work: keep what is drawn (moved with the changes), rebuild when it is done
        this.deco = this.deco.map(u.changes);
        this.atomic = this.atomic.map(u.changes);
        return;
      }
      if (u.docChanged || u.selectionSet || u.viewportChanged || syntaxTree(u.state) !== syntaxTree(u.startState)) {
        ({ deco: this.deco, atomic: this.atomic } = buildInline(u.state, u.view.visibleRanges));
      }
    }
  },
  {
    decorations: (v) => v.deco,
    provide: (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.atomic ?? Decoration.none),
  },
);

// ---------- block widgets: cards for video / YouTube / PDF lines, figures for picture + credit ----------

const IMAGE_LINE = /^\s{0,3}!\[([^\]]*)\]\(\s*([^\s)]+)(?:\s+"[^"]*")?\s*\)\s*$/;
const CREDIT_LINE = /^\s{0,3}\*([^*].*)\*\s*$/;

interface Cand {
  kind: 'card' | 'figure' | 'bad';
  from: number;
  to: number;
  fields?: LineFields;
  alt?: string;
  src?: string;
  credit?: string;
}

/** The lines the live view draws itself: one-line blocks and pictures, outside code and carousels. */
export function findCandidates(doc: EditorState['doc']): Cand[] {
  const out: Cand[] = [];
  let fence: string | null = null;
  let carousel = false;
  const n = doc.lines;
  for (let i = 1; i <= n; i++) {
    const line = doc.line(i);
    const t = line.text;
    if (fence !== null) {
      if (t.trim() === fence) fence = null;
      continue;
    }
    if (carousel) {
      if (t.trim() === ':::') carousel = false;
      continue;
    }
    const c0 = t.charCodeAt(0);
    if (c0 === 96 || c0 === 126) {
      const m = /^\s{0,3}(```+|~~~+)/.exec(t);
      if (m) {
        fence = m[1];
        continue;
      }
    }
    if (c0 === 58 /* : */) {
      if (/^\s{0,3}:::carousel\b/.test(t)) {
        carousel = true;
        continue;
      }
      if (/^\s{0,3}::(video|youtube|pdf)\[/.test(t)) {
        const f = parseLine(t);
        out.push(f ? { kind: 'card', from: line.from, to: line.to, fields: f } : { kind: 'bad', from: line.from, to: line.to });
      }
      continue;
    }
    if (c0 === 33 /* ! */ || c0 === 32) {
      const m = IMAGE_LINE.exec(t);
      if (!m) continue;
      const alone = (i === 1 || doc.line(i - 1).text.trim() === '') && (i === n || doc.line(i + 1).text.trim() === '');
      if (!alone) continue;
      let to = line.to;
      let credit: string | undefined;
      // the italic credit line two lines down (a blank line between), when it is a paragraph of its own
      if (i + 2 <= n && doc.line(i + 1).text.trim() === '') {
        const cl = doc.line(i + 2);
        const cm = CREDIT_LINE.exec(cl.text);
        if (cm && (i + 2 === n || doc.line(i + 3).text.trim() === '')) {
          to = cl.to;
          credit = cm[1];
          i += 2;
        }
      }
      out.push({ kind: 'figure', from: line.from, to, alt: m[1], src: m[2], credit });
    }
  }
  return out;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Pressing a card or figure puts the cursor in its source, which shows the source again. */
function revealOnPress(root: HTMLElement, view: EditorView, skip: string) {
  root.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement).closest(skip)) return;
    e.preventDefault();
    const pos = view.posAtDOM(root);
    view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    view.focus();
  });
}

class CardWidget extends WidgetType {
  constructor(readonly text: string, readonly fields: LineFields, readonly from: number, readonly to: number) {
    super();
  }
  eq(o: CardWidget) {
    return o.text === this.text;
  }
  toDOM(view: EditorView) {
    const c = cardOf(this.fields);
    const root = el('div', `cm-live-card cm-live-card-${this.fields.kind}`);
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', `${c.label}: ${c.title}. Press Enter on the line above or use the block menu to edit it.`);
    const kind = el('span', 'cm-live-card-kind', c.label);
    const body = el('span', 'cm-live-card-body');
    body.append(el('span', 'cm-live-card-title', c.title), el('span', 'cm-live-card-file', c.file));
    const chips = el('span', 'cm-live-card-chips');
    for (const ch of c.chips) chips.append(el('span', `cm-live-chip${ch.on ? ' on' : ''}`, ch.on ? ch.name : `no ${ch.name}`));
    const edit = el('button', 'cm-live-edit', 'Edit');
    edit.type = 'button';
    edit.setAttribute('aria-label', `Edit ${c.label.toLowerCase()} block`);
    edit.addEventListener('click', () => {
      const pos = view.posAtDOM(root);
      const line = view.state.doc.lineAt(pos);
      view.state.facet(liveConfig).edit({ from: line.from, to: line.to, text: line.text });
    });
    root.append(kind, body, chips, edit);
    revealOnPress(root, view, '.cm-live-edit');
    return root;
  }
  ignoreEvent() {
    return true;
  }
}

class FigureWidget extends WidgetType {
  constructor(readonly alt: string, readonly src: string, readonly credit: string, readonly url: string) {
    super();
  }
  eq(o: FigureWidget) {
    return o.alt === this.alt && o.src === this.src && o.credit === this.credit && o.url === this.url;
  }
  toDOM(view: EditorView) {
    const root = el('figure', 'cm-live-figure');
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', `Picture: ${this.alt || 'no alt text'}. Press the arrow keys to reach its text.`);
    if (this.url) {
      const img = el('img', 'cm-live-img');
      img.src = this.url;
      img.alt = this.alt;
      img.loading = 'lazy';
      img.decoding = 'async';
      root.append(img);
    } else {
      root.append(el('span', 'cm-live-img-none', this.src.split('/').pop() || this.src));
    }
    const alt = el('p', `cm-live-alt${this.alt.trim() ? '' : ' missing'}`, this.alt.trim() ? `Alt text: ${this.alt}` : 'Alt text is missing.');
    root.append(alt);
    if (this.credit) root.append(el('figcaption', 'cm-live-credit', this.credit));
    revealOnPress(root, view, 'none');
    return root;
  }
  ignoreEvent() {
    return true;
  }
}

function pictureUrl(src: string, media: Map<string, string>): string {
  const name = src.replace(/^\//, '').replace(/^assets\/posts\//, '');
  const m = media.get(name);
  if (m) return m;
  const p = src.replace(/^\//, '');
  return /^assets\/posts\/[a-z0-9-]+\.webp$/.test(p) ? `${SITE}/${p}` : '';
}

function buildBlocks(state: EditorState): DecorationSet {
  const cfg = state.facet(liveConfig);
  const media = cfg.media();
  const decos: Range<Decoration>[] = [];
  for (const c of findCandidates(state.doc)) {
    if (c.kind === 'bad') {
      decos.push(Decoration.mark({ class: 'cm-live-bad', attributes: { title: 'The site cannot read this line.' } }).range(c.from, c.to));
      continue;
    }
    if (touches(state.selection, c.from, c.to)) continue;
    const w = c.kind === 'card' ? new CardWidget(state.doc.sliceString(c.from, c.to), c.fields!, c.from, c.to) : new FigureWidget(c.alt ?? '', c.src ?? '', c.credit ?? '', pictureUrl(c.src ?? '', media));
    decos.push(Decoration.replace({ widget: w, block: true }).range(c.from, c.to));
  }
  return Decoration.set(decos, true);
}

export const blockField = StateField.define<DecorationSet>({
  create: (state) => buildBlocks(state),
  update(value, tr) {
    // pictures can arrive after the text (an upload): the screen sends the effect below to draw again
    if (tr.docChanged || tr.selection || tr.effects.some((e) => e.is(redraw))) return buildBlocks(tr.state);
    return value;
  },
  provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((view) => view.state.field(f))],
});

/** Tells the block widgets to be drawn again (the draft's pictures changed). */
export const redraw = StateEffect.define<null>();

/** The live view's extensions. */
export function liveExtensions(cfg: LiveConfig) {
  return [liveConfig.of(cfg), inlinePlugin, blockField, EditorView.contentAttributes.of({ class: 'cm-live-on' })];
}

const blockCache = new WeakMap<object, Block[]>();
/** The blocks of the text (lib/blocks.ts), kept for as long as the text object lives. */
export function blocksOf(state: EditorState): Block[] {
  let b = blockCache.get(state.doc);
  if (!b) {
    b = findBlocks(state.doc.toString());
    blockCache.set(state.doc, b);
  }
  return b;
}

/** The block holding a position, or null between blocks. */
export function blockOf(state: EditorState, pos: number): Block | null {
  return blocksOf(state).find((b) => pos >= b.from && pos <= b.to) ?? null;
}
