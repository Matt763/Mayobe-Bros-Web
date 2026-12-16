// The toolbar inserts the site's own syntax at the cursor, and the site's Markdown code reads it back.
import { describe, it, expect } from 'vitest';
import { markdown } from '@site/markdown.mjs';
import { toolEdit, TOOLS, COMMANDS, toolKeymap, shortcutLine, fitCount, type ToolKind } from '../src/renderer/lib/toolbar';
import { SHORTCUTS } from '../src/renderer/lib/shortcuts';

const apply = (doc: string, e: ReturnType<typeof toolEdit>) => doc.slice(0, e.from) + e.insert + doc.slice(e.to);

describe('toolbar', () => {
  it('every button has a name and an icon; the text formats have shortcuts; nothing the site cannot render', () => {
    expect(TOOLS.map((t) => t.kind)).toEqual([
      'p', 'h2', 'h3', 'bold', 'italic', 'strike', 'ul', 'ol', 'quote', 'link', 'picture', 'video', 'youtube', 'pdf', 'table', 'carousel', 'code', 'hr',
    ]);
    for (const t of TOOLS) {
      expect(t.label.length).toBeGreaterThan(2);
      expect(t.icon, t.kind).toBeTruthy();
    }
    expect(TOOLS.filter((t) => t.key).map((t) => t.kind)).toEqual(['p', 'h2', 'h3', 'bold', 'italic', 'strike', 'ul', 'ol', 'quote', 'link', 'code']);
    expect(new Set(TOOLS.filter((t) => t.key).map((t) => t.key)).size).toBe(11); // no shortcut twice
    for (const t of TOOLS) expect(t.label, t.kind).not.toMatch(/font|size|colou?r|align/i);
    expect(COMMANDS.map((c) => c.id)).toEqual(['undo', 'redo', 'find', 'focus']);
  });

  it('bold, italic, strikethrough and code wrap the selection, which stays inside', () => {
    const e = toolEdit('bold', 'a b', 0, 3);
    const out = apply('a b', e);
    expect(out).toBe('**a b**');
    expect(out.slice(e.anchor, e.head)).toBe('a b');
    expect(apply('say hi now', toolEdit('italic', 'say hi now', 4, 6))).toBe('say *hi* now');
    expect(apply('say hi now', toolEdit('strike', 'say hi now', 4, 6))).toBe('say ~~hi~~ now');
    expect(apply('run npm now', toolEdit('code', 'run npm now', 4, 7))).toBe('run `npm` now');
    // run again on the same words: the marks come off
    expect(apply('**a b**', toolEdit('bold', '**a b**', 2, 5))).toBe('a b');
    expect(apply('say *hi* now', toolEdit('italic', 'say *hi* now', 5, 7))).toBe('say hi now');
    // italic inside bold is added, not mistaken for the bold marks
    expect(apply('**hi**', toolEdit('italic', '**hi**', 2, 4))).toBe('***hi***');
    // nothing selected: a placeholder word, selected
    const empty = toolEdit('bold', '', 0, 0);
    expect(apply('', empty).slice(empty.anchor, empty.head)).toBe('bold text');
    expect(markdown(apply('', empty))).toMatch(/<strong>bold text<\/strong>/);
  });

  it('code on several lines is a fenced block', () => {
    const doc = 'one\ntwo';
    const out = apply(doc, toolEdit('code', doc, 0, doc.length));
    expect(out).toBe('```\none\ntwo\n```\n');
    expect(markdown(out)).toMatch(/<pre/);
  });

  it('bulleted list, numbered list and quote prefix every line, and come off when every line has them', () => {
    const doc = 'first\nsecond';
    const ul = apply(doc, toolEdit('ul', doc, 0, doc.length));
    expect(ul).toBe('- first\n- second');
    expect(apply(ul, toolEdit('ul', ul, 0, ul.length))).toBe(doc);
    const ol = apply(doc, toolEdit('ol', doc, 0, doc.length));
    expect(ol).toBe('1. first\n2. second');
    expect(apply(ol, toolEdit('ol', ol, 0, ol.length))).toBe(doc);
    const q = apply(doc, toolEdit('quote', doc, 2, 9));
    expect(q).toBe('> first\n> second');
    expect(apply(q, toolEdit('quote', q, 0, q.length))).toBe(doc);
    // a bulleted list turned into a numbered one loses its bullets
    expect(apply(ul, toolEdit('ol', ul, 0, ul.length))).toBe('1. first\n2. second');
    // an empty line gets the mark and the cursor after it
    const e = toolEdit('ul', 'a\n\n', 3, 3);
    expect(apply('a\n\n', e)).toBe('a\n\n- ');
    expect([e.anchor, e.head]).toEqual([5, 5]);
  });

  it('divider and paragraph', () => {
    const hr = toolEdit('hr', '', 0, 0);
    expect(hr.insert).toBe('\n\n---\n\n');
    expect(apply('', hr).trim()).toBe('---');
    expect(markdown(apply('Before', toolEdit('hr', 'Before', 6, 6)))).toMatch(/<hr/);
    expect(apply('## Title', toolEdit('p', '## Title', 4, 4))).toBe('Title');
    expect(apply('Plain', toolEdit('p', 'Plain', 2, 2))).toBe('Plain');
  });

  it('a heading takes the whole line; an empty line gets the mark and the cursor after it', () => {
    const doc = 'Intro\nMy part\nEnd';
    const e = toolEdit('h2', doc, 8, 8);
    expect(apply(doc, e)).toBe('Intro\n## My part\nEnd');
    expect([e.anchor, e.head]).toEqual([16, 16]); // the end of the heading, nothing selected
    expect(apply('### Old', toolEdit('h2', '### Old', 3, 3))).toBe('## Old');
    const empty = toolEdit('h3', 'a\n\n', 3, 3);
    expect(apply('a\n\n', empty)).toBe('a\n\n### ');
    expect([empty.anchor, empty.head]).toEqual([7, 7]);
  });

  it('a link wraps the selection and selects the address', () => {
    const doc = 'Read the guide now';
    const e = toolEdit('link', doc, 9, 14);
    const out = apply(doc, e);
    expect(out).toBe('Read the [guide](https://) now');
    expect(out.slice(e.anchor, e.head)).toBe('https://');
  });

  it('blocks stand on their own lines and the site reads them', () => {
    const cases: [ToolKind, RegExp][] = [
      ['picture', /<img[^>]+src="assets\/posts\/picture-name\.webp"/],
      ['table', /<table/],
      ['video', /class="video-figure/],
      // the placeholder id is not a real one: the preview says so until the writer pastes the address
      ['youtube', /video link not understood: https:\/\/youtu\.be\/VIDEOID/],
      ['pdf', /class="pdf-card"/],
      ['carousel', /carousel/],
    ];
    for (const [kind, re] of cases) {
      const doc = 'Before text';
      const e = toolEdit(kind, doc, doc.length, doc.length);
      const out = apply(doc, e);
      expect(out.startsWith('Before text\n\n'), kind).toBe(true);
      expect(markdown(out), kind).toMatch(re);
      expect(e.head).toBeGreaterThan(e.anchor);
    }
  });

  it('inserts exactly the documented lines', () => {
    expect(toolEdit('youtube', '', 0, 0).insert).toBe('::youtube[Caption](https://youtu.be/VIDEOID){poster=assets/posts/clip.webp}\n');
    expect(toolEdit('carousel', '', 0, 0).insert).toBe(':::carousel[Name of the set]\n#### Group title\n\n| Column | Column |\n| --- | --- |\n| Text | Text |\n:::\n');
  });
});

describe('fitCount', () => {
  it('shows everything when it fits, otherwise leaves room for the More button', () => {
    expect(fitCount([40, 40, 40], 200, 44)).toBe(3);
    expect(fitCount([40, 40, 40], 120, 44)).toBe(3);
    expect(fitCount([40, 40, 40], 119, 44)).toBe(1);
    expect(fitCount([40, 40, 40], 90, 44)).toBe(1);
    expect(fitCount([40, 40, 40], 30, 44)).toBe(0);
    expect(fitCount([], 0, 44)).toBe(0);
  });
});

describe('shortcuts', () => {
  it('a tool shortcut in the text is handled there and goes no further (Ctrl+K is the link here, the palette elsewhere)', () => {
    const ran: string[] = [];
    const keys = toolKeymap((k) => { ran.push(k); return true; });
    expect(keys.map((b) => b.key)).toEqual(TOOLS.filter((t) => t.key).map((t) => t.key));
    for (const b of keys) {
      expect(b.preventDefault, b.key).toBe(true);
      expect(b.stopPropagation, b.key).toBe(true);
    }
    keys.find((b) => b.key === 'Mod-k')!.run!({} as never);
    expect(ran).toEqual(['link']);
  });

  it('the shortcut line under the toolbar is made from the shortcut tables, never typed by hand', () => {
    const line = shortcutLine();
    expect(line.startsWith('Markdown. ')).toBe(true);
    const known = [
      ...[...TOOLS, ...COMMANDS].map((t) => `${t.keyHint} ${t.label.toLowerCase()}`),
      ...SHORTCUTS.map((s) => `${s.keys} ${s.label}`),
    ];
    const parts = line.slice('Markdown. '.length, -1).split(', ');
    expect(parts.length).toBeGreaterThanOrEqual(6);
    for (const part of parts) expect(known, part).toContain(part);
  });
});
