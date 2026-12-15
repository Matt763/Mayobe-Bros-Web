// Video in the editor (Phase D): the pure parts of the "Video" panel: file names, the site's own ::video line, and the words.
// The conversion itself is in main (src/main/video.ts, ffmpeg); the poster still goes through the one picture module.
import { VIDEO_MAX_BYTES } from '../../shared/media';
import { kb } from './picture';

export type VideoToolsView = { found: boolean; webm: boolean; mp4: boolean; sound: boolean };
export type VideoStateView =
  | { state: 'idle' }
  | { state: 'running'; percent: number; step: string }
  | { state: 'done'; webm: number; mp4: number | null; poster: number; width: number; height: number }
  | { state: 'failed'; error: string; need?: number; max?: number }
  | { state: 'cancelled' };

export const VIDEO_TEXT = Object.freeze({
  open: 'Video',
  title: 'Add a video',
  intro: 'Choose a video from this computer. It is made small for the web (WebM, at most 8 MB), with a poster picture, before it is uploaded.',
  noFfmpeg:
    'Video conversion needs the free program ffmpeg, and it was not found on this computer. Install it first, then restart the app. Ubuntu or Debian: sudo apt install ffmpeg. Windows: winget install ffmpeg. Mac: brew install ffmpeg. Nothing was changed.',
  noEncoder: 'The ffmpeg on this computer cannot make WebM video. Install the full version of ffmpeg (Ubuntu or Debian: sudo apt install ffmpeg), then restart the app. Nothing was changed.',
  choose: 'Choose a video',
  chooseAnother: 'Choose another video',
  notVideo: 'That file is not a video the app can read. Use an MP4, MOV, M4V, WebM, MKV or AVI file.',
  tooBigInput: 'That video file is larger than 2 GB.',
  size480: '480 p (smaller file)',
  size720: '720 p',
  sound: 'Keep the sound',
  caption: 'Caption',
  captionHint: 'Say what the video shows, for people who cannot play it. At least 4 characters.',
  captionRequired: 'Caption is required.',
  convert: 'Make the video',
  converting: 'Making the video',
  cancel: 'Cancel',
  cancelled: 'Cancelled. Nothing was uploaded.',
  add: 'Upload and add to the post',
  uploading: 'Uploading',
  uploaded: 'The video was added to the post.',
  unreadable: 'ffmpeg could not read that video.',
  timeout: 'Making the video took too long and was stopped.',
  failed: 'The video could not be made.',
  uploadFailed: 'The video could not be uploaded.',
  slugFirst: 'Give the post a slug first.',
  noDraft: 'The draft could not be saved yet. Try again.',
  tooBig: (need: number, max: number) => `The video would be ${kb(need)}, and the limit is ${kb(max)}. Try 480 p, or choose a shorter clip.`,
});

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const CAPTION_MIN = 4;
export const CAPTION_MAX = 200;

/** Names already used by videos in the text (assets/video/<name>.webm|mp4|vtt). */
export function videosInBody(body: string): Set<string> {
  const out = new Set<string>();
  for (const m of body.matchAll(/assets\/video\/([a-z0-9]+(?:-[a-z0-9]+)*\.(?:webm|mp4|vtt))/g)) out.add(m[1]);
  return out;
}

/** The names for a new video of the post: `<slug>.webm` and `<slug>-poster.webp`, then `<slug>-2...`; null for a bad slug. */
export function videoNames(slug: string, usedVideos: ReadonlySet<string>, usedPictures: ReadonlySet<string>): { webm: string; poster: string } | null {
  if (!SLUG.test(slug) || slug.length > 60) return null;
  for (let n = 1; n < 100; n++) {
    const stem = n === 1 ? slug : `${slug}-${n}`;
    const webm = `${stem}.webm`;
    const poster = `${stem}-poster.webp`;
    if (!usedVideos.has(webm) && !usedPictures.has(poster)) return { webm, poster };
  }
  return null;
}

/** The caption as the line holds it: one line, no [ or ], trimmed. */
export const cleanCaption = (c: string): string => c.replace(/[\r\n\t]+/g, ' ').replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim();

export function captionProblem(c: string): string {
  const n = [...cleanCaption(c)].length;
  if (n === 0) return VIDEO_TEXT.captionRequired;
  if (n < CAPTION_MIN) return `Caption needs at least ${CAPTION_MIN} characters.`;
  if (n > CAPTION_MAX) return `Caption can have at most ${CAPTION_MAX} characters.`;
  return '';
}

/** The site's own line (scripts/lib/markdown.mjs ::video), on a line of its own. */
export function videoLine(caption: string, webm: string, poster: string): string {
  return `::video[${cleanCaption(caption)}](assets/video/${webm}){poster=assets/posts/${poster}}`;
}

/** The sentence for a failed conversion. */
export function videoFailure(s: Extract<VideoStateView, { state: 'failed' }>): string {
  switch (s.error) {
    case 'no_ffmpeg': return VIDEO_TEXT.noFfmpeg;
    case 'no_encoder': return VIDEO_TEXT.noEncoder;
    case 'unreadable': return VIDEO_TEXT.unreadable;
    case 'timeout': return VIDEO_TEXT.timeout;
    case 'too_big': return typeof s.need === 'number' ? VIDEO_TEXT.tooBig(s.need, typeof s.max === 'number' ? s.max : VIDEO_MAX_BYTES) : VIDEO_TEXT.failed;
    default: return VIDEO_TEXT.failed;
  }
}
