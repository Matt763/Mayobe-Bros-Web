// The pictures library of the first website (the server side is site/cms-worker/src/library.js): the WebP files of the folders
// the website shows pictures from. Everyone who writes for the website may look and copy an address; owner and admin may
// delete an article picture nothing uses (the server finds out what uses it and decides). There is no upload: a picture
// arrives with its article, from the editor. This file reads the answers, filters and pages the list, and holds the sentences.
// Pure, so the unit tests run in Node.
import type { Fail } from './cms';
import { SITE_ORIGIN } from './publish';
import { serverErrorText } from './serverErrors';

export const FOLDER_IDS = ['posts', 'heroes', 'topics', 'authors'] as const;
export type FolderId = (typeof FOLDER_IDS)[number];
export interface Asset { name: string; path: string; url: string; folder: FolderId; oid: string; canDelete: boolean }
export interface Folder { id: FolderId; label: string; count: number; canDelete: boolean }
export interface Assets { items: Asset[]; folders: Folder[]; more: boolean; max: number }

/** library.js LIBRARY_FOLDERS: where each folder's files are. */
const DIRS: Record<FolderId, string> = { posts: 'assets/posts', heroes: 'assets/img/heroes', topics: 'assets/img/topics', authors: 'assets/img/authors' };
/** The short names on the folder pills (the old panel's). */
export const FOLDER_NAME: Record<FolderId, string> = { posts: 'Posts', heroes: 'Heroes', topics: 'Topics', authors: 'Authors' };
/** What a folder holds, in the picture's details. */
export const FOLDER_HOLDS: Record<FolderId, string> = { posts: 'Article pictures', heroes: 'Page and section pictures', topics: 'Category and label pictures', authors: 'Author photos' };
/** Pictures shown at a time; "Show more" adds as many again. */
export const LIBRARY_PAGE = 60;
/** A file name the app may delete by (the server's own rule for an article picture: library.js NAME_RE). */
const DELETE_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.webp$/;
const NAME_RE = /^[^/\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,120}\.webp$/u;

export const LIBRARY_TEXT = Object.freeze({
  title: 'Pictures',
  subtitle: (site: string) => `Every picture ${site} shows`,
  search: 'Search by file name',
  all: 'All',
  copy: 'Copy address',
  copied: 'Address copied.',
  open: 'Open',
  delete: 'Delete',
  deleteTitle: (name: string) => `Delete "${name}"?`,
  deleteText: 'This also removes the file from the website.',
  deleted: 'Picture deleted.',
  empty: 'No pictures yet.',
  emptyLine: 'A picture arrives with its article, from the editor.',
  none: 'No picture matches.',
  loadFailed: 'The pictures could not be loaded.',
  forbidden: 'Your role cannot open the pictures.',
  retry: 'Try again',
  lookOnly: 'You can look at pictures and copy their address.',
  first: (max: number) => `Showing the first ${max.toLocaleString('en-US')} pictures.`,
  more: 'Show more',
  shown: (shown: number, of: number) => (shown < of ? `${shown.toLocaleString('en-US')} of ${countText(of)}` : countText(of)),
  address: 'Address',
  file: 'File name',
  folder: 'Folder',
  usedTitle: 'This picture is still used',
  usedEnd: 'Take it out there first. Then it can be deleted here.',
  kept: 'This picture belongs to the website’s design and stays.',
});

function countText(n: number): string {
  return n === 1 ? '1 picture' : `${n.toLocaleString('en-US')} pictures`;
}

const isObj = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);
const isFolder = (v: unknown): v is FolderId => typeof v === 'string' && (FOLDER_IDS as readonly string[]).includes(v);

function asAsset(v: unknown): Asset | null {
  if (!isObj(v) || !isFolder(v.folder) || typeof v.name !== 'string' || !NAME_RE.test(v.name)) return null;
  const path = `${DIRS[v.folder]}/${v.name}`; // built from the folder and the name, never copied
  if (v.path !== path) return null;
  return {
    name: v.name, path, url: typeof v.url === 'string' ? v.url : '', folder: v.folder, oid: typeof v.oid === 'string' ? v.oid : '',
    canDelete: v.canDelete === true && v.folder === 'posts' && DELETE_NAME_RE.test(v.name),
  };
}

/** The library's answer, or null when it is not one. An entry that is not a picture of one of the folders is left out. */
export function asAssets(data: unknown): Assets | null {
  if (!isObj(data) || !Array.isArray(data.items) || !Array.isArray(data.folders)) return null;
  const items = data.items.map(asAsset).filter((x): x is Asset => x !== null);
  const folders: Folder[] = [];
  for (const id of FOLDER_IDS) {
    const f = data.folders.find((x) => isObj(x) && x.id === id) as Record<string, unknown> | undefined;
    if (!f) continue;
    const count = typeof f.count === 'number' && Number.isSafeInteger(f.count) && f.count >= 0 ? f.count : items.filter((i) => i.folder === id).length;
    folders.push({ id, label: FOLDER_HOLDS[id], count, canDelete: f.canDelete === true });
  }
  const max = typeof data.max === 'number' && Number.isSafeInteger(data.max) && data.max > 0 ? data.max : items.length;
  return { items, folders, more: data.more === true, max };
}

/** The picture's address on the website, when it is the website's own (the one origin the window's picture policy names for
 * this website); null for anything else: the card then shows the file's name and nothing is loaded. */
export function thumbOf(item: Pick<Asset, 'path' | 'url'>): string | null {
  try {
    const u = new URL(item.url);
    return u.origin === SITE_ORIGIN && decodeURIComponent(u.pathname) === `/${item.path}` && !u.search && !u.hash ? `${SITE_ORIGIN}/${item.path.split('/').map(encodeURIComponent).join('/')}` : null;
  } catch {
    return null;
  }
}

/** What "Copy address" gives: where the picture is on the website. */
export const addressOf = (item: Pick<Asset, 'path' | 'url'>): string => thumbOf(item) ?? `${SITE_ORIGIN}/${item.path}`;

/** The pictures of one folder (or of all, ''), whose file name holds every word typed. */
export function filterAssets(items: readonly Asset[], q: string, folder: FolderId | '' = ''): Asset[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((i) => (!folder || i.folder === folder) && words.every((w) => i.name.toLowerCase().includes(w)));
}

/** The number on a folder's pill: the whole folder as the server counts it ('' = every folder). */
export function folderCount(lib: Pick<Assets, 'folders'>, folder: FolderId | ''): number {
  return folder ? lib.folders.find((f) => f.id === folder)?.count ?? 0 : lib.folders.reduce((n, f) => n + f.count, 0);
}

/** Whether this person is offered "Delete" on this picture (the server decides again). */
export const mayDelete = (role: string | null | undefined, item: Pick<Asset, 'canDelete'>): boolean => item.canDelete && (role === 'owner' || role === 'admin');

const pageName = (slug: string): string => {
  const words = slug.replace(/-/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : slug;
};
const whole = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 0);
const names = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(x)).slice(0, max) : []);

/** Where a picture is still used, in plain words, one line per kind of place. `titleOf`: an article's title by its address
 * part, when the app knows it. The server names at most ten articles; the rest are counted. */
export function inUseLines(r: Record<string, unknown>, titleOf: (slug: string) => string | null = () => null): string[] {
  const posts = names(r.posts, 10);
  const pages = names(r.pages, 30);
  const drafts = whole(r.drafts);
  const settings = r.settings === true;
  // the count is everything together; what is left after pages, settings and drafts is the articles
  const articles = Math.max(posts.length, whole(r.count) - pages.length - (settings ? 1 : 0) - drafts);
  const out: string[] = [];
  if (articles > 0) {
    const shown = posts.map((s) => titleOf(s) || s);
    const rest = articles - shown.length;
    const head = articles === 1 ? 'In 1 article' : `In ${articles.toLocaleString('en-US')} articles`;
    out.push(shown.length ? `${head}: ${shown.join(', ')}${rest > 0 ? `, and ${rest.toLocaleString('en-US')} more` : ''}.` : `${head}.`);
  }
  if (pages.length) out.push(`On the page${pages.length === 1 ? '' : 's'} ${pages.map(pageName).join(', ')}.`);
  if (settings) out.push('In the website’s settings, as a category or page picture.');
  if (drafts) out.push(drafts === 1 ? 'In 1 draft that is not published yet.' : `In ${drafts.toLocaleString('en-US')} drafts that are not published yet.`);
  if (!out.length) out.push('Somewhere on the website.');
  return out;
}

export type DeleteFailure =
  | { kind: 'in_use'; message: string; lines: string[] }
  | { kind: 'gone' | 'kept' | 'other'; message: string };

/** What a refused delete means: still used (and where), already gone (the list is simply read again), a picture that stays, or
 * what happened. */
export function deleteFailure(r: Fail, titleOf?: (slug: string) => string | null): DeleteFailure {
  if (r.status === 409 && r.error === 'in_use') return { kind: 'in_use', message: LIBRARY_TEXT.usedTitle, lines: inUseLines(r as unknown as Record<string, unknown>, titleOf) };
  if (r.status === 404 && r.error === 'not_found') return { kind: 'gone', message: 'That picture is no longer on the website.' };
  if (r.error === 'not_deletable') return { kind: 'kept', message: LIBRARY_TEXT.kept };
  if (r.status === 403) return { kind: 'other', message: 'Your role cannot delete pictures.' };
  if (r.error === 'try_again') return { kind: 'other', message: 'The website changed while deleting. Press delete again.' };
  if (r.error === 'index_stale') return { kind: 'other', message: 'The website is still being built, so it cannot say what uses this picture. Nothing was deleted. Try again in a few minutes.' };
  if (r.status === 422 && r.error === 'blocked') return { kind: 'other', message: 'This picture cannot be deleted from the app.' };
  if (r.error === 'catalog_unavailable' || r.status === 503) return { kind: 'other', message: 'The website could not be reached. Nothing was deleted. Try again in a minute.' };
  return { kind: 'other', message: serverErrorText(r) ?? 'The picture could not be deleted.' };
}
