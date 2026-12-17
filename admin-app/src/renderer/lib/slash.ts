// The slash menu's data and rules (pure): the items come from the toolbar's own TOOLS, so the menu can only offer what the
// site can render. "/" at the start of an empty line opens it; Ctrl+/ opens it anywhere.
import type { IconName } from '../ui/icons';
import { TOOLS, type ToolKind } from './toolbar';

export type SlashKind = Exclude<ToolKind, 'bold' | 'italic' | 'strike' | 'link' | 'code'> | 'codeblock';

export interface SlashItem {
  id: string;
  kind: SlashKind;
  label: string;
  icon: IconName;
  group: 'Text' | 'Media' | 'Data';
  /** Other words that find it. */
  words: string;
}

const tool = (k: ToolKind) => TOOLS.find((t) => t.kind === k)!;
const from = (kind: Exclude<SlashKind, 'codeblock'>, group: SlashItem['group'], words: string): SlashItem => ({ id: kind, kind, label: tool(kind).label, icon: tool(kind).icon, group, words });

export const SLASH_ITEMS: readonly SlashItem[] = Object.freeze([
  from('p', 'Text', 'text plain normal'),
  from('h2', 'Text', 'heading title section h2'),
  from('h3', 'Text', 'heading subtitle subsection h3'),
  from('ul', 'Text', 'bullets list unordered'),
  from('ol', 'Text', 'numbers list ordered'),
  from('quote', 'Text', 'blockquote citation'),
  from('hr', 'Text', 'rule line separator'),
  { id: 'codeblock', kind: 'codeblock', label: 'Monospace block', icon: 'code-xml', group: 'Text', words: 'fence preformatted' },
  from('picture', 'Media', 'image photo figure'),
  from('video', 'Media', 'movie clip file'),
  from('youtube', 'Media', 'embed video link'),
  from('pdf', 'Media', 'document download file'),
  from('table', 'Data', 'grid rows columns'),
  from('carousel', 'Data', 'tables slides set groups'),
]);

/** The text after the slash when the line is just a slash and what was typed after it, with the cursor at its end. */
export function slashQuery(lineText: string, column: number): string | null {
  if (column !== lineText.length) return null;
  const m = /^\/(\S{0,30})$/.exec(lineText);
  return m ? m[1] : null;
}

/** The items that match what was typed: names that start with it first, then other words, then anywhere; with nothing
 * typed, the recently used ones first. */
export function filterSlash(query: string, recent: readonly string[] = [], items: readonly SlashItem[] = SLASH_ITEMS): SlashItem[] {
  const q = query.trim().toLowerCase();
  const rank = (i: SlashItem) => {
    const r = recent.indexOf(i.id);
    return r === -1 ? 1000 : r;
  };
  const scored = items
    .map((it, n) => {
      const label = it.label.toLowerCase();
      const words = it.words.split(' ');
      let s = -1;
      if (!q) s = 0;
      else if (label.startsWith(q)) s = 0;
      else if (label.split(' ').some((w) => w.startsWith(q))) s = 1;
      else if (words.some((w) => w.startsWith(q))) s = 2;
      else if (label.includes(q) || it.words.includes(q)) s = 3;
      return { it, n, s };
    })
    .filter((x) => x.s >= 0);
  scored.sort((a, b) => a.s - b.s || (q ? 0 : rank(a.it) - rank(b.it)) || a.n - b.n);
  return scored.map((x) => x.it);
}

export const SLASH_RECENT_KEY = 'mb-admin-slash-recent';

export function loadRecent(storage: Pick<Storage, 'getItem'> | undefined): string[] {
  try {
    const v = JSON.parse(storage?.getItem(SLASH_RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && SLASH_ITEMS.some((i) => i.id === x)).slice(0, 5) : [];
  } catch {
    return [];
  }
}

export function pushRecent(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined, id: string): string[] {
  const next = [id, ...loadRecent(storage).filter((x) => x !== id)].slice(0, 5);
  try {
    storage?.setItem(SLASH_RECENT_KEY, JSON.stringify(next));
  } catch {
    /* a full or blocked store: the order is simply not remembered */
  }
  return next;
}

export const NO_MATCH = 'No match. Press Esc to type the slash.';

/** A fenced code block on an empty line: the cursor inside it. */
export function codeBlockEdit(lineFrom: number, lineTo: number): { from: number; to: number; insert: string; anchor: number; head: number } {
  return { from: lineFrom, to: lineTo, insert: '```\n\n```', anchor: lineFrom + 4, head: lineFrom + 4 };
}
