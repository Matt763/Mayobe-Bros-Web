// ONE list of posts for the whole app (GET /v1/posts): the Dashboard, Posts, the Calendar and the Ctrl+K palette all
// read it. It is asked once per sign-in and reused; Posts asks again when it opens or an editor closes (`force`), and
// sign-out empties it (the next person never sees it). Two screens asking at once share one request; an answer that
// arrives after a newer request (or after sign-out) is dropped. A failed load keeps the rows loaded before it.
// The factory is pure (the request is passed in), so it is unit tested; lib/postsStore.ts holds the app's one loader.
import { writable, get, type Readable } from 'svelte/store';
import type { CallResult } from '../../shared/ipc';
import { asRows, newestFirst, type PostRow } from './posts';

export type LoadState = 'idle' | 'loading' | 'ready' | 'error';

export interface PostsLoader {
  rows: Readable<PostRow[]>;
  state: Readable<LoadState>;
  /** Loads unless already loaded (or loading); `force` asks the server again. Resolves when the newest request ends. */
  load(opts?: { force?: boolean }): Promise<void>;
  reset(): void;
}

export function createPostsLoader(request: () => Promise<CallResult>): PostsLoader {
  const rows = writable<PostRow[]>([]);
  const state = writable<LoadState>('idle');
  let gen = 0;
  let inflight: Promise<void> | null = null;

  function load(opts: { force?: boolean } = {}): Promise<void> {
    if (!opts.force) {
      if (get(state) === 'ready') return Promise.resolve();
      if (inflight) return inflight;
    }
    const my = ++gen;
    state.set('loading');
    const p: Promise<void> = request()
      .catch((): CallResult => ({ ok: false, status: 0, error: 'bad_arguments' }))
      .then(async (r) => {
        if (my !== gen) return inflight && inflight !== p ? inflight : undefined; // a newer request (or sign-out) won
        if (r.ok) {
          rows.set(newestFirst(asRows(r.data)));
          state.set('ready');
        } else {
          state.set('error');
        }
      })
      .finally(() => {
        if (inflight === p) inflight = null;
      });
    inflight = p;
    return p;
  }

  function reset() {
    gen++;
    inflight = null;
    rows.set([]);
    state.set('idle');
  }

  return { rows: { subscribe: rows.subscribe }, state: { subscribe: state.subscribe }, load, reset };
}

/** Which post to open: a slug, or a row's identity. A draft id wins (a new draft usually has no address yet, so two
 * drafts can share the empty slug); an empty slug alone identifies nothing. */
export type PostWant = string | { slug?: string; draftId?: string };

/** The row to open ("Open post" on the bell, the Dashboard, the Calendar, the quality report): by draft id when given,
 * else by slug with its open draft first; never a read-only row. When the list is not loaded yet (or failed), it waits
 * for the shared load first; `onWait(true)` / `onWait(false)` frame that wait so the screen can say "Loading posts".
 * Null: nothing to open. */
export async function findPost(loader: PostsLoader, want: PostWant, onWait?: (waiting: boolean) => void): Promise<PostRow | null> {
  const { slug = '', draftId } = typeof want === 'string' ? { slug: want } : want;
  const pick = () => {
    if (draftId) return get(loader.rows).find((r) => r.draftId === draftId && !r.readOnly) ?? null;
    if (!slug) return null;
    const rows = get(loader.rows).filter((r) => r.slug === slug && !r.readOnly);
    return rows.find((r) => r.draftId) ?? rows[0] ?? null;
  };
  const now = pick();
  if (now || get(loader.state) === 'ready') return now;
  onWait?.(true);
  try {
    await loader.load();
  } finally {
    onWait?.(false);
  }
  return pick();
}
