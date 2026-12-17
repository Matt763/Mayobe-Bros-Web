// Pictures made to the site's rules before upload (src/renderer/lib/picture.ts). The pure parts run here; the canvas
// itself (createImageBitmap, OffscreenCanvas, the WebP encoder) does not exist in Node, so the three real conversions
// (3000 x 2000 JPEG, a 400 px picture, a noisy 1400 px picture) run in Electron: e2e/picture.spec.ts.
import { describe, it, expect } from 'vitest';
import {
  QUALITIES, fitSize, encodeToFit, pictureName, pictureBlock, insertAt, removePicture, ownCredit, picturesInBody,
  uploadError, PICTURE_TEXT, MIN_WIDTH, focusOf, putFreeName, PictureError, convertErrorOf, kb, ssimWords,
} from '../src/renderer/lib/picture';

describe('the quality ladder and the size', () => {
  it('starts at 0.86 and steps down to the floor, 0.6, never lower', () => {
    expect(QUALITIES).toEqual([0.86, 0.82, 0.78, 0.74, 0.7, 0.66, 0.62, 0.6]);
    expect(Math.min(...QUALITIES)).toBe(0.6);
  });
  it('fits the longest side into 1400 px and never enlarges', () => {
    expect(fitSize(3000, 2000, 1400)).toEqual({ width: 1400, height: 933 });
    expect(fitSize(2000, 3000, 1400)).toEqual({ width: 933, height: 1400 });
    expect(fitSize(800, 600, 1400)).toEqual({ width: 800, height: 600 });
    expect(MIN_WIDTH).toBe(600);
  });
});

describe('encodeToFit', () => {
  // a fake encoder: the size is width * height * quality / k bytes
  const fake = (k: number, calls: Array<[number, number, number]>) => async (w: number, h: number, q: number) => {
    calls.push([w, h, q]);
    return new Blob([new Uint8Array(Math.round((w * h * q) / k))], { type: 'image/webp' });
  };
  it('takes the first quality that fits', async () => {
    const calls: Array<[number, number, number]> = [];
    const r = await encodeToFit(1400, 933, 250_000, fake(4, calls));
    expect(r.quality).toBe(0.74);
    expect([r.width, r.height]).toEqual([1400, 933]);
    expect(r.blob.size).toBeLessThanOrEqual(250_000);
    expect(calls.map((c) => c[2])).toEqual([0.86, 0.82, 0.78, 0.74]);
  });
  it('shrinks the side by 10% when even the floor (0.6) is too big', async () => {
    const calls: Array<[number, number, number]> = [];
    const r = await encodeToFit(1400, 1400, 250_000, fake(2, calls));
    expect(r.width).toBeLessThan(1400);
    expect(calls.filter((c) => c[0] === 1400)).toHaveLength(8);
    expect(calls.find((c) => c[0] !== 1400)).toEqual([1260, 1260, 0.86]);
    expect(r.blob.size).toBeLessThanOrEqual(250_000);
  });
  it('stops as picture_too_small once shrinking would make the width under 600 px', async () => {
    const calls: Array<[number, number, number]> = [];
    await expect(encodeToFit(1400, 1400, 10, fake(1, calls))).rejects.toThrow('picture_too_small');
    expect(Math.min(...calls.map((c) => c[0]))).toBeGreaterThanOrEqual(600);
  });
  it('a refusal carries the numbers: the smallest size tried, its width and the budget', async () => {
    const calls: Array<[number, number, number]> = [];
    const e = (await encodeToFit(1400, 1400, 10, fake(1, calls)).catch((x) => x)) as PictureError;
    expect(e).toBeInstanceOf(PictureError);
    expect(e.detail?.budget).toBe(10);
    expect(e.detail?.bytes).toBeGreaterThan(10);
    expect(e.detail?.width).toBeGreaterThanOrEqual(600);
    expect(convertErrorOf(e)).toMatch(/smallest version is \d+ KB at [\d,]+ px wide, and the limit is 0 KB/);
    expect(convertErrorOf(await encodeToFit(500, 300, 250_000, fake(4, [])).catch((x) => x))).toBe('Picture is too small. Use one at least 600 px wide.');
  });
  it('each kind has its own minimum width: a hero under 1280 px is too small, and the step-down stops there', async () => {
    const calls: Array<[number, number, number]> = [];
    await expect(encodeToFit(1000, 600, 250_000, fake(4, calls), 1280)).rejects.toThrow('picture_too_small');
    expect(calls).toHaveLength(0);
    const e = (await encodeToFit(1920, 1080, 10, fake(1, []), 1280).catch((x) => x)) as PictureError;
    expect(e.detail?.minWidth).toBe(1280);
    expect(e.detail?.width).toBeGreaterThanOrEqual(1280);
  });
  it('a portrait whose width would end under 600 px is too small (800 x 2000 fits as 560 x 1400)', async () => {
    const { width, height } = fitSize(800, 2000, 1400);
    expect([width, height]).toEqual([560, 1400]);
    const calls: Array<[number, number, number]> = [];
    await expect(encodeToFit(width, height, 250_000, fake(4, calls))).rejects.toThrow('picture_too_small');
    expect(calls).toHaveLength(0);
  });
  it('a tall picture shrinks until its width would go under 600 px, then stops', async () => {
    const calls: Array<[number, number, number]> = [];
    await expect(encodeToFit(700, 1400, 10, fake(1, calls))).rejects.toThrow('picture_too_small');
    expect(new Set(calls.map((c) => c[0]))).toEqual(new Set([700, 630]));
  });
  it('refuses an encoder that does not give WebP (a browser without the encoder answers PNG)', async () => {
    const png = async () => new Blob([new Uint8Array(10)], { type: 'image/png' });
    await expect(encodeToFit(800, 600, 250_000, png)).rejects.toThrow('picture_unreadable');
  });
});

describe('file names', () => {
  const taken = new Set(['habari.webp', 'habari-2.webp', 'other.webp']);
  it('cover: <slug>.webp, then the first free <slug>-N.webp', () => {
    expect(pictureName('cover', 'new-post', new Set())).toBe('new-post.webp');
    expect(pictureName('cover', 'habari', taken)).toBe('habari-3.webp');
  });
  it('inline: <slug>-2.webp, -3, ...', () => {
    expect(pictureName('inline', 'new-post', new Set())).toBe('new-post-2.webp');
    expect(pictureName('inline', 'habari', taken)).toBe('habari-3.webp');
  });
  it('hero and email pictures get their own word', () => {
    expect(pictureName('hero', 'habari', taken)).toBe('habari-hero.webp');
    expect(pictureName('email', 'habari', new Set(['habari-email.webp']))).toBe('habari-email-2.webp');
  });
  it('keeps a file name the draft already owns (replacing its own picture)', () => {
    expect(pictureName('cover', 'habari', taken, 'habari-2.webp')).toBe('habari-2.webp');
  });
  it('no slug, no name', () => {
    expect(pictureName('cover', '', new Set())).toBeNull();
    expect(pictureName('cover', 'Bad Slug', new Set())).toBeNull();
  });
});

describe('the Markdown of an inline picture', () => {
  it('is the picture line, then the credit in the site\'s credit style (an italic line)', () => {
    expect(pictureBlock('A desk with two books', 'habari-2.webp', 'Photo: Asha Juma.')).toBe(
      '![A desk with two books](assets/posts/habari-2.webp)\n\n*Photo: Asha Juma.*',
    );
    expect(pictureBlock('A desk', 'habari-2.webp', '')).toBe('![A desk](assets/posts/habari-2.webp)');
  });
  it('keeps brackets, stars and new lines from breaking the line', () => {
    expect(pictureBlock('A [big] desk\nat night', 'a-2.webp', 'Photo: *me*')).toBe('![A (big) desk at night](assets/posts/a-2.webp)\n\n*Photo: me*');
  });
  it('is inserted at the cursor as its own paragraph', () => {
    const block = '![A](assets/posts/a-2.webp)';
    expect(insertAt('One.\n\nTwo.', 4, block)).toEqual({ from: 4, to: 4, insert: `\n\n${block}` });
    expect(insertAt('One.\n\nTwo.', 5, block)).toEqual({ from: 5, to: 5, insert: `\n${block}\n` });
    expect(insertAt('One.\n\nTwo.', 6, block)).toEqual({ from: 6, to: 6, insert: `${block}\n\n` });
    expect(insertAt('', 0, block)).toEqual({ from: 0, to: 0, insert: `${block}\n\n` });
    expect(insertAt('Hello world', 5, block)).toEqual({ from: 5, to: 5, insert: `\n\n${block}\n\n` });
  });
  it('is removed with its credit line', () => {
    const body = 'One.\n\n![A](assets/posts/a-2.webp)\n\n*Photo: X.*\n\nTwo.\n\n![B](assets/posts/a-3.webp)\n\nThree.';
    expect(removePicture(body, 'a-2.webp')).toBe('One.\n\nTwo.\n\n![B](assets/posts/a-3.webp)\n\nThree.');
    expect(removePicture(body, 'a-3.webp')).toBe('One.\n\n![A](assets/posts/a-2.webp)\n\n*Photo: X.*\n\nTwo.\n\nThree.');
    expect(removePicture(body, 'none.webp')).toBe(body);
  });
  it('lists the draft pictures a body shows', () => {
    expect(picturesInBody('![A](assets/posts/a-2.webp)\n![B](/assets/posts/a-3.webp) ![C](https://x.org/c.webp)')).toEqual(['a-2.webp', 'a-3.webp']);
  });
});

describe('putFreeName', () => {
  const answer = (held: Set<string>, log: string[]) => async (name: string) => {
    log.push(name);
    return held.has(name) ? { ok: false as const, status: 409, error: 'picture_exists' } : { ok: true as const, data: { path: `assets/posts/${name}` } };
  };
  it('a name another draft holds (a renamed draft took this slug) is skipped for the next free one', async () => {
    const log: string[] = [];
    const r = await putFreeName('cover', 'habari', new Set(), null, answer(new Set(['habari.webp', 'habari-2.webp']), log));
    expect(r).toEqual({ ok: true, name: 'habari-3.webp' });
    expect(log).toEqual(['habari.webp', 'habari-2.webp', 'habari-3.webp']);
  });
  it('other refusals stop at once with their message', async () => {
    const r = await putFreeName('inline', 'habari', new Set(), null, async () => ({ ok: false, status: 409, error: 'picture_in_use', title: 'Old post' }));
    expect(r).toEqual({ ok: false, error: 'This picture is already used on Old post.' });
  });
  it('gives up after 6 tries', async () => {
    const log: string[] = [];
    const r = await putFreeName('cover', 'a', new Set(), null, async (n) => (log.push(n), { ok: false, status: 409, error: 'picture_exists' }));
    expect(r).toEqual({ ok: false, error: PICTURE_TEXT.nameTaken });
    expect(log).toHaveLength(6);
  });
});

describe('words', () => {
  it('the own-picture credit follows the site ("Photo: <name>")', () => {
    expect(ownCredit('Mclean Mbaga')).toBe('Photo: Mclean Mbaga.');
  });
  it('the error texts', () => {
    expect(PICTURE_TEXT.tooSmall).toBe('Picture is too small. Use one at least 600 px wide.');
    expect(PICTURE_TEXT.unreadable).toBe('The picture could not be read.');
    expect(PICTURE_TEXT.altHint).toBe('Describe what the picture shows.');
    expect(uploadError({ ok: false, status: 409, error: 'picture_in_use', slug: 'old', title: 'Old post' })).toBe('This picture is already used on Old post.');
    expect(uploadError({ ok: false, status: 409, error: 'picture_in_use', slug: null, title: null, place: 'site' })).toBe('This picture is already on the site.');
    // another person's draft is private: no name, only where
    expect(uploadError({ ok: false, status: 409, error: 'picture_in_use', slug: null, title: null, place: 'draft' })).toBe('This picture is already used on another draft.');
    expect(uploadError({ ok: false, status: 0, error: 'network' })).toBe('The picture could not be uploaded.');
    for (const t of Object.values(PICTURE_TEXT)) {
      const s = typeof t === 'function' ? (t as (...a: never[]) => string)(...([300_000, 900, 250_000] as never[])) : t;
      expect(s).not.toMatch(/Sorry|Please|!/);
    }
  });
  it('the focus point: a number 0 to 100, 40 when unset', () => {
    expect(focusOf(undefined)).toBe(40);
    expect(focusOf('')).toBe(40);
    expect(focusOf('70')).toBe(70);
    expect(focusOf(150)).toBe(40);
  });
});
