// Sending the author profile to the website after a save (POST /v1/me/site): reading the answer and the sentences the
// profile screen shows. The server answers { state: 'published', commit } | { state: 'unchanged' } | { state: 'waits', why }.
import type { CallResult } from '../../shared/ipc';
import { generalMessage } from './forms';
import { serverErrorText } from './serverErrors';

export const SITE_TEXT = Object.freeze({
  saved: 'Profile saved.',
  sending: 'Sending to the website…',
  unchanged: 'Profile saved. The website already shows it.',
  waitsPublisher: 'Profile saved. It reaches the website with your first published post.',
  waitsNoPage: 'Profile saved. Your author page appears on the website with your first published post.',
  failed: 'Profile saved. The website could not be updated.',
  retry: 'Send to the website',
  retrying: 'Sending…',
  title: 'Your author page',
  /** Said instead of following the build when the person is working on ANOTHER website: the author page is on the first one,
   * and the build of one website is never asked of another. */
  sentElsewhere: 'Profile saved. Your author page is being updated; it shows the change in a few minutes.',
});

export type SiteSync =
  | { state: 'published'; commit: string; slug: string }
  | { state: 'unchanged'; slug: string }
  | { state: 'waits'; why: 'publisher' | 'no_page_yet' };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The answer as a typed value, or null when it is not one of the three shapes (never trusted as sent). */
export function asSiteSync(data: unknown): SiteSync | null {
  if (!isObj(data)) return null;
  const slug = typeof data.slug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.slug) ? data.slug : '';
  if (data.state === 'published' && typeof data.commit === 'string' && /^[0-9a-f]{40}$/.test(data.commit) && slug) return { state: 'published', commit: data.commit, slug };
  if (data.state === 'unchanged' && slug) return { state: 'unchanged', slug };
  if (data.state === 'waits') return { state: 'waits', why: data.why === 'publisher' ? 'publisher' : 'no_page_yet' };
  return null;
}

/** The line that says what happened to the website part of a save. */
export function siteLine(s: SiteSync): string {
  if (s.state === 'unchanged') return SITE_TEXT.unchanged;
  if (s.state === 'waits') return s.why === 'publisher' ? SITE_TEXT.waitsPublisher : SITE_TEXT.waitsNoPage;
  return SITE_TEXT.sending;
}

/** Why the website part failed, one sentence shown after SITE_TEXT.failed. */
export function siteFailure(r: Extract<CallResult, { ok: false }>): string {
  if (r.error === 'try_again') return 'The site changed at the same moment. Try again.';
  if (r.error === 'catalog_unavailable') return 'The site could not be reached. Try again in a minute.';
  return serverErrorText(r) ?? generalMessage(r);
}
