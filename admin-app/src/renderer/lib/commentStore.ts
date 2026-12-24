// The waiting-comment counts for the bell, the sidebar and the Dashboard. The main process keeps them (src/main/commentWatch.ts) and
// tells the window when they move; this store only reads them (cms.commentCounts) and never holds a comment's text.
import { writable } from 'svelte/store';
import type { CommentCounts } from '../../shared/ipc';
import { asCounts } from './comments';
import { ofOneSite } from './sites';

export const commentCounts = writable<CommentCounts>({ state: 'none', pending: 0, needsReply: 0 });

interface Bridge {
  commentCounts(refresh?: boolean): Promise<unknown>;
  on(event: 'app:comments-changed' | 'app:open-comments', cb: () => void): () => void;
}

/** Reads the counts now (`refresh`: ask the server first) into the store. A failure leaves what was there. */
export async function loadCommentCounts(b: Bridge, refresh = false): Promise<void> {
  try {
    commentCounts.set(asCounts(await b.commentCounts(refresh)));
  } catch {
    /* the counts stay as they were */
  }
}

/** Follows the main process: loads once, then on every change. Returns the stop function. */
export function watchCommentCounts(b: Bridge): () => void {
  void loadCommentCounts(b);
  return b.on('app:comments-changed', () => void loadCommentCounts(b));
}

export function clearCommentCounts(): void {
  commentCounts.set({ state: 'none', pending: 0, needsReply: 0 });
}
// The counts are of ONE website. They go to nothing before the page hears of another one (main then sends the new website's),
// so the bell, the menu and the Dashboard never show one website's waiting comments under the other's name.
ofOneSite(clearCommentCounts);
