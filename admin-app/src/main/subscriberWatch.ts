// The subscriber notifier. While the owner is signed in and the app is unlocked, main asks the server once a minute how many
// people subscribed on the website since the last ask, keeps the number that is new and the total for the bell, the sidebar
// and the page's "new subscriber" moment, and asks the operating system for one notice when somebody arrived. The notice and
// everything kept here are numbers and the website's name: never an address (a notice can be read by anyone at the screen,
// and nothing about a reader is written to this computer). Plain Node: no 'electron' import, so the tests run without it.
//
// Rules kept here (the same as the comment notifier's, commentWatch.ts):
//  - nothing is asked while signed out or locked; a sign-out forgets the person;
//  - only the owner asks (the server refuses everyone else too); a 403 ends asking until the next sign-in;
//  - 3 failures in a row slow the asking to every 5 minutes; a 401 is never retried in a loop;
//  - the mark (the time of the last ask, and how many are new and not yet looked at) is kept per person and website in a
//    small file, so people who subscribed while the app was closed are announced once, at the next start; the first ask on a
//    computer is a baseline and announces nobody;
//  - a notice that cannot be shown never stops the asking;
//  - two websites are never mixed: the numbers, the notice and the mark belong to the website being worked on. When it
//    changes, the numbers go to nothing at once and the new website is asked from its own mark; an answer that was on its
//    way for the website before is thrown away; a website without subscribers is never asked.
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import type { CallResult, SubscriberCounts } from '../shared/ipc';
import { POLL_MS, SLOW_MS, SLOW_AFTER, TICK_MS, cursorKey } from './commentWatch';

const MAX_PEOPLE = 20;
const MARK_KEY = /^[0-9]{1,12}(?:@[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)?$/;
const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** A mark: `at` is the server's time (ms) up to which arrivals are already counted, `unseen` how many are new to the person. */
export type SubMark = { at: number; unseen: number };
export type SubMarks = Record<string, SubMark>;

/** The words of the operating system's notice: how many arrived, the website and the total. Numbers only. */
export function noticeText(arrived: number, total: number, site: string): { title: string; body: string } {
  const sum = `${total.toLocaleString('en-US')} in total`;
  const name = site.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim().slice(0, 60);
  return { title: arrived === 1 ? 'New subscriber' : `${arrived.toLocaleString('en-US')} new subscribers`, body: name ? `${name}: ${sum}` : sum };
}

/** Marks by person and website: { "<user id>[@<site>]": { at, unseen } }. A missing or damaged file is no marks. */
export function readMarks(path: string): SubMarks {
  try {
    if (statSync(path).size > 8192) return {};
    const v = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    const out: SubMarks = {};
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [k, m] of Object.entries(v as Record<string, unknown>)) {
        const x = m as Record<string, unknown> | null;
        if (MARK_KEY.test(k) && x && typeof x === 'object' && whole(x.at) && whole(x.unseen)) out[k] = { at: x.at, unseen: x.unseen };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Written to a new temporary file and renamed over the old one, so a crash never leaves half a file. True when written. */
export function writeMarks(path: string, map: SubMarks): boolean {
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

type Feed = { latest: number; fresh: number; total: number };

/** The feed answer, read defensively; null when it is not one. Only its three numbers are read. */
export function readFeed(data: unknown): Feed | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (!whole(d.latest) || !whole(d.fresh) || !whole(d.total)) return null;
  return { latest: d.latest, fresh: d.fresh, total: d.total };
}

const NONE: SubscriberCounts = { state: 'none', fresh: 0, total: 0, arrived: 0, seq: 0 };

/** The website whose subscribers are asked about: `key` '' for the first or only one, else its id; `on` false when it has
 * no subscribers feature (or the person is not offered it); `turn` goes with every question so main refuses one made for the
 * website before (api.ts); `name` is the website's own name, for the notice. */
export type WatchSite = { key: string; on: boolean; turn: number; name: string };

export interface SubWatchDeps {
  call: (name: 'me.get' | 'subscribers.feed', params?: Record<string, unknown>, turn?: number) => Promise<CallResult>;
  state: () => { signedIn: boolean; locked: boolean };
  site: () => WatchSite;
  now?: () => number;
  /** Shows the operating system's notice. May throw: a failure never stops the asking. */
  notify: (arrived: number, total: number, site: string) => void;
  /** The numbers moved (or the state did): tell the windows. */
  onChange: (counts: SubscriberCounts) => void;
  readMarks?: () => SubMarks;
  writeMarks?: (map: SubMarks) => unknown;
  pollMs?: number;
  tickMs?: number;
  every?: (fn: () => void, ms: number) => () => void;
}

export function createSubscriberWatch(deps: SubWatchDeps) {
  const now = deps.now ?? Date.now;
  const pollMs = deps.pollMs ?? POLL_MS;
  const tickMs = deps.tickMs ?? TICK_MS;
  let counts: SubscriberCounts = NONE;
  let user: { id: string; off: boolean } | null = null;
  let marks: SubMarks | null = null;
  let markKey: string | null = null; // the mark the numbers shown are of
  let failures = 0;
  let nextAt = 0;
  let running: Promise<void> | null = null;
  let runningGen = -1;
  let stopEvery: (() => void) | null = null;
  // Goes up when the website changes and when the person is forgotten: whatever an ask of before brings back is thrown away.
  let gen = 0;
  let siteKey: string | null = null;

  const setCounts = (next: SubscriberCounts) => {
    if (next.state === counts.state && next.fresh === counts.fresh && next.total === counts.total && next.arrived === counts.arrived && next.seq === counts.seq) return;
    counts = next;
    try {
      deps.onChange(counts);
    } catch {
      /* a window that is gone */
    }
  };

  const keep = () => {
    if (!marks) return;
    try {
      deps.writeMarks?.(marks);
    } catch {
      /* the mark stays in memory */
    }
  };

  function forget() {
    gen += 1;
    siteKey = null;
    user = null;
    marks = null;
    markKey = null;
    failures = 0;
    nextAt = 0;
    setCounts(NONE);
  }

  /** Another website is worked on: nothing of the one before stays, and the new one is asked at the next chance. */
  function otherSite(key: string) {
    gen += 1;
    siteKey = key;
    user = null; // asked again: a refusal on one website says nothing about another
    markKey = null;
    failures = 0;
    nextAt = 0;
    setCounts(NONE);
  }

  function failed(r: Extract<CallResult, { ok: false }>, g: number = gen) {
    if (g !== gen) return; // an ask for the website before
    if (r.status === 423 || r.status === 401) { nextAt = now() + pollMs; return; } // locked or signed out: the api has dealt with it, never a loop
    if (r.status === 403) { // not the owner (or a server that refuses): asking ends until the next sign-in
      if (user) user.off = true;
      setCounts(NONE);
      return;
    }
    if (r.status === 503 && r.error === 'subscribers_off') { nextAt = now() + SLOW_MS; setCounts({ ...NONE, state: 'not_connected' }); return; }
    failures += 1;
    nextAt = now() + (failures >= SLOW_AFTER ? SLOW_MS : pollMs);
    if (failures >= SLOW_AFTER) setCounts({ ...counts, state: 'unavailable' });
  }

  async function who(g: number, s: WatchSite): Promise<boolean> {
    const r = await deps.call('me.get', undefined, s.turn);
    if (g !== gen) return false;
    if (!r.ok) { failed(r, g); return false; }
    const d = (r.data ?? {}) as Record<string, unknown>;
    const id = typeof d.id === 'number' || typeof d.id === 'string' ? String(d.id) : '';
    if (!/^[0-9]{1,12}$/.test(id)) { failed({ ok: false, status: 0, error: 'bad_answer' }, g); return false; }
    user = { id, off: d.role !== 'owner' };
    if (user.off) setCounts(NONE);
    return true;
  }

  /** One ask of website `s`. After every wait it checks that `s` is still the website worked on (`g` is still `gen`); when it
   * is not, it stops and changes nothing: no number, no notice, no mark. */
  async function poll(g: number, s: WatchSite): Promise<void> {
    if (!user && !(await who(g, s))) return;
    if (g !== gen || !user || user.off) return;
    marks ??= deps.readMarks ? deps.readMarks() : {};
    const key = cursorKey(user.id, s.key);
    const mark = marks[key];
    const r = await deps.call('subscribers.feed', mark ? { since: mark.at } : {}, s.turn);
    if (g !== gen) return;
    if (!r.ok) { failed(r, g); return; }
    const feed = readFeed(r.data);
    if (!feed) { failed({ ok: false, status: 0, error: 'bad_answer' }, g); return; }
    failures = 0;
    nextAt = now() + pollMs;
    markKey = key;
    // the first ask on this computer is a baseline: everyone there already is not news
    const arrived = mark ? feed.fresh : 0;
    const unseen = (mark?.unseen ?? 0) + arrived;
    const moved = !mark || mark.at !== feed.latest || mark.unseen !== unseen;
    marks[key] = { at: Math.max(mark?.at ?? 0, feed.latest), unseen };
    setCounts({ state: 'ok', fresh: unseen, total: feed.total, arrived: arrived || counts.arrived, seq: counts.seq + (arrived ? 1 : 0) });
    if (arrived) {
      try {
        deps.notify(arrived, feed.total, s.name);
      } catch {
        /* the notice is a courtesy: the numbers and the next ask go on */
      }
    }
    if (moved) keep();
  }

  /** One check of the clock and the session: asks the server when it is time. Never throws. */
  async function tick(force = false): Promise<void> {
    const st = deps.state();
    if (!st.signedIn) { if (user || counts.state !== 'none' || siteKey !== null) forget(); return running ?? undefined; }
    if (st.locked) return running ?? undefined; // nothing is asked while locked; the numbers stay as they were
    const s = deps.site();
    if (siteKey === null) siteKey = s.key; // the first look of this sign-in
    else if (siteKey !== s.key) otherSite(s.key);
    if (!s.on) { setCounts(NONE); return running ?? undefined; } // this website has no subscribers here: nothing is asked
    if (running) {
      if (runningGen === gen) return running;
      await running; // an ask for the website before: it ends (its answer is thrown away), then this website is asked
      return tick(force);
    }
    if (!force && now() < nextAt) return;
    const g = gen;
    runningGen = g;
    running = poll(g, s).catch(() => failed({ ok: false, status: 0, error: 'network' }, g)).finally(() => { running = null; });
    return running;
  }

  return {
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
    counts: (): SubscriberCounts => counts,
    /** Asks again now (after an add or a removal on the Subscribers screen) and answers the new numbers. */
    async refresh(): Promise<SubscriberCounts> {
      await tick(true);
      return counts;
    },
    /** The person looked at the list of the website being worked on: nothing is new any more. The total stays. */
    seen(): SubscriberCounts {
      if (marks && markKey && marks[markKey] && marks[markKey].unseen !== 0) {
        marks[markKey] = { at: marks[markKey].at, unseen: 0 };
        keep();
      }
      if (counts.state !== 'none') setCounts({ ...counts, fresh: 0 });
      return counts;
    },
  };
}
