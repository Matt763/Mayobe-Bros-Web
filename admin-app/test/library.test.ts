// The pictures library of the first website (src/renderer/lib/library.ts): the answer, which pictures the app may load, the
// folder pills, the search, and the plain words for a refused delete.
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import {
  LIBRARY_TEXT, LIBRARY_PAGE, FOLDER_IDS, FOLDER_NAME, FOLDER_HOLDS, asAssets, thumbOf, addressOf, filterAssets, folderCount, mayDelete, inUseLines, deleteFailure, type Asset,
} from '../src/renderer/lib/library';
import { ASSET_FOLDERS } from '../src/main/routes';

const ORIGIN = 'https://mayobebros.com';
const DIR = { posts: 'assets/posts', heroes: 'assets/img/heroes', topics: 'assets/img/topics', authors: 'assets/img/authors' } as const;
const item = (folder: keyof typeof DIR, name: string, more: Record<string, unknown> = {}) => ({ name, path: `${DIR[folder]}/${name}`, url: `${ORIGIN}/${DIR[folder]}/${name}`, folder, oid: 'a'.repeat(40), canDelete: folder === 'posts', ...more });
const FOLDERS = [
  { id: 'posts', label: 'Article pictures', dir: 'assets/posts', count: 700, canDelete: true },
  { id: 'heroes', label: 'Page and section pictures', dir: 'assets/img/heroes', count: 2, canDelete: false },
  { id: 'topics', label: 'Category and label pictures', dir: 'assets/img/topics', count: 1, canDelete: false },
  { id: 'authors', label: 'Author photos', dir: 'assets/img/authors', count: 0, canDelete: false },
];
const fail = (status: number, error: string, more: Record<string, unknown> = {}) => ({ ok: false as const, status, error, ...more });

describe('the answer', () => {
  it('reads pictures, folders, the limit and whether there are more', () => {
    const lib = asAssets({ items: [item('posts', 'cover-one.webp'), item('heroes', 'about.webp'), item('topics', 'educational-2560.webp')], folders: FOLDERS, more: true, max: 2000 })!;
    expect(lib.items.map((i) => i.path)).toEqual(['assets/posts/cover-one.webp', 'assets/img/heroes/about.webp', 'assets/img/topics/educational-2560.webp']);
    expect(lib.items.map((i) => i.canDelete)).toEqual([true, false, false]);
    expect(lib.folders.map((f) => [f.id, f.count])).toEqual([['posts', 700], ['heroes', 2], ['topics', 1], ['authors', 0]]);
    expect(lib.more).toBe(true);
    expect(lib.max).toBe(2000);
    expect(folderCount(lib, '')).toBe(703);
    expect(folderCount(lib, 'posts')).toBe(700);
  });
  it('what is not a picture of one of the folders is left out, and "Delete" is only for an article picture with a plain name', () => {
    const lib = asAssets({ items: [
      item('posts', 'ok.webp'), item('posts', 'a.png'), item('posts', '../x.webp'), item('posts', 'x.webp', { path: 'assets/img/logo.webp' }), { name: 'a.webp', folder: 'elsewhere', path: 'x/a.webp' }, 'x', null,
      item('heroes', 'about.webp', { canDelete: true }), item('posts', 'zz-old--1.webp'), item('posts', 'kept.webp', { canDelete: false }),
    ], folders: FOLDERS })!;
    expect(lib.items.map((i) => [i.name, i.canDelete])).toEqual([['ok.webp', true], ['about.webp', false], ['zz-old--1.webp', false], ['kept.webp', false]]);
    expect(lib.more).toBe(false);
    for (const bad of [null, [], {}, { items: [] }, { items: 'x', folders: [] }]) expect(asAssets(bad)).toBe(null);
  });
  it('the folders are the server\'s, and the routes table names the same', async () => {
    const mod = (await import(fileURLToPath(new URL('../site/cms-worker/src/library.js', import.meta.url)))) as { LIBRARY_FOLDERS: { id: string; dir: string; label: string }[] };
    expect(mod.LIBRARY_FOLDERS.map((f) => f.id)).toEqual([...FOLDER_IDS]);
    expect([...ASSET_FOLDERS]).toEqual([...FOLDER_IDS]);
    for (const f of mod.LIBRARY_FOLDERS) {
      expect(item(f.id as keyof typeof DIR, 'a.webp').path).toBe(`${f.dir}/a.webp`);
      expect(FOLDER_HOLDS[f.id as keyof typeof DIR]).toBe(f.label);
    }
    expect(FOLDER_NAME).toEqual({ posts: 'Posts', heroes: 'Heroes', topics: 'Topics', authors: 'Authors' });
  });
});

describe('which pictures the app may load', () => {
  it('only the first website\'s own address of that very file', () => {
    expect(thumbOf(item('posts', 'a.webp'))).toBe(`${ORIGIN}/assets/posts/a.webp`);
    expect(thumbOf(item('posts', 'a.webp', { url: 'https://evil.example/assets/posts/a.webp' }))).toBe(null);
    expect(thumbOf(item('posts', 'a.webp', { url: 'https://www.wildlifeuniverse.org/assets/posts/a.webp' }))).toBe(null);
    expect(thumbOf(item('posts', 'a.webp', { url: `${ORIGIN}/assets/posts/b.webp` }))).toBe(null);
    expect(thumbOf(item('posts', 'a.webp', { url: `${ORIGIN}/assets/posts/a.webp?x=1` }))).toBe(null);
    expect(thumbOf(item('posts', 'a.webp', { url: 'http://mayobebros.com/assets/posts/a.webp' }))).toBe(null);
    expect(thumbOf(item('posts', 'a.webp', { url: '' }))).toBe(null);
  });
  it('the address that is copied is the picture\'s place on the website', () => {
    expect(addressOf(item('heroes', 'about.webp'))).toBe(`${ORIGIN}/assets/img/heroes/about.webp`);
    expect(addressOf(item('posts', 'a.webp', { url: 'http://127.0.0.1:1/x' }))).toBe(`${ORIGIN}/assets/posts/a.webp`);
  });
});

describe('finding pictures', () => {
  const items = [item('posts', 'study-tips-cover.webp'), item('posts', 'exam-timetable.webp'), item('heroes', 'study.webp'), item('authors', 'dev-owner.webp')] as Asset[];
  it('by folder and by every word typed, whatever the case', () => {
    expect(filterAssets(items, '').length).toBe(4);
    expect(filterAssets(items, '', 'posts').map((i) => i.name)).toEqual(['study-tips-cover.webp', 'exam-timetable.webp']);
    expect(filterAssets(items, 'STUDY').map((i) => i.name)).toEqual(['study-tips-cover.webp', 'study.webp']);
    expect(filterAssets(items, 'study cover', 'posts').map((i) => i.name)).toEqual(['study-tips-cover.webp']);
    expect(filterAssets(items, 'study', 'authors')).toEqual([]);
  });
  it('sixty at a time', () => {
    expect(LIBRARY_PAGE).toBe(60);
    expect(LIBRARY_TEXT.shown(60, 700)).toBe('60 of 700 pictures');
    expect(LIBRARY_TEXT.shown(1, 1)).toBe('1 picture');
    expect(LIBRARY_TEXT.shown(12, 12)).toBe('12 pictures');
    expect(LIBRARY_TEXT.first(2000)).toBe('Showing the first 2,000 pictures.');
  });
});

describe('deleting', () => {
  it('is offered to owner and admin, on a picture the server says can go', () => {
    expect(mayDelete('owner', { canDelete: true })).toBe(true);
    expect(mayDelete('admin', { canDelete: true })).toBe(true);
    expect(mayDelete('publisher', { canDelete: true })).toBe(false);
    expect(mayDelete('owner', { canDelete: false })).toBe(false);
    expect(mayDelete(null, { canDelete: true })).toBe(false);
  });
  it('the question', () => {
    expect(LIBRARY_TEXT.deleteTitle('a.webp')).toBe('Delete "a.webp"?');
    expect(LIBRARY_TEXT.deleteText).toBe('This also removes the file from the website.');
    expect(LIBRARY_TEXT.lookOnly).toBe('You can look at pictures and copy their address.');
  });
  it('still used: where, in plain words', () => {
    const titleOf = (s: string) => (s === 'study-tips' ? 'Ten Study Tips' : null);
    expect(inUseLines({ count: 1, posts: ['study-tips'], pages: [], settings: false, drafts: 0 }, titleOf)).toEqual(['In 1 article: Ten Study Tips.']);
    expect(inUseLines({ count: 2, posts: ['study-tips', 'exam-plan'], pages: [], settings: false, drafts: 0 }, titleOf)).toEqual(['In 2 articles: Ten Study Tips, exam-plan.']);
    expect(inUseLines({ count: 17, posts: ['a', 'b'], pages: ['about', 'privacy-policy'], settings: true, drafts: 2 })).toEqual([
      'In 12 articles: a, b, and 10 more.',
      'On the pages About, Privacy policy.',
      'In the website’s settings, as a category or page picture.',
      'In 2 drafts that are not published yet.',
    ]);
    expect(inUseLines({ count: 1, posts: [], pages: [], settings: false, drafts: 1 })).toEqual(['In 1 draft that is not published yet.']);
    expect(inUseLines({ count: 1, posts: [], pages: ['about'], settings: false, drafts: 0 })).toEqual(['On the page About.']);
    // an answer that names nothing still says something, and odd values are never shown
    expect(inUseLines({})).toEqual(['Somewhere on the website.']);
    expect(inUseLines({ count: 1, posts: ['<b>x</b>', 7], pages: 'x', drafts: -3 })).toEqual(['In 1 article.']);
  });
  it('the refusals', () => {
    const used = deleteFailure(fail(409, 'in_use', { count: 1, posts: ['study-tips'], pages: [], settings: false, drafts: 0 }));
    expect(used).toEqual({ kind: 'in_use', message: 'This picture is still used', lines: ['In 1 article: study-tips.'] });
    expect(deleteFailure(fail(409, 'not_deletable'))).toEqual({ kind: 'kept', message: 'This picture belongs to the website’s design and stays.' });
    expect(deleteFailure(fail(404, 'not_found')).kind).toBe('gone');
    expect(deleteFailure(fail(403, 'forbidden')).message).toBe('Your role cannot delete pictures.');
    expect(deleteFailure(fail(409, 'try_again')).message).toMatch(/Press delete again/);
    expect(deleteFailure(fail(503, 'index_stale')).message).toMatch(/Nothing was deleted/);
    expect(deleteFailure(fail(503, 'catalog_unavailable')).message).toMatch(/could not be reached/);
    expect(deleteFailure(fail(422, 'blocked')).message).toBe('This picture cannot be deleted from the app.');
    expect(deleteFailure(fail(429, 'rate_limited', { retryAfter: 30 })).message).toBe('Too many requests. Try again in 30 seconds.');
    expect(deleteFailure(fail(500, 'boom')).message).toBe('The picture could not be deleted.');
  });
});
