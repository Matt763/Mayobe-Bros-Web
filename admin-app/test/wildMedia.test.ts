import { describe, it, expect } from 'vitest';
import {
  asLibrary, asUploaded, filterMedia, thumbOf, inlinePath, nameFromFile, freeName, nameProblem, sizeLine, uploadFailure, deleteFailure,
  LIBRARY_MAX, NAME_MAX, UPLOAD_NAME_RE, MEDIA_TEXT,
} from '../src/renderer/lib/wildMedia';

const ORIGIN = 'https://www.wildlifeuniverse.org';
const item = (name: string, url = `${ORIGIN}/media/inline/${name}`) => ({ name, path: `/media/inline/${name}`, url, oid: 'a'.repeat(40) });
const fail = (status: number, error: string, more: Record<string, unknown> = {}) => ({ ok: false as const, status, error, ...more });

describe('the pictures library: the answers', () => {
  it('reads the list and the limit; what is not a picture\'s name is left out', () => {
    const lib = asLibrary({ items: [item('dev-lion-1.webp'), item('old.photo_2.jpg'), { name: '../x.webp' }, { name: 'a.gif' }, 'x', { name: 'b.webp' }], max: 1_500_000 });
    expect(lib?.items.map((i) => i.name)).toEqual(['dev-lion-1.webp', 'old.photo_2.jpg', 'b.webp']);
    expect(lib?.items[2]).toEqual({ name: 'b.webp', path: '/media/inline/b.webp', url: '', oid: '' });
    expect(lib?.max).toBe(1_500_000);
  });
  it('a limit that is missing, odd or larger than the app sends becomes the app\'s own', () => {
    for (const max of [undefined, 0, -1, 'big', 9_000_000]) expect(asLibrary({ items: [], max })?.max).toBe(LIBRARY_MAX);
    expect(asLibrary({ items: [], max: 400_000 })?.max).toBe(400_000);
    for (const bad of [null, [], {}, { items: 'x' }]) expect(asLibrary(bad)).toBe(null);
  });
  it('the path is built from the name, never taken from the answer', () => {
    expect(asLibrary({ items: [{ name: 'a.webp', path: 'https://evil.example/a.webp', url: '' }] })?.items[0].path).toBe('/media/inline/a.webp');
    expect(inlinePath('dev-zebra.webp')).toBe('/media/inline/dev-zebra.webp');
    expect(asUploaded({ commit: 'c'.repeat(40), name: 'dev-zebra.webp', path: '/x', url: `${ORIGIN}/media/inline/dev-zebra.webp` })).toEqual({ ...item('dev-zebra.webp'), oid: '' });
    expect(asUploaded({ name: 'a.png' })).toBe(null);
    expect(asUploaded(null)).toBe(null);
  });
});

describe('which pictures the app may load', () => {
  it('only the website\'s own address of that very file', () => {
    expect(thumbOf(item('dev-lion-1.webp'))).toBe(`${ORIGIN}/media/inline/dev-lion-1.webp`);
    expect(thumbOf(item('a.webp', 'https://evil.example/media/inline/a.webp'))).toBe(null);
    expect(thumbOf(item('a.webp', `${ORIGIN}/media/inline/b.webp`))).toBe(null);
    expect(thumbOf(item('a.webp', `${ORIGIN}/media/inline/a.webp?x=1`))).toBe(`${ORIGIN}/media/inline/a.webp`); // rebuilt: the query is dropped
    expect(thumbOf(item('a.webp', 'http://www.wildlifeuniverse.org/media/inline/a.webp'))).toBe(null);
    expect(thumbOf(item('a.webp', ''))).toBe(null);
    expect(thumbOf({ name: '../a.webp', url: `${ORIGIN}/media/inline/../a.webp` })).toBe(null);
  });
});

describe('search', () => {
  const items = ['dev-lion-1.webp', 'dev-barn-owl-1.webp', 'dev-baobab-1.webp'].map((n) => item(n));
  it('by file name, every word', () => {
    expect(filterMedia(items, '').length).toBe(3);
    expect(filterMedia(items, 'LION').map((i) => i.name)).toEqual(['dev-lion-1.webp']);
    expect(filterMedia(items, 'dev owl').map((i) => i.name)).toEqual(['dev-barn-owl-1.webp']);
    expect(filterMedia(items, 'zebra')).toEqual([]);
  });
});

describe('a file name for a new picture', () => {
  it('is made valid from the chosen file\'s name', () => {
    expect(nameFromFile('Dev Zebra (Photo 2).JPG')).toBe('dev-zebra-photo-2.webp');
    expect(nameFromFile('Éléphant d\'Afrique.png')).toBe('elephant-d-afrique.webp');
    expect(nameFromFile('IMG_0042.jpeg')).toBe('img-0042.webp');
    expect(nameFromFile('already.webp')).toBe('already.webp');
    expect(nameFromFile('noextension')).toBe('noextension.webp');
    expect(nameFromFile('   ???.png')).toBe('picture.webp');
    expect(nameFromFile('')).toBe('picture.webp');
    const long = nameFromFile(`${'word-'.repeat(40)}.png`);
    expect(long.length).toBeLessThanOrEqual(NAME_MAX);
    for (const n of ['Dev Zebra (Photo 2).JPG', 'x__y..z.png', '-a-.png', 'ß.png', `${'word-'.repeat(40)}.png`]) expect(nameFromFile(n), n).toMatch(UPLOAD_NAME_RE);
  });
  it('a taken name gets a number', () => {
    expect(freeName('a.webp', new Set())).toBe('a.webp');
    expect(freeName('a.webp', new Set(['a.webp']))).toBe('a-2.webp');
    expect(freeName('a.webp', new Set(['a.webp', 'a-2.webp']))).toBe('a-3.webp');
    const long = `${'a'.repeat(95)}.webp`;
    const next = freeName(long, new Set([long]));
    expect(next).toMatch(UPLOAD_NAME_RE);
    expect(next.length).toBeLessThanOrEqual(NAME_MAX);
    expect(next).not.toBe(long);
  });
  it('says what is wrong with a typed name', () => {
    const taken = new Set(['dev-lion-1.webp']);
    expect(nameProblem('dev-zebra.webp', taken)).toBe('');
    expect(nameProblem('a.b_c-d.webp', taken)).toBe('');
    expect(nameProblem('', taken)).toMatch(/Give the picture/);
    expect(nameProblem('zebra.png', taken)).toMatch(/\.webp/);
    expect(nameProblem('Dev Zebra.webp', taken)).toMatch(/lowercase/);
    expect(nameProblem('a--b.webp', taken)).toMatch(/lowercase/);
    expect(nameProblem(`${'a'.repeat(96)}.webp`, taken)).toMatch(/at most 100/);
    expect(nameProblem('dev-lion-1.webp', taken)).toMatch(/already has this name/);
  });
  it('shows the size against the limit', () => {
    expect(sizeLine(312_400, 1_500_000)).toBe('312 KB of 1.5 MB');
  });
});

describe('what a refusal says', () => {
  it('an upload', () => {
    expect(uploadFailure(fail(409, 'name_taken'))).toMatch(/already has this name/);
    expect(uploadFailure(fail(422, 'bad_name'))).toMatch(/file name/);
    expect(uploadFailure(fail(413, 'too_large'))).toBe('The picture is larger than 1.5 MB.');
    expect(uploadFailure(fail(422, 'picture_not_allowed'))).toMatch(/not allowed/);
    expect(uploadFailure(fail(415, 'unsupported_type'))).toMatch(/not supported/);
    expect(uploadFailure(fail(403, 'forbidden'))).toMatch(/role/);
    expect(uploadFailure(fail(503, 'catalog_unavailable'))).toMatch(/Nothing was added/);
    expect(uploadFailure(fail(0, 'network'))).toBe('The picture could not be uploaded.');
  });
  it('a delete: a picture an open draft shows is named with the number of drafts', () => {
    expect(deleteFailure(fail(409, 'in_use', { drafts: 1 }))).toEqual({ message: 'This picture is used in 1 draft. Remove it from the draft first.', gone: false });
    expect(deleteFailure(fail(409, 'in_use', { drafts: 3 })).message).toBe('This picture is used in 3 drafts. Remove it from the draft first.');
    expect(deleteFailure(fail(409, 'in_use')).message).toMatch(/1 draft\./);
    expect(deleteFailure(fail(404, 'not_found')).gone).toBe(true);
    expect(deleteFailure(fail(404, 'site_not_found')).gone).toBe(false);
    expect(deleteFailure(fail(503, 'catalog_unavailable')).message).toMatch(/Nothing was deleted/);
    expect(deleteFailure(fail(0, 'timeout')).message).toBe('The picture could not be deleted.');
  });
  it('the question before a delete names the file and what it does', () => {
    expect(MEDIA_TEXT.deleteTitle('dev-lion-1.webp')).toBe('Delete "dev-lion-1.webp"?');
    expect(MEDIA_TEXT.deleteText).toMatch(/^This also removes the file from the website\./);
  });
});
