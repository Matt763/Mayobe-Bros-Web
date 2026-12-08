// The toolbar inserts the site's own syntax at the cursor, and the site's Markdown code reads it back.
import { describe, it, expect } from 'vitest';
import { markdown } from '@site/markdown.mjs';
import { toolEdit, TOOLS, type ToolKind } from '../src/renderer/lib/toolbar';

const apply = (doc: string, e: ReturnType<typeof toolEdit>) => doc.slice(0, e.from) + e.insert + doc.slice(e.to);

describe('toolbar', () => {
  it('every button has a name; H2, H3 and Link have shortcuts', () => {
    expect(TOOLS.map((t) => t.kind)).toEqual(['h2', 'h3', 'link', 'picture', 'table', 'video', 'youtube', 'pdf', 'carousel']);
    for (const t of TOOLS) expect(t.label.length).toBeGreaterThan(2);
    expect(TOOLS.filter((t) => t.key).map((t) => t.kind)).toEqual(['h2', 'h3', 'link']);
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
