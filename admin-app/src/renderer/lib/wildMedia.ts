// The pictures library of a website of the "wildlife" kind (the server side is site/cms-worker/src/wildlife-media.js): the
// files its articles show as /media/inline/<name>. This file reads the answers, makes a valid file name out of a chosen
// file's name, and holds the sentences. Pure, so the unit tests run in Node. The server checks everything again.
import type { Fail } from './cms';
import { PICTURE_ORIGINS } from './wildlife';
import { serverErrorText } from './serverErrors';
import { kb } from './picture';

export interface MediaItem { name: string; path: string; url: string; oid: string }
export interface Library { items: MediaItem[]; max: number }

/** The server's limit for one picture, used until its own answer says (wildlife-media.js MEDIA_MAX). */
export const LIBRARY_MAX = 1_500_000;
export const NAME_MAX = 100;
/** A new picture's file name: lowercase words joined by ".", "_" or "-", ending in .webp. */
export const UPLOAD_NAME_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*\.webp$/;
const ANY_NAME_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*\.(?:webp|jpg|jpeg|png|avif)$/;
/** What the app makes of a chosen picture: the longest side, and the narrowest picture it takes. */
export const LIBRARY_SIDE = 1600;
export const LIBRARY_MIN_WIDTH = 320;
export const SOURCE_MAX = 10 * 1024 * 1024;

export const MEDIA_TEXT = Object.freeze({
  title: 'Pictures',
  subtitle: (site: string) => `The pictures the articles of ${site} show`,
  search: 'Search by file name',
  add: 'Add picture',
  copy: 'Copy address',
  copied: 'Address copied.',
  open: 'Open',
  delete: 'Delete',
  deleteTitle: (name: string) => `Delete "${name}"?`,
  deleteText: 'This also removes the file from the website. An article that still shows it will have a gap where the picture was.',
  deleted: 'Picture deleted.',
  added: 'Picture added.',
  empty: 'No pictures yet.',
  emptyLine: 'Add one, then copy its address into an article.',
  none: 'No picture has that name.',
  loadFailed: 'The pictures could not be loaded.',
  retry: 'Try again',
  nameLabel: 'File name',
  nameHint: 'Lowercase letters, numbers and hyphens, ending in .webp. It becomes the address and cannot be changed later.',
  upload: 'Upload',
  uploading: 'Uploading…',
  converting: 'Preparing the picture',
  addressLabel: 'Address for an article',
  count: (n: number) => (n === 1 ? '1 picture' : `${n.toLocaleString('en-US')} pictures`),
  inUse: (n: number) => `This picture is used in ${n} draft${n === 1 ? '' : 's'}. Remove it from the draft first.`,
});

const isObj = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);

function asItem(v: unknown): MediaItem | null {
  if (!isObj(v) || typeof v.name !== 'string' || v.name.length > NAME_MAX || !ANY_NAME_RE.test(v.name)) return null;
  return { name: v.name, path: inlinePath(v.name), url: typeof v.url === 'string' ? v.url : '', oid: typeof v.oid === 'string' ? v.oid : '' };
}

/** The library's answer, or null when it is not one. An entry that is not a picture's name is left out. */
export function asLibrary(data: unknown): Library | null {
  if (!isObj(data) || !Array.isArray(data.items)) return null;
  const items = data.items.map(asItem).filter((x): x is MediaItem => x !== null);
  const max = typeof data.max === 'number' && Number.isSafeInteger(data.max) && data.max > 0 ? Math.min(data.max, LIBRARY_MAX) : LIBRARY_MAX;
  return { items, max };
}

/** The answer to an upload: the picture as the list shows it. */
export function asUploaded(data: unknown): MediaItem | null {
  return isObj(data) && typeof data.name === 'string' && UPLOAD_NAME_RE.test(data.name) ? asItem({ ...data, oid: '' }) : null;
}

/** What an article's <img src> needs: the picture's address on its own website. Built from the name, never copied. */
export const inlinePath = (name: string): string => `/media/inline/${name}`;

/** The address the app may load the picture from: only the website's own (one of PICTURE_ORIGINS, as the window's picture
 * policy), rebuilt from the origin and the name; null for anything else (the card then shows the name). */
export function thumbOf(item: Pick<MediaItem, 'name' | 'url'>): string | null {
  if (!ANY_NAME_RE.test(item.name)) return null;
  try {
    const u = new URL(item.url);
    return PICTURE_ORIGINS.includes(u.origin) && u.pathname === inlinePath(item.name) ? `${u.origin}${inlinePath(item.name)}` : null;
  } catch {
    return null;
  }
}

export function filterMedia(items: readonly MediaItem[], q: string): MediaItem[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length ? items.filter((i) => words.every((w) => i.name.includes(w))) : [...items];
}

/** A valid file name from the chosen file's own: "Dev Zebra (Photo 2).JPG" becomes "dev-zebra-photo-2.webp". */
export function nameFromFile(fileName: string): string {
  const base = fileName.replace(/\.[A-Za-z0-9]{1,5}$/, '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, NAME_MAX - 5).replace(/-+$/, '');
  return `${base || 'picture'}.webp`;
}

/** The first name that is not taken: name.webp, name-2.webp, name-3.webp... */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const base = name.replace(/\.webp$/, '');
  for (let n = 2; n < 1000; n++) {
    const next = `${base.slice(0, NAME_MAX - 5 - String(n).length - 1)}-${n}.webp`;
    if (!taken.has(next)) return next;
  }
  return name;
}

/** Why this name cannot be used ('' when it can). */
export function nameProblem(name: string, taken: ReadonlySet<string>): string {
  if (!name.trim()) return 'Give the picture a file name.';
  if (!name.endsWith('.webp')) return 'The name must end in .webp';
  if (name.length > NAME_MAX) return `The name can have at most ${NAME_MAX} characters.`;
  if (!UPLOAD_NAME_RE.test(name)) return 'Use lowercase letters, numbers and hyphens only, with no spaces.';
  if (taken.has(name)) return 'A picture already has this name. Choose another.';
  return '';
}

/** "312 KB of 1.5 MB". */
export const sizeLine = (bytes: number, max: number): string => `${kb(bytes)} of ${kb(max)}`;

/** The sentence for a refused upload. */
export function uploadFailure(r: Fail, max = LIBRARY_MAX): string {
  if (r.error === 'name_taken') return 'A picture already has this name. Choose another.';
  if (r.error === 'bad_name') return 'That file name is not available. Use lowercase letters, numbers and hyphens, ending in .webp';
  if (r.error === 'too_large' || r.status === 413) return `The picture is larger than ${kb(max)}.`;
  if (r.error === 'picture_not_allowed') return 'That picture is not allowed here. It may be animated, or carry camera data inside.';
  if (r.error === 'unsupported_type' || r.status === 415) return 'That picture type is not supported.';
  if (r.status === 403) return 'Your role cannot add pictures.';
  if (r.error === 'try_again') return 'The website changed while saving. Press upload again.';
  if (r.error === 'catalog_unavailable' || r.status === 503) return 'The website could not be reached. Nothing was added. Try again in a minute.';
  return serverErrorText(r) ?? 'The picture could not be uploaded.';
}

/** The sentence for a refused delete. `gone`: the picture is no longer there (the list is then simply read again). */
export function deleteFailure(r: Fail): { message: string; gone: boolean } {
  if (r.status === 404 && r.error === 'not_found') return { message: 'That picture is no longer on the website.', gone: true };
  if (r.error === 'in_use') return { message: MEDIA_TEXT.inUse(typeof r.drafts === 'number' && r.drafts > 0 ? Math.round(r.drafts) : 1), gone: false };
  if (r.status === 403) return { message: 'Your role cannot delete pictures.', gone: false };
  if (r.error === 'try_again') return { message: 'The website changed while deleting. Press delete again.', gone: false };
  if (r.error === 'catalog_unavailable' || r.status === 503) return { message: 'The website could not be reached. Nothing was deleted. Try again in a minute.', gone: false };
  return { message: serverErrorText(r) ?? 'The picture could not be deleted.', gone: false };
}
