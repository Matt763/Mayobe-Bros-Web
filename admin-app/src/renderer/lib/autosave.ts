// Autosave of one draft. Every change is kept at once on this computer (localStorage, key mb-admin-draft-<id>) and
// sent to the server 3 s after the last change; the stored copy goes only when the server has confirmed the text it
// holds. When the server cannot be reached the copy stays and the save is tried again when the network is back (and
// every 15 s); a session that ends while typing leaves the copy for after the next sign-in (Review Focus 3). A save
// that meets a newer version (409 newer_version) stops automatic saves until the person picks Reload or Keep mine.
// A new post has no server draft yet: its copy is kept under mb-admin-draft-new (with its request key) and moved to
// mb-admin-draft-<id> by setId() when the server has made the draft.
import { writable, type Readable } from 'svelte/store';
import type { CallResult } from '../../shared/ipc';
import { serverErrorText } from './serverErrors';

export type SaveStatus = 'saved' | 'saving' | 'offline' | 'conflict' | 'error';

export const AUTOSAVE_TEXT = Object.freeze({
  saved: 'Saved',
  saving: 'Saving',
  offline: 'Not saved yet. Kept on this computer.',
  conflict: 'A newer version was saved on another computer.',
  error: 'Not saved.',
  restored: 'Restored text that was not saved yet.',
  notOpen: 'This draft is no longer open. It was published or closed.',
  signOut: 'Unsaved changes on this computer will be lost. Sign out?',
  leave: 'Unsaved changes stay on this computer and are saved the next time this post is opened. Leave?',
});

export const KEY_PREFIX = 'mb-admin-draft-';
/** Every key of a kept draft starts with one of these: the first website's (the keys from before there were several websites)
 * and every other website's (mb-admin-draft@<site>:, lib/sites.ts draftPrefix). */
const ALL_PREFIXES = [KEY_PREFIX, 'mb-admin-draft@'];
let prefixNow = KEY_PREFIX;
/** The website whose drafts are read and written from now on (stores.ts sets it whenever the chosen website changes). */
export function setDraftPrefix(prefix: string): void {
  prefixNow = ALL_PREFIXES.some((p) => prefix.startsWith(p)) ? prefix : KEY_PREFIX;
}
export const storageKey = (draftId: string) => `${prefixNow}${draftId}`;
/** The id a new post is kept under until the server has made its draft. */
export const NEW_DRAFT = 'new';

/** The part of window.localStorage this module uses (a test passes its own). */
export interface KeyValueStore {
  readonly length: number;
  key(i: number): string | null;
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

export interface Snapshot {
  data: Record<string, unknown>;
  body: string;
  slug?: string;
}

/** What is kept on this computer: the text and the server rev it was made on, and whose it is. */
export interface Stored extends Snapshot {
  v: 1;
  userId: number;
  rev: number;
  at: number;
  /** A new post's request key (sent with the create, so a create sent twice makes one draft). */
  clientKey?: string;
  /** A published post with no draft yet: the version (blob id) the text was written on; '' while a newer one is asked about. */
  base?: string;
}

const defaultStore = (): KeyValueStore | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

export function readStored(storage: KeyValueStore | null, draftId: string): Stored | null {
  try {
    const raw = storage?.getItem(storageKey(draftId));
    if (!raw) return null;
    const s = JSON.parse(raw) as Stored;
    if (s?.v !== 1 || typeof s.body !== 'string' || typeof s.rev !== 'number' || typeof s.userId !== 'number' || typeof s.data !== 'object' || !s.data) return null;
    return s;
  } catch {
    return null;
  }
}

/** A published post has a draft by now (the answer that said so was lost, or somebody else made it), and this person's text is
 * still kept under the post's own key (`liveId`): it moves under the draft, so opening the draft brings it back. On the untouched
 * draft of the version it was written on (`written`) it is restored; on any other the person is asked (rev 0 is older than all). */
export function adoptLiveCopy(storage: KeyValueStore | null, liveId: string, d: { id: string; rev: number; baseBlob: string | null }, userId: number, written: string | null): void {
  const kept = readStored(storage, liveId);
  if (!storage || !kept || kept.userId !== userId) return;
  if (readStored(storage, d.id)?.userId === userId) return; // a copy of the draft itself is newer
  const same = d.rev === 1 && !!written && written === d.baseBlob;
  try {
    storage.setItem(storageKey(d.id), JSON.stringify({ ...kept, rev: same ? d.rev : 0 }));
    storage.removeItem(storageKey(liveId));
  } catch {
    /* storage refused: the copy stays where it was */
  }
}

function draftKeys(storage: KeyValueStore): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k && ALL_PREFIXES.some((p) => k.startsWith(p))) keys.push(k); // of every website: a sign-out warns about all of them
  }
  return keys;
}

/** Whether any draft text is kept on this computer that the server has not confirmed. */
export function hasUnsaved(storage: KeyValueStore | null = defaultStore()): boolean {
  return !!storage && draftKeys(storage).length > 0;
}

/** Removes every mb-admin-draft-* key (explicit sign-out after the warning). */
export function clearAllDrafts(storage: KeyValueStore | null = defaultStore()): void {
  if (!storage) return;
  for (const k of draftKeys(storage)) storage.removeItem(k);
}

const sameText = (a: Snapshot, b: Snapshot) => a.body === b.body && JSON.stringify(a.data) === JSON.stringify(b.data) && (a.slug ?? '') === (b.slug ?? '');

/**
 * When a draft opens: 'server' (nothing of this person's is stored), 'same' (stored text equals the server's: drop
 * it), 'restore' (made on the server's rev: show it and save it) or 'conflict' (made on an older rev: someone saved
 * since; ask Reload or Keep mine).
 */
/** Where restored text first differs from the server's copy (the editor puts the cursor there and shows it), or null
 * when both are the same. */
export function firstChange(server: string, restored: string): number | null {
  if (server === restored) return null;
  const n = Math.min(server.length, restored.length);
  let i = 0;
  while (i < n && server[i] === restored[i]) i++;
  return i;
}

export function restorePlan(stored: Stored | null, server: Snapshot & { rev: number }, userId: number): 'server' | 'same' | 'restore' | 'conflict' {
  if (!stored || stored.userId !== userId) return 'server';
  if (sameText(stored, server)) return 'same';
  return stored.rev < server.rev ? 'conflict' : 'restore';
}

export interface AutosaveOptions {
  /** The server rev the editor's text starts from. */
  rev: number;
  userId: number;
  /** Sends one save (PUT /v1/drafts/:id); answers the call's result. */
  save: (s: Snapshot & { rev: number }) => Promise<CallResult>;
  storage?: KeyValueStore | null;
  /** Calls back when the network is back (window 'online'). */
  online?: { on(cb: () => void): () => void };
  delay?: number;
  retryMs?: number;
  /** A new post's request key, kept with the copy. */
  clientKey?: string;
  /** A published post: the version its text was written on, kept with the copy. */
  base?: string | null;
}

export interface Autosave {
  change(s: Snapshot): void;
  /** Saves now; answers whether the server holds the latest text afterwards. */
  flush(): Promise<boolean>;
  status: Readable<SaveStatus>;
  /** The server's rev after a 409 newer_version, until Reload or Keep mine. */
  conflict: Readable<{ rev: number } | null>;
  /** The message (and field messages) of a save the server refused. */
  problem: Readable<{ message: string; fields?: Record<string, string> } | null>;
  /** Keep mine: save this text over the newer version. */
  keepMine(): Promise<boolean>;
  /** Reload: forget this computer's copy (the editor then reads the server's version). */
  discard(): void;
  /** Opened with a conflict found at start (restorePlan 'conflict'). */
  startConflict(serverRev: number, s: Snapshot): void;
  rev(): number;
  /** Whether a change is waiting to be confirmed by the server. */
  pending(): boolean;
  /** The server made the draft: the stored copy moves to the draft's own key (a new post). */
  setId(id: string): void;
  /** Stops timers and listeners; the stored copy stays. */
  dispose(): void;
}

const browserOnline = {
  on(cb: () => void) {
    if (typeof window === 'undefined') return () => {};
    window.addEventListener('online', cb);
    return () => window.removeEventListener('online', cb);
  },
};

const OFFLINE_ERRORS = new Set(['network', 'timeout']);

export function autosave(firstId: string, opts: AutosaveOptions): Autosave {
  let draftId = firstId;
  // An editor belongs to the website it was opened on for as long as it lives: its keys are made from the prefix of THAT
  // moment, never from the one of now. So a save that ends, or a key pressed, after the person changed website can neither
  // write under the other website nor remove the other website's kept text (which may sit under the same draft id, or "new").
  const prefix = prefixNow;
  const keyOf = (id: string) => `${prefix}${id}`;
  const storage = opts.storage === undefined ? defaultStore() : opts.storage;
  const delay = opts.delay ?? 3000;
  const retryMs = opts.retryMs ?? 15_000;
  const status = writable<SaveStatus>('saved');
  const conflict = writable<{ rev: number } | null>(null);
  const problem = writable<{ message: string; fields?: Record<string, string> } | null>(null);
  let rev = opts.rev;
  let latest: Snapshot | null = null; // the newest text not yet confirmed
  let version = 0; // bumps on every change
  let timer: ReturnType<typeof setTimeout> | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<boolean> | null = null;
  let blocked = false; // a conflict is open
  let disposed = false;

  const store = () => {
    if (!latest || !storage) return;
    // while a newer version is being asked about, the copy says "older": closing the app must not turn the question into a yes
    const s: Stored = { v: 1, userId: opts.userId, rev: blocked ? 0 : rev, data: latest.data, body: latest.body, at: Date.now() };
    if (latest.slug !== undefined) s.slug = latest.slug;
    if (opts.clientKey) s.clientKey = opts.clientKey;
    if (opts.base) s.base = blocked ? '' : opts.base;
    try {
      storage.setItem(keyOf(draftId), JSON.stringify(s));
    } catch {
      /* storage full or refused: the server save still runs */
    }
  };
  const unstore = () => {
    try {
      storage?.removeItem(keyOf(draftId));
    } catch {
      /* nothing kept */
    }
  };
  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const clearRetry = () => {
    if (retry) clearTimeout(retry);
    retry = null;
  };
  const offOnline = (opts.online ?? browserOnline).on(() => {
    if (!disposed && latest && !blocked) void run();
  });

  async function sendOnce(): Promise<boolean> {
    if (!latest) return true;
    const sent = version;
    const snap = latest;
    const payload: Snapshot & { rev: number } = { data: snap.data, body: snap.body, rev };
    if (snap.slug !== undefined) payload.slug = snap.slug;
    status.set('saving');
    let r: CallResult;
    try {
      r = await opts.save(payload);
    } catch {
      r = { ok: false, status: 0, error: 'bad_arguments' };
    }
    if (r.ok) {
      const next = (r.data as { rev?: unknown } | null)?.rev;
      if (typeof next === 'number') rev = next;
      problem.set(null);
      if (version === sent) {
        latest = null;
        unstore();
        status.set('saved');
        return true;
      }
      store(); // the newer text stays, now on the new rev
      return false;
    }
    if (r.status === 409 && r.error === 'newer_version') {
      blocked = true;
      store();
      conflict.set({ rev: typeof r.rev === 'number' ? r.rev : rev });
      status.set('conflict');
      return false;
    }
    if (r.status === 409 && r.error === 'not_open') {
      problem.set({ message: AUTOSAVE_TEXT.notOpen });
      status.set('error');
      return false;
    }
    if (r.status === 422 && r.fields) {
      const fields = r.fields;
      problem.set({ message: Object.values(fields)[0] ?? AUTOSAVE_TEXT.error, fields });
      status.set('error');
      return false;
    }
    // a refusal with its own sentence (too many drafts, too many pictures, rate limit...): said plainly, the text stays on this computer
    const own = r.status >= 400 && r.status < 500 && r.status !== 401 ? serverErrorText(r) : null;
    if (own) {
      problem.set({ message: own });
      status.set('error');
      return false;
    }
    // network, timeout, a server that is down, a session that ended (401: the app signs out): keep and try again
    status.set('offline');
    if (!disposed && (r.status === 0 || r.status >= 500 || OFFLINE_ERRORS.has(r.error))) {
      clearRetry();
      retry = setTimeout(() => {
        retry = null;
        if (!disposed && latest && !blocked) void run();
      }, retryMs);
    }
    return false;
  }

  /** One save at a time; a change during a save is sent right after it. A closed editor (dispose) sends nothing more: the
   * save on its way ends, and text that came after it stays on this computer for the next time the post is opened. */
  function run(): Promise<boolean> {
    clearTimer();
    if (blocked || disposed) return Promise.resolve(false);
    if (inFlight) return inFlight.then(() => (disposed ? !latest : latest && !blocked ? run() : !latest));
    inFlight = sendOnce().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  return {
    change(s) {
      latest = { data: s.data, body: s.body, ...(s.slug !== undefined ? { slug: s.slug } : {}) };
      version++;
      store();
      if (blocked || disposed) return; // kept on this computer (store, above); a closed editor starts no save
      status.set('saving');
      clearTimer();
      clearRetry();
      timer = setTimeout(() => void run(), delay);
    },
    async flush() {
      if (!latest) return !inFlight || (await inFlight);
      return run();
    },
    status,
    conflict,
    problem,
    async keepMine() {
      let c: { rev: number } | null = null;
      conflict.subscribe((v) => (c = v))();
      if (c) rev = (c as { rev: number }).rev;
      blocked = false;
      conflict.set(null);
      store();
      return run();
    },
    discard() {
      clearTimer();
      clearRetry();
      latest = null;
      blocked = false;
      conflict.set(null);
      problem.set(null);
      unstore();
      status.set('saved');
    },
    startConflict(serverRev, s) {
      latest = { ...s };
      version++;
      blocked = true;
      conflict.set({ rev: serverRev });
      status.set('conflict');
    },
    rev: () => rev,
    pending: () => latest !== null,
    setId(id) {
      if (id === draftId) return;
      try {
        const raw = storage?.getItem(keyOf(draftId));
        if (raw) storage!.setItem(keyOf(id), raw);
        storage?.removeItem(keyOf(draftId));
      } catch {
        /* storage refused: the next change stores the text under the new key */
      }
      draftId = id;
    },
    dispose() {
      disposed = true;
      clearTimer();
      clearRetry();
      offOnline();
    },
  };
}
