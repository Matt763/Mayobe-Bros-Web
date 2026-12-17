// The last publish made from this computer, per person (localStorage key mb-admin-last-publish, an object keyed by the
// user id): the commit, the post's title and slug and when it went out. BuildStatus remembers it after the commit; a
// `live` status clears it (and keeps when and what went live, for the Dashboard's Last publish card). The Dashboard
// asks the status route once on opening; a `failed` status is the alert (Needs you, the bell). One person never reads
// another's entry. Pure apart from the storage passed in, so it is unit tested.
import { writable } from 'svelte/store';
import type { Status } from './publish';

export const LAST_PUBLISH_KEY = 'mb-admin-last-publish';
export type LastPublish = { oid: string; title: string; slug: string; at: number };
export type LastLive = { title: string; slug: string; at: number };
export type PublishAlert = { text: string; slug: string };
type Entry = { last?: LastPublish; live?: LastLive };
type KeyStore = { getItem(k: string): string | null; setItem(k: string, v: string): void };

const OID_RE = /^[0-9a-f]{40}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const store = (s?: KeyStore): KeyStore | undefined => s ?? (typeof localStorage === 'undefined' ? undefined : localStorage);

function readAll(s?: KeyStore): Record<string, Entry> {
  try {
    const v = JSON.parse(store(s)?.getItem(LAST_PUBLISH_KEY) ?? '{}');
    return isObj(v) ? (v as Record<string, Entry>) : {};
  } catch {
    return {};
  }
}

function writeEntry(userId: number, e: Entry, s?: KeyStore): void {
  const all = readAll(s);
  if (e.last || e.live) all[String(userId)] = e;
  else delete all[String(userId)];
  try {
    store(s)?.setItem(LAST_PUBLISH_KEY, JSON.stringify(all));
  } catch {
    /* storage off: the alert then lasts until the app closes */
  }
}

const entry = (userId: number, s?: KeyStore): Entry => {
  const e = readAll(s)[String(userId)];
  return isObj(e) ? e : {};
};

export function rememberPublish(userId: number, v: LastPublish, s?: KeyStore): void {
  writeEntry(userId, { ...entry(userId, s), last: { oid: v.oid, title: v.title, slug: v.slug, at: v.at } }, s);
}

export function readLastPublish(userId: number, s?: KeyStore): LastPublish | null {
  const l = entry(userId, s).last as unknown;
  if (!isObj(l) || typeof l.oid !== 'string' || !OID_RE.test(l.oid) || typeof l.title !== 'string' || typeof l.slug !== 'string' || typeof l.at !== 'number') return null;
  return { oid: l.oid, title: l.title, slug: l.slug, at: l.at };
}

/** The publish went live (at `liveAt`): no alert any more; what went live and when is kept for the Last publish card. */
export function clearLastPublish(userId: number, liveAt: number = Date.now(), s?: KeyStore): void {
  const e = entry(userId, s);
  const last = readLastPublish(userId, s);
  writeEntry(userId, last ? { live: { title: last.title, slug: last.slug, at: liveAt } } : { live: e.live }, s);
}

export function readLastLive(userId: number, s?: KeyStore): LastLive | null {
  const l = entry(userId, s).live as unknown;
  if (!isObj(l) || typeof l.title !== 'string' || typeof l.slug !== 'string' || typeof l.at !== 'number') return null;
  return { title: l.title, slug: l.slug, at: l.at };
}

/** The alert for a failed build of the last publish; null for any other status or with no publish. */
export function failedAlert(status: Status | null, last: LastPublish | null): PublishAlert | null {
  if (!status || status.stage !== 'failed' || !last) return null;
  return { text: `Publishing “${last.title || 'Untitled post'}” failed. The site still shows the previous version.`, slug: last.slug };
}

/** The alert standing now (Needs you on the Dashboard, the bell): set from the status route, emptied on sign-out. */
export const publishAlert = writable<PublishAlert | null>(null);
