// The NECTA Results notifier. While the owner is signed in, the app is unlocked and mayobebros.com is the website worked on, main
// asks the server every 5 minutes how things stand and asks the operating system for one notice when results were found, a preview is
// ready, something needs attention, or an exam went live. A notice names the exam ("CSEE 2026") and nothing else: no number, no
// reason, no school. Plain Node: no 'electron' import, so the tests run without it.
//
// Rules kept here (the comment notifier's, commentWatch.ts):
//  - nothing is asked while signed out or locked; an answer that arrives after a lock, a sign-out or a change of website is dropped;
//  - only the owner asks (the server refuses everyone else too); a 403 ends asking until the next sign-in;
//  - each event is told once, also after a restart: its key ("found:csee-2026", "ready:12:<when>") is kept per person in a small
//    file, written BEFORE the notice, so a crash in between can lose a notice but never repeats one;
//  - the first look on a computer tells what waits for the owner now, and not what went live before;
//  - what the person is looking at in the window needs no notice (saw); a notice that cannot be shown never stops the asking.
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import type { CallResult } from '../shared/ipc';
import { TICK_MS } from './commentWatch';

export const NECTA_POLL_MS = 5 * 60_000;
const MAX_PEOPLE = 20;
const MAX_KEYS = 300;
const EXAM = /^[a-z]{2,8}-\d{4}$/;
const KEY = /^(?:found:[a-z]{2,8}-\d{4}|(?:ready|attention):\d{1,15}:\d{1,15}|live:\d{1,15})$/;
const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** The asking interval: 5 minutes. MB_NECTA_POLL_MS (200 to 600000) is honoured only by an app that is not packaged (tests). */
export function nectaPollEvery(env: string | undefined, packaged: boolean): number {
  if (packaged || !env) return NECTA_POLL_MS;
  const n = Number(env);
  return Number.isInteger(n) && n >= 200 && n <= 600_000 ? n : NECTA_POLL_MS;
}

export type NectaEvent = { key: string; kind: 'found' | 'ready' | 'attention' | 'live'; exam: string };

/** The words of the operating system's notice: the exam's own short name, worked out from its id, and nothing else. */
export function noticeOf(e: NectaEvent): string {
  const name = e.exam.replace('-', ' ').toUpperCase();
  if (e.kind === 'found') return `NECTA has published ${name} results`;
  if (e.kind === 'ready') return `The preview of ${name} is ready`;
  return e.kind === 'attention' ? `${name} needs your attention` : `${name} is live`;
}

/** What the server's answer says that is worth telling, read defensively; null when it is not such an answer. */
export function eventsOf(data: unknown): NectaEvent[] | null {
  const d = data as { found?: unknown; run?: unknown; history?: unknown } | null;
  if (!d || typeof d !== 'object' || !Array.isArray(d.found) || !Array.isArray(d.history)) return null;
  const out: NectaEvent[] = [];
  const add = (key: string, kind: NectaEvent['kind'], exam: unknown) => {
    if (typeof exam === 'string' && EXAM.test(exam)) out.push({ key, kind, exam });
  };
  // an exam that only needs its label first can be created too; one whose pages nobody can read is not told: there is nothing to press
  for (const f of d.found.slice(0, 20) as ({ exam?: unknown; supported?: unknown; label?: unknown } | null)[]) if (f?.supported === true || (f?.label && typeof f.label === 'object')) add(`found:${f.exam}`, 'found', f.exam);
  const run = d.run as { id?: unknown; exam?: unknown; state?: unknown; steps?: unknown } | null;
  if (run && typeof run === 'object' && whole(run.id)) {
    // the same run can stop twice, or be ready again with another cover: the time of its last step makes each one an event of its own
    const steps = Array.isArray(run.steps) ? (run.steps as ({ state?: unknown; at?: unknown } | null)[]) : [];
    const at = steps.filter((s) => s?.state === run.state && whole(s?.at)).at(-1)?.at ?? 0;
    if (run.state === 'ready to preview') add(`ready:${run.id}:${at}`, 'ready', run.exam);
    if (run.state === 'needs attention') add(`attention:${run.id}:${at}`, 'attention', run.exam);
    if (run.state === 'live') add(`live:${run.id}`, 'live', run.exam);
  }
  for (const p of d.history.slice(0, 50) as ({ id?: unknown; exam?: unknown; state?: unknown } | null)[]) {
    if (p?.state === 'live' && whole(p.id) && !out.some((e) => e.key === `live:${p.id}`)) add(`live:${p.id}`, 'live', p.exam);
  }
  return out;
}

/** The keys already told, by person. A missing or damaged file is none. */
export type NectaSeen = Record<string, string[]>;
export function readSeen(path: string): NectaSeen {
  try {
    if (statSync(path).size > 256 * 1024) return {};
    const v = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    const out: NectaSeen = {};
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [k, list] of Object.entries(v as Record<string, unknown>)) {
        if (/^[0-9]{1,12}$/.test(k) && Array.isArray(list)) out[k] = list.filter((x): x is string => typeof x === 'string' && KEY.test(x)).slice(-MAX_KEYS);
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Written to a new temporary file and renamed over the old one, so a crash never leaves half a file. True when written. */
export function writeSeen(path: string, map: NectaSeen): boolean {
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(Object.entries(map).slice(-MAX_PEOPLE))), { mode: 0o600, flag: 'wx' });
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

export interface NectaWatchDeps {
  call: (name: 'me.get' | 'necta.get', params?: Record<string, unknown>, turn?: number) => Promise<CallResult>;
  state: () => { signedIn: boolean; locked: boolean };
  /** `on`: the owner is working on mayobebros.com (api.ts site.watchingNecta). */
  site: () => { key: string; on: boolean; turn: number };
  now?: () => number;
  /** Shows the operating system's notice with exactly this text. May throw. */
  notify: (text: string) => void;
  readSeen?: () => NectaSeen;
  writeSeen?: (map: NectaSeen) => unknown;
  pollMs?: number;
  tickMs?: number;
}

export function createNectaWatch(deps: NectaWatchDeps) {
  const now = deps.now ?? Date.now;
  const pollMs = deps.pollMs ?? NECTA_POLL_MS;
  let user: { id: string; off: boolean } | null = null;
  let seen: NectaSeen | null = null;
  let nextAt = 0;
  let running: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let turn = -1;

  const may = () => {
    const s = deps.state();
    return s.signedIn && !s.locked && deps.site().on;
  };

  /** Tells what is new in this answer, once. `quietly`: the person is looking at it, so it only counts as told. */
  function take(events: NectaEvent[], quietly: boolean): void {
    if (!user || user.off) return;
    seen ??= deps.readSeen?.() ?? {};
    const known = seen[user.id];
    const fresh = events.filter((e) => !known?.includes(e.key));
    if (known && !fresh.length) return;
    // the keys that still stand go last, so the oldest ones that are gone are the first to be forgotten
    const standing = events.map((e) => e.key);
    seen[user.id] = [...(known ?? []).filter((k) => !standing.includes(k)), ...standing].slice(-MAX_KEYS);
    try {
      deps.writeSeen?.(seen);
    } catch {
      /* kept in memory */
    }
    if (quietly) return;
    for (const e of fresh) {
      if (!known && e.kind === 'live') continue; // the first look on this computer
      try {
        deps.notify(noticeOf(e));
      } catch {
        /* the notice is a courtesy */
      }
    }
  }

  async function poll(): Promise<void> {
    nextAt = now() + pollMs;
    const s = deps.site();
    turn = s.turn;
    const still = () => may() && deps.site().turn === s.turn;
    if (!user) {
      const r = await deps.call('me.get', undefined, s.turn);
      if (!still() || !r.ok) return;
      const d = (r.data ?? {}) as { id?: unknown; role?: unknown };
      const id = typeof d.id === 'number' || typeof d.id === 'string' ? String(d.id) : '';
      if (!/^[0-9]{1,12}$/.test(id)) return;
      user = { id, off: d.role !== 'owner' };
    }
    if (user.off) return;
    const r = await deps.call('necta.get', undefined, s.turn);
    if (!still()) return;
    if (!r.ok) {
      if (r.status === 403) user.off = true; // refused: no more asking until the next sign-in
      return;
    }
    const events = eventsOf(r.data);
    if (events) take(events, false);
  }

  /** One check of the clock and the session: asks the server when it is time. Never throws. */
  async function tick(): Promise<void> {
    if (!deps.state().signedIn) {
      user = null;
      seen = null;
      nextAt = 0;
      return;
    }
    if (!may() || running) return running ?? undefined;
    if (now() < nextAt && deps.site().turn === turn) return; // coming back to the website asks at once
    running = poll().catch(() => {}).finally(() => { running = null; });
    return running;
  }

  return {
    start(): void {
      if (timer) return;
      timer = setInterval(() => void tick(), deps.tickMs ?? TICK_MS);
      (timer as { unref?: () => void }).unref?.();
      void tick();
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
    tick,
    /** The screen got an answer of its own. `looking`: the window has the focus, so the person sees it and needs no notice. */
    saw(data: unknown, looking: boolean): void {
      const events = may() ? eventsOf(data) : null;
      if (events) take(events, looking);
    },
  };
}
