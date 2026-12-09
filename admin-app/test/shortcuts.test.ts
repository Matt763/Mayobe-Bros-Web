import { describe, it, expect } from 'vitest';
import { SHORTCUTS, matchShortcut, editorShortcutKeymap, shortcutHint, type KeyLike } from '../src/renderer/lib/shortcuts';
import { shortcutLine, TOOLS } from '../src/renderer/lib/toolbar';

const key = (k: Partial<KeyLike>): KeyLike => ({ key: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: null, ...k });
const field = (tag: string, editable = false) => ({ tagName: tag, isContentEditable: editable });

describe('SHORTCUTS: one table for the handlers, the help screen and the hint line', () => {
  it('holds exactly the spec list plus Ctrl+Shift+K (the palette inside the text) and Ctrl+Shift+L (link to a post)', () => {
    expect(SHORTCUTS.map((s) => s.keys)).toEqual(['Ctrl+K', 'Ctrl+Shift+K', 'Ctrl+S', 'Ctrl+Enter', 'Ctrl+Shift+P', 'Ctrl+\\', 'Ctrl+Shift+L', 'F11', '?']);
    expect(SHORTCUTS.find((s) => s.keys === 'Ctrl+Shift+K')).toMatchObject({ id: 'palette', where: 'everywhere' });
    expect(SHORTCUTS.find((s) => s.keys === 'Ctrl+Shift+K')?.note).toMatch(/inside the text/i);
    for (const id of ['save', 'publish', 'preview', 'panel', 'link', 'focus']) expect(SHORTCUTS.find((s) => s.id === id)?.where, id).toBe('editor');
    for (const id of ['palette', 'help']) expect(SHORTCUTS.find((s) => s.id === id)?.where, id).toBe('everywhere');
  });

  it("the editor's hint line and tooltips read from it (never typed twice)", () => {
    const line = shortcutLine();
    // inside the text Ctrl+K is the link, so the line names the palette's other keys
    for (const s of SHORTCUTS.filter((x) => ['save', 'panel'].includes(x.id) || x.keys === 'Ctrl+Shift+K')) expect(line).toContain(`${s.keys} ${s.label}`);
    expect(shortcutHint('panel')).toBe('Ctrl+\\');
    expect(shortcutHint('palette')).toBe('Ctrl+K');
    expect(shortcutHint('focus')).toBe('F11');
  });

  it('no shortcut of the table takes a key a formatting tool already has (Ctrl+K stays the link inside the text)', () => {
    const tools = new Set(TOOLS.filter((t) => t.keyHint).map((t) => t.keyHint));
    for (const s of SHORTCUTS) if (s.keys !== 'Ctrl+K') expect(tools.has(s.keys), s.keys).toBe(false);
  });
});

describe('matchShortcut', () => {
  it('Ctrl+K anywhere gives the palette, also in a field; Ctrl+Shift+K too', () => {
    expect(matchShortcut(key({ key: 'k', ctrlKey: true }), 'everywhere')).toBe('palette');
    expect(matchShortcut(key({ key: 'k', ctrlKey: true, target: field('INPUT') }), 'everywhere')).toBe('palette');
    expect(matchShortcut(key({ key: 'K', ctrlKey: true, shiftKey: true }), 'everywhere')).toBe('palette');
    expect(matchShortcut(key({ key: 'k', metaKey: true }), 'everywhere')).toBe('palette');
  });

  it('? inside a field gives null; outside one it lists the shortcuts', () => {
    expect(matchShortcut(key({ key: '?', shiftKey: true, target: field('INPUT') }), 'everywhere')).toBeNull();
    expect(matchShortcut(key({ key: '?', shiftKey: true, target: field('TEXTAREA') }), 'everywhere')).toBeNull();
    expect(matchShortcut(key({ key: '?', shiftKey: true, target: field('DIV', true) }), 'everywhere')).toBeNull();
    expect(matchShortcut(key({ key: '?', shiftKey: true, target: field('BUTTON') }), 'everywhere')).toBe('help');
    expect(matchShortcut(key({ key: '?', shiftKey: true }), 'everywhere')).toBe('help');
  });

  it('editor shortcuts only in the editor; the everywhere ones there too', () => {
    expect(matchShortcut(key({ key: 's', ctrlKey: true }), 'everywhere')).toBeNull();
    expect(matchShortcut(key({ key: 's', ctrlKey: true }), 'editor')).toBe('save');
    expect(matchShortcut(key({ key: 'Enter', ctrlKey: true }), 'editor')).toBe('publish');
    expect(matchShortcut(key({ key: 'P', ctrlKey: true, shiftKey: true }), 'editor')).toBe('preview');
    expect(matchShortcut(key({ key: '\\', ctrlKey: true }), 'editor')).toBe('panel');
    expect(matchShortcut(key({ key: 'F11' }), 'editor')).toBe('focus');
    expect(matchShortcut(key({ key: 'L', ctrlKey: true, shiftKey: true }), 'editor')).toBe('link');
    expect(matchShortcut(key({ key: 'L', ctrlKey: true, shiftKey: true }), 'everywhere')).toBeNull();
    expect(matchShortcut(key({ key: 'l', ctrlKey: true }), 'editor')).toBeNull();
    expect(matchShortcut(key({ key: 'k', ctrlKey: true }), 'editor')).toBe('palette');
  });

  it('extra keys held do not match (Ctrl+Alt+S, Ctrl+Shift+S, Ctrl+P alone)', () => {
    expect(matchShortcut(key({ key: 's', ctrlKey: true, altKey: true }), 'editor')).toBeNull();
    expect(matchShortcut(key({ key: 'S', ctrlKey: true, shiftKey: true }), 'editor')).toBeNull();
    expect(matchShortcut(key({ key: 'p', ctrlKey: true }), 'editor')).toBeNull();
    expect(matchShortcut(key({ key: 'k' }), 'everywhere')).toBeNull();
  });
});

describe('editorShortcutKeymap: the same table inside CodeMirror', () => {
  it('binds every editor shortcut and Ctrl+Shift+K, never Ctrl+K (the link) and never ?; each is handled there', () => {
    const seen: string[] = [];
    const km = editorShortcutKeymap((id) => (seen.push(id), true));
    const keys = km.map((b) => b.key);
    expect(keys).toEqual(expect.arrayContaining(['Shift-Mod-k', 'Mod-s', 'Mod-Enter', 'Shift-Mod-p', 'Mod-\\', 'Shift-Mod-l', 'F11']));
    expect(keys).not.toContain('Mod-k');
    expect(keys.some((k) => k.includes('?'))).toBe(false);
    for (const b of km) {
      expect(b.preventDefault).toBe(true);
      expect(b.stopPropagation).toBe(true);
      b.run(null);
    }
    expect(seen).toEqual(expect.arrayContaining(['palette', 'save', 'publish', 'preview', 'panel', 'link', 'focus']));
  });
});
