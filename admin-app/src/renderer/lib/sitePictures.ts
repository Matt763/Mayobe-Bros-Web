// The "Pictures" tab of the Website screen (Phase D): the site's hero, page and category pictures. Pure helpers: reading the server's
// answer, the base64 body, and the sentence for each refusal. The conversion is lib/picture.ts (kind 'hero').
import type { CallResult } from '../../shared/ipc';
import { PICTURE_SPECS, BANNER_RATIO } from '../../shared/media';
import { kb } from './picture';
import { rateLimitedText } from './serverErrors';

export type Slot = { id: string; group: string; label: string; path: string };
export type PictureView = { slots: Slot[]; rev: string };

export const PICTURES_TEXT = Object.freeze({
  tab: 'Pictures',
  title: 'Hero and page pictures',
  subtitle: 'The big pictures at the top of pages and categories. A picture you choose is made small for the web, keeping its quality, before it goes up.',
  loadFailed: 'The pictures could not be loaded.',
  choose: 'Choose a picture',
  change: 'Change picture',
  chosenHint: 'Wider than tall, at least 1280 px wide. JPEG, PNG or WebP, up to 10 MB.',
  publish: 'Publish this picture',
  publishing: 'Publishing',
  cancel: 'Cancel',
  unchanged: 'That picture is already on the site.',
  shapeBad: `The picture must be a banner: between ${BANNER_RATIO.min} and ${BANNER_RATIO.max} times wider than tall.`,
  inUse: 'That picture is already used on another place of the site.',
  liveChanged: 'These pictures changed on the website while you worked. The list shows what is live now. Choose the picture again.',
  empty: 'No pictures to show.',
});

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const plain = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').slice(0, max) : '');

/** The server's answer to GET /v1/site/pictures (or the live list of a 409), or null when it is not what it should be. */
export function asPictureView(v: unknown): PictureView | null {
  if (!isObj(v) || !Array.isArray(v.slots) || typeof v.rev !== 'string') return null;
  const slots: Slot[] = [];
  for (const s of v.slots.slice(0, 500)) {
    if (!isObj(s)) continue;
    const id = plain(s.id, 200);
    const path = plain(s.path, 300);
    if (!/^(?:hero|cat):[A-Za-z0-9/_.-]+$/.test(id) || !/^assets\/[A-Za-z0-9/_.-]+$/.test(path)) continue;
    slots.push({ id, group: plain(s.group, 80) || 'Pages', label: plain(s.label, 120) || id, path });
  }
  return { slots, rev: plain(v.rev, 64) };
}

/** The slots by group, in the order the server sent them. */
export function groupSlots(slots: readonly Slot[]): Array<{ group: string; slots: Slot[] }> {
  const out: Array<{ group: string; slots: Slot[] }> = [];
  for (const s of slots) {
    let g = out.find((x) => x.group === s.group);
    if (!g) out.push((g = { group: s.group, slots: [] }));
    g.slots.push(s);
  }
  return out;
}

/** WebP bytes as base64 (chunked: no huge argument list). */
export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Is the converted picture a banner the server will take? */
export const isBanner = (w: number, h: number): boolean => h > 0 && w / h >= BANNER_RATIO.min && w / h <= BANNER_RATIO.max;

const REASON: Record<string, string> = {
  too_large: `The picture is over ${kb(PICTURE_SPECS.hero.maxBytes)}.`,
  bad_file: 'The server could not read the picture as a WebP.',
  not_allowed: 'The server does not accept that kind of picture.',
  too_wide: `The picture is wider than ${PICTURE_SPECS.hero.maxSide} px.`,
  too_small: `The picture is narrower than ${PICTURE_SPECS.hero.minWidth} px.`,
  bad_shape: PICTURES_TEXT.shapeBad,
};

/** The sentence for a refused save; `live` is set on a 409 live_changed. */
export function pictureFailure(r: Extract<CallResult, { ok: false }>): { message: string; live: PictureView | null } {
  if (r.error === 'rate_limited' || r.status === 429) return { message: rateLimitedText(r.retryAfter), live: null };
  if (r.error === 'live_changed') return { message: PICTURES_TEXT.liveChanged, live: asPictureView({ slots: r.live, rev: r.rev }) };
  if (r.error === 'picture_in_use') return { message: PICTURES_TEXT.inUse, live: null };
  if (r.error === 'picture_invalid') {
    const why = typeof r.reason === 'string' ? REASON[r.reason] ?? 'The server did not accept the picture.' : 'The server did not accept the picture.';
    const size = typeof r.size === 'number' && typeof r.max === 'number' && r.reason === 'too_large' ? ` It is ${kb(r.size)}; the limit is ${kb(r.max)}.` : '';
    return { message: why + size, live: null };
  }
  if (r.error === 'forbidden') return { message: 'Only the owner and admins can change these pictures.', live: null };
  if (r.error === 'network' || r.error === 'timeout') return { message: 'The server could not be reached. Try again.', live: null };
  return { message: 'The picture could not be published. Try again.', live: null };
}
