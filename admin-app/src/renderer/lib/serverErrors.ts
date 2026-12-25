// The server's refusals for drafts, pictures and publishing, as plain sentences (hardening of 2026-12-14). One table, used by
// autosave, the picture upload and the publish dialog. No "Sorry", no "Please", no exclamation marks (wording.test.ts).
// Field messages (fields.<key>) come from the server already as plain text and are shown on the matching field.
import type { CallResult } from '../../shared/ipc';

type Fail = Extract<CallResult, { ok: false }>;

export const SERVER_TEXT = Object.freeze({
  too_many_drafts: 'You have too many drafts. Delete one first.',
  draft_exists: 'Someone else has an open draft of this post. Your text is kept on this computer.',
  too_many_pictures: 'This post has too many pictures.',
  pictures_too_large: 'The pictures of this post are too large together.',
  unsupported_type: 'That picture type is not supported.',
  picture_not_allowed: 'That picture is not allowed here.',
  bad_name: 'That file name is not available.',
  blocked: 'This change cannot be published from the app.',
  unsupported_media_type: 'The server did not accept the request. Update the app.',
  notice_unavailable: 'The security alert could not be sent, so nothing was changed. Try again later.',
  too_many_passkeys: 'You have the most passkeys allowed. Remove one first.',
  passkeys_off: 'Passkeys are not switched on yet.',
  passkeys_misconfigured: 'Passkeys are not set up correctly on the server.',
  draftChanged: 'This post changed after you opened it. Reload it to see the changes.',
} as const);

/** "Too many requests. Try again in N seconds." from the Retry-After answer (whole seconds, 1 to 3600). */
export function rateLimitedText(retryAfter: unknown): string {
  const n = typeof retryAfter === 'number' && Number.isFinite(retryAfter) ? Math.min(3600, Math.max(1, Math.ceil(retryAfter))) : 60;
  return `Too many requests. Try again in ${n} second${n === 1 ? '' : 's'}.`;
}

/** The sentence for a refusal that has an id of its own here, or null for any other answer. */
export function serverErrorText(r: Fail): string | null {
  if (r.error === 'rate_limited' || (r.status === 429 && r.error === 'http_429')) return rateLimitedText(r.retryAfter);
  if (r.error === 'draft_changed') return SERVER_TEXT.draftChanged;
  if (Object.prototype.hasOwnProperty.call(SERVER_TEXT, r.error) && r.error !== 'draftChanged') return SERVER_TEXT[r.error as keyof typeof SERVER_TEXT];
  return null;
}
