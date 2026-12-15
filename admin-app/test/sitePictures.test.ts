// The Pictures tab's pure parts (lib/sitePictures.ts) and its two routes.
import { describe, it, expect } from 'vitest';
import { asPictureView, groupSlots, toBase64, isBanner, pictureFailure, PICTURES_TEXT } from '../src/renderer/lib/sitePictures';
import { ROUTES } from '../src/main/routes';

describe('reading the server answer', () => {
  it('keeps only slots with a real id and an assets path, and cleans the text', () => {
    const v = asPictureView({
      rev: 'abc',
      slots: [
        { id: 'hero:home', group: 'Pages', label: 'Home', path: 'assets/img/heroes/home.webp' },
        { id: 'cat:educational', group: 'Categories', label: 'Educational‮', path: 'assets/img/heroes/edu.webp' },
        { id: 'hero:x', group: 'Pages', label: 'Bad', path: 'https://evil.example/x.webp' },
        { id: '../etc', group: 'Pages', label: 'Bad', path: 'assets/x.webp' },
        'nope',
      ],
    });
    expect(v?.slots.map((s) => s.id)).toEqual(['hero:home', 'cat:educational']);
    expect(v?.slots[1].label).toBe('Educational');
    expect(groupSlots(v!.slots).map((g) => g.group)).toEqual(['Pages', 'Categories']);
    expect(asPictureView({ slots: 'x', rev: 'a' })).toBeNull();
    expect(asPictureView(null)).toBeNull();
  });
});

describe('sending', () => {
  it('base64 of bytes, also of a long file', () => {
    expect(toBase64(new Uint8Array([72, 105]))).toBe('SGk=');
    const big = new Uint8Array(200_000).fill(7);
    expect(atob(toBase64(big)).length).toBe(200_000);
  });
  it('a banner is 1.3 to 2.4 times wider than tall', () => {
    expect(isBanner(1920, 1080)).toBe(true);
    expect(isBanner(1280, 1280)).toBe(false);
    expect(isBanner(2400, 600)).toBe(false);
    expect(isBanner(1300, 1000)).toBe(true);
  });
  it('the save route allows only a hero or cat slot, a short revision and a base64 body of at most 400,000 characters', () => {
    const body = ROUTES['site.pictureSave'].body!;
    expect(body.safeParse({ slot: 'hero:home', rev: 'a', bytes: 'AAAA' }).success).toBe(true);
    expect(body.safeParse({ slot: 'cat:educational/results', rev: 'a', bytes: 'AAAA' }).success).toBe(true);
    expect(body.safeParse({ slot: 'file:/etc/passwd', rev: 'a', bytes: 'AAAA' }).success).toBe(false);
    expect(body.safeParse({ slot: 'hero:home', rev: 'a', bytes: 'AAAA'.repeat(100_001) }).success).toBe(false);
    expect(body.safeParse({ slot: 'hero:home', rev: 'a', bytes: 'not base64!' }).success).toBe(false);
    expect(body.safeParse({ slot: 'hero:home', rev: 'a', bytes: 'AAAA', extra: 1 }).success).toBe(false);
  });
});

describe('refusals say why, with the numbers', () => {
  it('too large: both sizes', () => {
    const f = pictureFailure({ ok: false, status: 422, error: 'picture_invalid', reason: 'too_large', size: 300_000, max: 250_000 });
    expect(f.message).toBe('The picture is over 250 KB. It is 300 KB; the limit is 250 KB.');
  });
  it('a live change gives the live list back', () => {
    const f = pictureFailure({ ok: false, status: 409, error: 'live_changed', live: [{ id: 'hero:home', group: 'Pages', label: 'Home', path: 'assets/img/heroes/home.webp' }], rev: 'r2' });
    expect(f.message).toBe(PICTURES_TEXT.liveChanged);
    expect(f.live?.rev).toBe('r2');
  });
  it('no word the site avoids', () => {
    for (const t of Object.values(PICTURES_TEXT)) expect(t).not.toMatch(/Sorry|Please|!|\bcode\b/i);
  });
});
