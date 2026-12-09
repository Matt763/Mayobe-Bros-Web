// The photo rules shared by main (the open dialog) and the renderer (a picture dropped or pasted onto the cover), and the
// renderer's drop helpers: one set of checks, bytes only, never a path.
import { describe, it, expect } from 'vitest';
import { checkPhoto, MAX_PHOTO_PICK } from '../src/shared/photo';
import { photoFromFile, fileOf, isFileDrag } from '../src/renderer/lib/drop';

/** A minimal JPEG header: SOI, then a SOF0 segment with the given size. */
function jpeg(w: number, h: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
}
/** A minimal PNG header: signature, then IHDR with the given size. */
function png(w: number, h: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const dv = new DataView(b.buffer);
  dv.setUint32(16, w);
  dv.setUint32(20, h);
  return b;
}

describe('checkPhoto: the same rules for a picked and a dropped photo', () => {
  it('accepts a JPEG or PNG whose contents match the name', () => {
    expect(checkPhoto('sun.jpg', jpeg(1600, 900))).toMatchObject({ name: 'sun.jpg', type: 'image/jpeg' });
    expect(checkPhoto('SUN.JPEG', jpeg(1600, 900))).toMatchObject({ type: 'image/jpeg' });
    expect(checkPhoto('hills.png', png(1600, 900))).toMatchObject({ type: 'image/png' });
  });
  it('goes by the magic bytes, never the name alone', () => {
    expect(checkPhoto('hills.jpg', png(1600, 900))).toEqual({ error: 'not_image' });
    expect(checkPhoto('notes.png', new TextEncoder().encode('just some words, not a picture'))).toEqual({ error: 'not_image' });
  });
  it('refuses other kinds, no extension, too many bytes and too many pixels', () => {
    expect(checkPhoto('anim.gif', jpeg(10, 10))).toEqual({ error: 'not_image' });
    expect(checkPhoto('picture', jpeg(1600, 900))).toEqual({ error: 'not_image' });
    expect(checkPhoto('big.jpg', null)).toEqual({ error: 'too_big' });
    expect(checkPhoto('big.jpg', jpeg(1600, 900), MAX_PHOTO_PICK + 1)).toEqual({ error: 'too_big' });
    expect(checkPhoto('wide.png', png(9000, 100))).toEqual({ error: 'too_large_px' });
    expect(checkPhoto('broken.png', png(0, 0))).toEqual({ error: 'not_image' });
  });
});

describe('drop helpers', () => {
  it('photoFromFile reads the bytes of a file under the limit and runs the same checks', async () => {
    const f = new File([jpeg(1600, 900) as Uint8Array<ArrayBuffer>], 'cover.jpg', { type: 'image/jpeg' });
    expect(await photoFromFile(f)).toMatchObject({ name: 'cover.jpg', type: 'image/jpeg' });
  });
  it('photoFromFile never reads a file past the 10 MB limit', async () => {
    let read = false;
    const f = { name: 'huge.jpg', size: MAX_PHOTO_PICK + 1, arrayBuffer: async () => { read = true; return new ArrayBuffer(0); } };
    expect(await photoFromFile(f)).toEqual({ error: 'too_big' });
    expect(read).toBe(false);
  });
  it('photoFromFile says not_image for a text file whatever it claims', async () => {
    const f = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    expect(await photoFromFile(f)).toEqual({ error: 'not_image' });
  });
  it('fileOf takes the first file of a drop or paste, or null when it holds none', () => {
    const a = new File(['a'], 'a.png');
    expect(fileOf({ files: [a, new File(['b'], 'b.png')] as unknown as FileList })).toBe(a);
    expect(fileOf({ files: [] as unknown as FileList })).toBeNull();
    expect(fileOf(null)).toBeNull();
  });
  it('isFileDrag is true only while files are being dragged', () => {
    expect(isFileDrag({ types: ['Files'] })).toBe(true);
    expect(isFileDrag({ types: ['text/plain'] })).toBe(false);
    expect(isFileDrag(null)).toBe(false);
  });
});
