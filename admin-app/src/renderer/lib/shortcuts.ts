// The app's keyboard shortcuts (spec 5.8): ONE table, read by the handlers (Shell for the app-wide ones, the editor
// window handler and its CodeMirror keymap for the editor ones), the help dialog (ui/ShortcutsHelp.svelte), the
// buttons' tooltips and the line under the toolbar (lib/toolbar.ts shortcutLine). Pure, so it is unit tested.
//
// Ruling (Task 4 review): inside the editor's text Ctrl+K stays "insert a link" (CodeMirror handles it and marks it
// handled); there the palette is Ctrl+Shift+K. CodeMirror's own Ctrl+Shift+K (delete line) and Ctrl+Enter (blank line)
// give way to the palette and to Publish; its Ctrl+Shift+L (select all matches) gives way to "Link to a post".

export type ShortcutId = 'palette' | 'save' | 'publish' | 'preview' | 'panel' | 'link' | 'focus' | 'help';

export interface Shortcut {
  id: ShortcutId;
  /** How the keys read (help dialog, tooltips). */
  keys: string;
  /** What it does, in a sentence (help dialog). */
  action: string;
  /** The short name used in the toolbar's hint line. */
  label: string;
  where: 'everywhere' | 'editor';
  /** When it applies only somewhere. */
  note?: string;
  /** The CodeMirror key name, for the shortcuts the text must hand over (never Ctrl+K: the link). */
  cm?: string;
}

export const SHORTCUTS: readonly Shortcut[] = Object.freeze([
  { id: 'palette', keys: 'Ctrl+K', action: 'Open the command palette', label: 'command palette', where: 'everywhere', note: 'Outside the text' },
  { id: 'palette', keys: 'Ctrl+Shift+K', action: 'Open the command palette', label: 'command palette', where: 'everywhere', note: 'Inside the text, where Ctrl+K adds a link', cm: 'Shift-Mod-k' },
  { id: 'save', keys: 'Ctrl+S', action: 'Save the draft now', label: 'save', where: 'editor', cm: 'Mod-s' },
  { id: 'publish', keys: 'Ctrl+Enter', action: 'Open Publish (or Send for review)', label: 'publish', where: 'editor', cm: 'Mod-Enter' },
  { id: 'preview', keys: 'Ctrl+Shift+P', action: 'Preview on or off', label: 'preview', where: 'editor', cm: 'Shift-Mod-p' },
  { id: 'panel', keys: 'Ctrl+\\', action: 'Hide or show the side panel', label: 'panel', where: 'editor', cm: 'Mod-\\' },
  // Plan 1b Task 8: CodeMirror's own Ctrl+Shift+L (select every match of the selection) gives way to it
  { id: 'link', keys: 'Ctrl+Shift+L', action: 'Link to a published post', label: 'link to a post', where: 'editor', cm: 'Shift-Mod-l' },
  { id: 'focus', keys: 'F11', action: 'Focus mode: only the text (Esc leaves)', label: 'focus mode', where: 'editor', cm: 'F11' },
  { id: 'help', keys: '?', action: 'List these shortcuts', label: 'all shortcuts', where: 'everywhere', note: 'Outside text fields' },
]);

/** The keys of a shortcut, as a tooltip shows them (its first entry). */
export function shortcutHint(id: ShortcutId): string {
  return SHORTCUTS.find((s) => s.id === id)?.keys ?? '';
}

/** The parts of a KeyboardEvent read here (a test passes a plain object). */
export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  target: EventTarget | { tagName?: string; isContentEditable?: boolean } | null;
}

/** Whether the key went to a place that takes typed text (an input, a text area, a select, CodeMirror). */
export function typingIn(target: KeyLike['target']): boolean {
  const t = target as { tagName?: string; isContentEditable?: boolean } | null;
  if (!t || typeof t.tagName !== 'string') return false;
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable === true;
}

function parse(keys: string): { mod: boolean; shift: boolean; key: string } {
  const parts = keys.split('+');
  // "Ctrl+\" splits into ["Ctrl", "\"]; "?" stays itself
  const key = parts[parts.length - 1];
  return { mod: parts.includes('Ctrl'), shift: parts.includes('Shift'), key };
}

/** The shortcut this key press is, for a handler that owns `where` ('everywhere': the app; 'editor': the editor, which
 * also sees the app-wide ones). `?` never counts while typing in a field. */
export function matchShortcut(e: KeyLike, where: 'everywhere' | 'editor'): ShortcutId | null {
  const mod = e.ctrlKey || e.metaKey;
  for (const s of SHORTCUTS) {
    if (s.where !== 'everywhere' && s.where !== where) continue;
    if (s.keys === '?') {
      if (e.key === '?' && !mod && !e.altKey && !typingIn(e.target)) return s.id;
      continue;
    }
    const p = parse(s.keys);
    if (mod !== p.mod || e.shiftKey !== p.shift || e.altKey) continue;
    if (e.key.toLowerCase() === p.key.toLowerCase()) return s.id;
  }
  return null;
}

/** The same shortcuts inside CodeMirror's text, ahead of its own keymap: each is handled there and goes no further. */
export function editorShortcutKeymap(run: (id: ShortcutId) => boolean): { key: string; run: (v: unknown) => boolean; preventDefault: true; stopPropagation: true }[] {
  return SHORTCUTS.filter((s) => s.cm).map((s) => ({ key: s.cm!, run: () => run(s.id), preventDefault: true, stopPropagation: true }));
}
