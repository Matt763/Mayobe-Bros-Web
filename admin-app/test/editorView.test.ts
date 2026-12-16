import { describe, it, expect } from 'vitest';
import { loadEditorView, saveEditorView, EDITOR_VIEW_KEY } from '../src/renderer/lib/editorView';

function fake(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as unknown as Storage;
}

describe('the Live / Source choice', () => {
  it('Live is the default; Source is remembered', () => {
    const s = fake();
    expect(loadEditorView(s)).toBe(true);
    expect(loadEditorView(undefined)).toBe(true);
    saveEditorView(s, false);
    expect(s.getItem(EDITOR_VIEW_KEY)).toBe('source');
    expect(loadEditorView(s)).toBe(false);
    saveEditorView(s, true);
    expect(loadEditorView(s)).toBe(true);
  });

  it('a blocked store never throws', () => {
    const bad = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } } as unknown as Storage;
    expect(loadEditorView(bad)).toBe(true);
    expect(() => saveEditorView(bad, false)).not.toThrow();
  });
});
