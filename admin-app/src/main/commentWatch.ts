// The comment notifier (Phase C). While a person is signed in and the app is unlocked, main asks the server's comment feed every
// 60 seconds (polling, not push: nothing is heard while the app is closed), keeps the counts of what waits (held comments and
// questions with no Team reply) for the bell, the sidebar and the dock badge, and asks the operating system for one notice when
// something new arrived. The notice says "New comment on <post title>" or "N new comments" and nothing else: never the commenter's
// name or the text (a notice can be read by anyone at the screen). Plain Node: no 'electron' import, so the tests run without it.
//
// Rules kept here:
//  - nothing is asked while signed out or locked; a sign-out forgets the person;
//  - only owner and admin ask (a publisher is `none` and nothing is sent); a 403 ends asking until the next sign-in;
//  - 3 failures in a row slow the asking to every 5 minutes; a success brings back 60 seconds; a 401 is never retried in a loop
//    (the api layer has already locked or signed the app out);
//  - the cursor (the newest comment id already seen) is kept per person in memory and in a small file, so a restart never shows a
//    comment twice; the first ask on a computer is a baseline and shows nothing old;
//  - a notice that cannot be shown never stops the asking.
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import type { CallResult, CommentCounts } from '../shared/ipc';

export const POLL_MS = 60_000;
export const SLOW_MS = 5 * 60_000;
export const SLOW_AFTER = 3;
export const TICK_MS = 5_000;
const MAX_PAGES = 5; // feed pages (50 comments each) read in one go
const MAX_PEOPLE = 20;

/** The asking interval: 60 s. MB_COMMENT_POLL_MS (200 to 600000) is honoured only by an app that is not packaged (tests). */
export function pollEvery(env: string | undefined, packaged: boolean): number {
  if (packaged || !env) return POLL_MS;
  const n = Number(env);
  return Number.isInteger(n) && n >= 200 && n <= 600_000 ? n : POLL_MS;
}

/** The words of the operating system's notice. It reads only the number and the post title (the site's own text), never a name or text. */
export function notificationText(rows: ReadonlyArray<{ postTitle?: unknown }>, total: number = rows.length): string {
  if (total === 1) {
    const t = typeof rows[0]?.postTitle === 'string' ? rows[0].postTitle.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim() : '';
    const short = [...t].length > 80 ? `${[...t].slice(0, 79).join('')}…` : t;
    return short ? `New comment on ${short}` : 'New comment on the website';
  }
  return `${total} new comments`;
}

/** Cursors by person: { "<user id>": newest comment id seen }. A missing or damaged file is no cursors. */
export function readCursors(path: string): Record<string, number> {
  try {
    if (statSync(path).size > 4096) return {};
    const v = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    const out: Record<string, number> = {};
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
        if (/^[0-9]{1,12}$/.test(k) && Number.isSafeInteger(n) && (n as number) >= 0) out[k] = n as number;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Written to a new temporary file and renamed over the old one, so a crash never leaves half a file. True when written. */
export function writeCursors(path: string, map: Record<string, number>): boolean {
  const keep = Object.entries(map).slice(-MAX_PEOPLE);
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(keep)), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
    return true;
  } catch {
    try {
      unlinkSync(tmp);
    } catch {
      /* never created */
    }
    return false;
  }
}

const NONE: CommentCounts = { state: 'none', pending: 0, needsReply: 0 };
const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

type FeedRow = { id: number; status: string; postTitle: string };
type Feed = { rows: FeedRow[]; latest: number; more: boolean; pending: number; needsReply: number };

/** The feed answer, read defensively; null when it is not one. */
export function readFeed(data: unknown): Feed | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (!Array.isArray(d.rows) || !whole(d.latest)) return null;
  const rows: FeedRow[] = [];
  for (const r of d.rows.slice(0, 50)) {
    const x = r as Record<string, unknown> | null;
    if (!x || !whole(x.id) || x.id < 1 || typeof x.status !== 'string') continue;
    rows.push({ id: x.id, status: x.status, postTitle: typeof x.postTitle === 'string' ? x.postTitle : '' });
  }
  const c = (d.counts ?? {}) as Record<string, unknown>;
  return { rows, latest: d.latest, more: d.more === true, pending: whole(c.pending) ? c.pending : 0, needsReply: whole(c.needsReply) ? c.needsReply : 0 };
}

export interface WatchDeps {
  call: (name: 'me.get' | 'comments.feed', params?: Record<string, unknown>) => Promise<CallResult>;
  state: () => { signedIn: boolean; locked: boolean };
  now?: () => number;
  /** Shows the operating system's notice with exactly this text. May throw: a failure never stops the asking. */
  notify: (text: string) => void;
  /** The counts moved (or the state did): tell the windows and the dock badge. */
  onChange: (counts: CommentCounts) => void;
  readCursors?: () => Record<string, number>;
  writeCursors?: (map: Record<string, number>) => unknown;
  pollMs?: number;
  tickMs?: number;
  /** Runs `fn` every `ms`; returns the stop function. Default: setInterval (unref'd). */
  every?: (fn: () => void, ms: number) => () => void;
}

export function createCommentWatch(deps: WatchDeps) {
  const now = deps.now ?? Date.now;
  const pollMs = deps.pollMs ?? POLL_MS;
  const tickMs = deps.tickMs ?? TICK_MS;
  let counts: CommentCounts = NONE;
  let user: { id: string; off: boolean } | null = null;
  let cursors: Record<string, number> | null = null;
  let failures = 0;
  let nextAt = 0;
  let running: Promise<void> | null = null;
  let stopEvery: (() => void) | null = null;

  const setCounts = (next: CommentCounts) => {
    if (next.state === counts.state && next.pending === counts.pending && next.needsReply === counts.needsReply) return;
    counts = next;
    try {
      deps.onChange(counts);
    } catch {
      /* a window that is gone */
    }
  };

  function forget() {
    user = null;
    cursors = null;
    failures = 0;
    nextAt = 0;
    setCounts(NONE);
  }

  function failed(r: Extract<CallResult, { ok: false }>) {
    if (r.status === 423 || r.status === 401) { nextAt = now() + pollMs; return; } // locked or signed out: the api has dealt with it, never a loop
    if (r.status === 403) { // a role without comments (or a server that refuses): asking ends until the next sign-in
      if (user) user.off = true;
      setCounts(NONE);
      return;
    }
    if (r.status === 503 && r.error === 'comments_off') { nextAt = now() + SLOW_MS; setCounts({ state: 'not_connected', pending: 0, needsReply: 0 }); return; }
    failures += 1;
    nextAt = now() + (failures >= SLOW_AFTER ? SLOW_MS : pollMs);
    if (failures >= SLOW_AFTER) setCounts({ state: 'unavailable', pending: counts.pending, needsReply: counts.needsReply });
  }

  async function who(): Promise<boolean> {
    const r = await deps.call('me.get');
    if (!r.ok) { failed(r); return false; }
    const d = (r.data ?? {}) as Record<string, unknown>;
    const id = typeof d.id === 'number' || typeof d.id === 'string' ? String(d.id) : '';
    if (!/^[0-9]{1,12}$/.test(id)) { failed({ ok: false, status: 0, error: 'bad_answer' }); return false; }
    user = { id, off: d.role !== 'owner' && d.role !== 'admin' };
    if (user.off) setCounts(NONE);
    return true;
  }

  async function poll(): Promise<void> {
    if (!user && !(await who())) return;
    if (!user || user.off) return;
    cursors ??= deps.readCursors ? deps.readCursors() : {};
    let cursor: number | undefined = cursors[user.id];
    const fresh: FeedRow[] = [];
    let last: Feed | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await deps.call('comments.feed', cursor === undefined ? {} : { since: cursor });
      if (!r.ok) { failed(r); if (last) break; return; }
      const feed = readFeed(r.data);
      if (!feed) { failed({ ok: false, status: 0, error: 'bad_answer' }); if (last) break; return; }
      last = feed;
      if (cursor === undefined) { cursor = feed.latest; break; } // the first ask on this computer: a baseline, nothing old is announced
      for (const row of feed.rows) if (row.status === 'pending' || row.status === 'approved') fresh.push(row);
      cursor = feed.more && feed.rows.length ? feed.rows[feed.rows.length - 1].id : Math.max(cursor, feed.latest);
      if (!feed.more) break;
    }
    if (!last) return;
    failures = 0;
    nextAt = now() + pollMs;
    setCounts({ state: 'ok', pending: last.pending, needsReply: last.needsReply });
    if (fresh.length) {
      try {
        deps.notify(notificationText(fresh, fresh.length));
      } catch {
        /* the notice is a courtesy: the counts and the next ask go on */
      }
    }
    if (cursor !== undefined && cursors[user.id] !== cursor) {
      cursors[user.id] = cursor;
      try {
        deps.writeCursors?.(cursors);
      } catch {
        /* the cursor stays in memory */
      }
    }
  }

  /** One check of the clock and the session: asks the server when it is time. Never throws. */
  async function tick(force = false): Promise<void> {
    if (running) return running;
    const st = deps.state();
    if (!st.signedIn) { if (user || counts.state !== 'none') forget(); return; }
    if (st.locked) return; // nothing is asked while locked; the counts stay as they were
    if (!force && now() < nextAt) return;
    running = poll().catch(() => failed({ ok: false, status: 0, error: 'network' })).finally(() => { running = null; });
    return running;
  }

  return {
    /** Starts the heartbeat (every few seconds it checks the session and whether the next ask is due). */
    start(): void {
      if (stopEvery) return;
      stopEvery = deps.every
        ? deps.every(() => void tick(), tickMs)
        : (() => {
            const h = setInterval(() => void tick(), tickMs);
            (h as { unref?: () => void }).unref?.();
            return () => clearInterval(h);
          })();
      void tick();
    },
    stop(): void {
      stopEvery?.();
      stopEvery = null;
      forget();
    },
    tick,
    counts: (): CommentCounts => counts,
    /** Asks again now (after an action on the Comments screen) and answers the new counts. */
    async refresh(): Promise<CommentCounts> {
      await tick(true);
      return counts;
    },
  };
}
