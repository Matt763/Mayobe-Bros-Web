import { describe, it, expect } from 'vitest';
import { SLASH_ITEMS, slashQuery, filterSlash, loadRecent, pushRecent, codeBlockEdit, NO_MATCH } from '../src/renderer/lib/slash';
import { TOOLS } from '../src/renderer/lib/toolbar';

describe('slash menu data', () => {
  it('offers only what the toolbar can write, grouped Text, Media, Data; no formatting size or colour', () => {
    const kinds = SLASH_ITEMS.map((i) => i.kind);
    for (const k of kinds) expect(k === 'codeblock' || TOOLS.some((t) => t.kind === k), k).toBe(true);
    expect(new Set(SLASH_ITEMS.map((i) => i.group))).toEqual(new Set(['Text', 'Media', 'Data']));
    for (const i of SLASH_ITEMS) expect(i.label).not.toMatch(/font|size|colou?r|align/i);
    expect(NO_MATCH).toBe('No match. Press Esc to type the slash.');
  });
  it('a slash opens it only as the whole line, with the cursor at the end', () => {
    expect(slashQuery('/', 1)).toBe('');
    expect(slashQuery('/head', 5)).toBe('head');
    expect(slashQuery('/head', 3)).toBeNull();
    expect(slashQuery('a /', 3)).toBeNull();
    expect(slashQuery('/two words', 10)).toBeNull();
    expect(slashQuery('//', 2)).toBe('/');
  });
  it('filters as you type: names first, other words next; recent first when nothing is typed', () => {
    expect(filterSlash('head').map((i) => i.id)).toEqual(['h2', 'h3']);
    expect(filterSlash('tab').map((i) => i.id)[0]).toBe('table');
    expect(filterSlash('bullets').map((i) => i.id)).toEqual(['ul']);
    expect(filterSlash('zzzz')).toEqual([]);
    expect(filterSlash('', ['youtube', 'pdf']).slice(0, 2).map((i) => i.id)).toEqual(['youtube', 'pdf']);
    expect(filterSlash('').length).toBe(SLASH_ITEMS.length);
  });
  it('remembers the last five used, newest first, and ignores junk in the store', () => {
    const mem: Record<string, string> = {};
    const st = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => void (mem[k] = v) };
    for (const id of ['h2', 'pdf', 'table', 'quote', 'ul', 'ol', 'h2']) pushRecent(st, id);
    expect(loadRecent(st)).toEqual(['h2', 'ol', 'ul', 'quote', 'table']);
    mem['mb-admin-slash-recent'] = '{bad';
    expect(loadRecent(st)).toEqual([]);
    mem['mb-admin-slash-recent'] = JSON.stringify(['nope', 'h3', 5]);
    expect(loadRecent(st)).toEqual(['h3']);
  });
  it('a code block goes on the empty line with the cursor inside', () => {
    const e = codeBlockEdit(10, 10);
    expect(e.insert).toBe('```\n\n```');
    expect(e.insert.slice(e.anchor - 10, e.anchor - 10)).toBe('');
    expect(e.insert[e.anchor - 10 - 1]).toBe('\n');
  });
});
