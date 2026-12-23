// parseLine / buildLine (lib/siteblocks.ts) against the site's own builder (scripts/lib/markdown.mjs): a line written by the
// editor's Edit dialog must be read by the site as the same video, YouTube or PDF block.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { markdown } from '@site/markdown.mjs';
import { parseLine, buildLine, lineProblem, withOpt, optOf, cardOf, type LineFields } from '../src/renderer/lib/siteblocks';

const VIDEO = '::video[A clip](assets/video/clip.mp4){poster=assets/posts/clip.webp captions=assets/video/clip.vtt}';
const YT = '::youtube[Caption](https://youtu.be/dQw4w9WgXcQ){poster=assets/posts/clip.webp}';
const PDF = '::pdf[What is inside](assets/pdf/guide.pdf){title="Name of the PDF" pages=8 size="0.4 MB" poster=assets/posts/guide.webp}';

describe('parseLine and buildLine', () => {
  it('read the three kinds and write the same line back', () => {
    for (const l of [VIDEO, YT, PDF]) {
      const f = parseLine(l)!;
      expect(f, l).toBeTruthy();
      expect(buildLine(f), l).toBe(l);
    }
    expect(parseLine(PDF)).toMatchObject({ kind: 'pdf', caption: 'What is inside', src: 'assets/pdf/guide.pdf' });
    expect(optOf(parseLine(PDF)!, 'title')).toBe('Name of the PDF');
    expect(optOf(parseLine(PDF)!, 'size')).toBe('0.4 MB');
  });
  it('a line the site would not read is not a block', () => {
    for (const l of ['::video[x](a b.mp4)', '::video[x](a.mp4', '::video x', '::audio[x](a.mp3)', 'text ::video[x](a.mp4)', '::pdf[x]()']) expect(parseLine(l), l).toBeNull();
  });
  it('refuses to write what the site cannot read back, and says why', () => {
    const f = parseLine(VIDEO)!;
    expect(buildLine({ ...f, caption: 'has ] bracket' })).toBeNull();
    expect(lineProblem({ ...f, src: 'a b.mp4' })).toMatch(/spaces/);
    expect(buildLine({ ...parseLine(PDF)!, src: 'assets/other/x.pdf' })).toBeNull();
    expect(buildLine({ ...parseLine(YT)!, src: 'https://example.com/x' })).toBeNull();
    expect(buildLine(withOpt(f, 'poster', 'a"b.webp'))).toBeNull();
  });
  it('an option is changed in its place, added at the end, or taken out when empty', () => {
    const f = parseLine(VIDEO)!;
    expect(buildLine(withOpt(f, 'poster', 'assets/posts/other.webp'))).toBe('::video[A clip](assets/video/clip.mp4){poster=assets/posts/other.webp captions=assets/video/clip.vtt}');
    expect(buildLine(withOpt(f, 'poster', ''))).toBe('::video[A clip](assets/video/clip.mp4){captions=assets/video/clip.vtt}');
    expect(buildLine(withOpt(withOpt(f, 'poster', ''), 'captions', ''))).toBe('::video[A clip](assets/video/clip.mp4)');
    expect(buildLine(withOpt(f, 'size', '720'))!.endsWith('size=720}')).toBe(true);
  });
  it('a card says what is there and what is missing', () => {
    expect(cardOf(parseLine(VIDEO)!).chips).toEqual([{ name: 'poster', on: true }, { name: 'captions', on: true }]);
    expect(cardOf(parseLine('::video[Only](assets/video/a.mp4)')!).chips.every((c) => !c.on)).toBe(true);
    expect(cardOf(parseLine(PDF)!)).toMatchObject({ label: 'PDF', title: 'Name of the PDF', file: 'guide.pdf' });
    expect(cardOf(parseLine(YT)!).file).toBe('dQw4w9WgXcQ');
  });
});

describe('the site reads what the editor writes', () => {
  it('a built line becomes the same block as the original', () => {
    for (const l of [VIDEO, YT, PDF]) {
      const f = parseLine(l)!;
      const edited: LineFields = withOpt(f, 'poster', 'assets/posts/changed.webp');
      const html = markdown(buildLine(edited)!);
      expect(html, l).toMatch(/changed\.webp/);
      expect(html).not.toMatch(/not understood/);
      expect(html).toMatch(f.kind === 'pdf' ? /pdf-figure/ : /video-figure/);
      // an unchanged line gives exactly the original html
      expect(markdown(buildLine(f)!)).toBe(markdown(l));
    }
  });
  it('every video, YouTube and PDF line of every real post parses and builds to the same html', () => {
    const dir = fileURLToPath(new URL('../site/content/posts/', import.meta.url));
    let n = 0;
    for (const file of readdirSync(dir).filter((x) => x.endsWith('.md'))) {
      for (const line of readFileSync(dir + file, 'utf8').split('\n')) {
        if (!/^\s{0,3}::(video|youtube|pdf)\[/.test(line)) continue;
        const f = parseLine(line);
        expect(f, `${file}: ${line}`).toBeTruthy();
        const built = buildLine(f!);
        expect(built, `${file}: ${line}`).toBeTruthy();
        expect(markdown(built!), `${file}: ${line}`).toBe(markdown(line));
        n++;
      }
    }
    expect(n).toBeGreaterThan(5);
  });
});
