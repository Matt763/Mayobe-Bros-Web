// App updates (spec section 11). A state machine around electron-updater, kept free of 'electron' so the tests drive it with a
// fake driver. What it promises:
//  - it checks 30 seconds after the window is ready and every 6 hours, and when the person presses "Check now"; a check waits
//    while the app is locked or a save or publish is in flight;
//  - it only DOWNLOADS after the person pressed Download, and installs after "Restart to update" or, when they chose it, when
//    the app is closed; nothing is ever installed silently;
//  - every downloaded file must carry our own Ed25519 signature (updateVerify.ts); a missing or wrong one deletes the file,
//    refuses the install and that version is never tried again in this session;
//  - a install that cannot update itself (a .deb, a development run, macOS) says so plainly and links to the download page;
//  - errors are plain sentences, never a stack trace or a server's own text; release notes are plain text, at most 600 characters.
import type { UpdateState } from '../shared/ipc';
import { fileDigest, sameDigest, verifyDigest } from './updateVerify';

export const FIRST_CHECK_MS = 30_000;
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
export const IDLE_RETRY_MS = 5_000;
export const RELEASES_URL = 'https://github.com/Matt763/Mayobe-Bros-Web/releases/latest';
export const SIG_HOSTS: readonly string[] = Object.freeze(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
export const SIG_MAX_BYTES = 1024;
export const SIG_TIMEOUT_MS = 15_000;
export const SIG_MAX_REDIRECTS = 3;
export const NOTES_MAX = 600;

export const TEXT = Object.freeze({
  checkFailed: 'Could not check for updates. Check the internet connection and try again.',
  downloadFailed: 'The update could not be downloaded. Check the internet connection and try again.',
  notVerified: 'The update could not be verified and was not installed.',
  notVerifiedRetry: 'The update could not be verified because the signature could not be fetched. Try again later.',
  tampered: 'The update file changed after it was checked, so it was not installed. Download it again.',
  busy: 'Saving is in progress. Try again in a moment.',
  dev: 'This copy of the app is not installed, so it cannot update itself.',
  deb: 'This install (a .deb package) cannot update itself. Download the new version from the releases page and install it over this one.',
  unsupportedOs: 'Updates are not available on this system. Download the new version from the releases page.',
});

// ---------- small pure helpers (tested one by one) ----------

const BIDI_OR_CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** Release notes as plain text: tags and entities out, control and bidi characters out, spaces folded, at most 600 characters. */
export function cleanNotes(raw: unknown): string | undefined {
  let t: string;
  if (typeof raw === 'string') t = raw;
  else if (Array.isArray(raw)) t = raw.map((x) => (x && typeof x === 'object' && typeof (x as { note?: unknown }).note === 'string' ? (x as { note: string }).note : '')).join('\n');
  else return undefined;
  t = t.slice(0, 20_000)
    .replace(/<(script|style)[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|br)\s*>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>?/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&amp;/gi, '&')
    .replace(/[\p{Cc}]/gu, (c) => (c === '\n' ? '\n' : ' '))
    .replace(BIDI_OR_CONTROL, (c) => (c === '\n' ? '\n' : ''))
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!t) return undefined;
  const cps = [...t];
  return cps.length > NOTES_MAX ? `${cps.slice(0, NOTES_MAX - 1).join('').trimEnd()}…` : t;
}

/** A version number the app will show: digits and dots with an optional pre-release tail; anything else is refused. */
export function cleanVersion(v: unknown): string | null {
  return typeof v === 'string' && v.length <= 40 && /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[0-9A-Za-z][0-9A-Za-z.-]{0,20})?$/.test(v) ? v : null;
}

/** The address of `<file>.sig` beside the file in the same release. `releaseBase` ends with '/'; the file name is one safe segment. */
export function sigUrlFor(releaseBase: string, fileName: string): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,119}$/.test(fileName) || fileName.includes('..')) return null;
  try {
    const u = new URL(releaseBase);
    if (!u.pathname.endsWith('/') || u.username || u.password || u.search || u.hash) return null;
    return new URL(`${encodeURIComponent(fileName)}.sig`, u).href;
  } catch {
    return null;
  }
}

/** Where `<tag>/<file>` lives on GitHub for this repository. */
export function githubReleaseBase(owner: string, repo: string, tag: string): string | null {
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo) || !/^[A-Za-z0-9._+-]{1,100}$/.test(tag)) return null;
  return `https://github.com/${owner}/${repo}/releases/download/${tag}/`;
}

export type SupportEnv = { packaged: boolean; platform: string; appImage?: string; feedUrl?: string };
export type Support = { supported: true; mode: 'release' | 'feed' } | { supported: false; reason: string };

/** Which installs can update themselves: a packaged Windows installer or Linux AppImage, or an unpackaged run that was given a feed
 * address for the tests. A .deb, a plain development run and macOS (not a target) cannot. */
export function supportFor(env: SupportEnv): Support {
  if (!env.packaged) return env.feedUrl ? { supported: true, mode: 'feed' } : { supported: false, reason: TEXT.dev };
  if (env.platform === 'win32') return { supported: true, mode: 'release' };
  if (env.platform === 'linux') return env.appImage ? { supported: true, mode: 'release' } : { supported: false, reason: TEXT.deb };
  return { supported: false, reason: TEXT.unsupportedOs };
}

/** MB_UPDATE_FEED_URL, honoured only by an app that is NOT packaged (the tests' local feed): a plain http address on this computer. */
export function updateFeedFrom(env: string | undefined, packaged: boolean): string | undefined {
  if (packaged || !env) return undefined;
  try {
    const u = new URL(env);
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && !u.username && !u.password ? u.href : undefined;
  } catch {
    return undefined;
  }
}

// ---------- fetching the signature ----------

export type FetchLike = (url: string, init?: { redirect?: 'manual' | 'follow'; signal?: AbortSignal }) => Promise<{
  status: number; ok: boolean; url?: string; type?: string; headers: { get(name: string): string | null }; body?: unknown; arrayBuffer(): Promise<ArrayBuffer>;
}>;

export type SigFetch = { ok: true; text: string } | { ok: false; reason: 'missing' | 'refused' | 'network' };

function hostAllowed(u: URL, hosts: readonly string[]): boolean {
  return u.protocol === 'https:' && !u.username && !u.password && (u.port === '' || u.port === '443') && hosts.includes(u.hostname);
}

/** Reads at most SIG_MAX_BYTES of a response body; null when it is longer. */
async function readSmall(res: Awaited<ReturnType<FetchLike>>): Promise<string | null> {
  const body = res.body as { getReader?: () => { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null | undefined;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value?.byteLength ?? 0;
      if (n > SIG_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      if (value) chunks.push(value);
    }
    return Buffer.concat(chunks).toString('latin1');
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.length > SIG_MAX_BYTES ? null : buf.toString('latin1');
}

/** Fetches `<file>.sig`: https only, a host from `hosts`, at most 3 redirects (each one checked), at most 1 KB, 15 seconds.
 * 404 and 410 are "missing"; a refused address or a wrong kind of answer is "refused"; no answer is "network". */
export async function fetchSignature(url: string, deps: { fetch: FetchLike; hosts?: readonly string[]; timeoutMs?: number; allowInsecureLoopback?: boolean }): Promise<SigFetch> {
  const hosts = deps.hosts ?? SIG_HOSTS;
  const loopOk = (u: URL) => deps.allowInsecureLoopback === true && u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  const allowed = (u: URL) => hostAllowed(u, hosts) || loopOk(u);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), deps.timeoutMs ?? SIG_TIMEOUT_MS);
  try {
    let cur: URL;
    try {
      cur = new URL(url);
    } catch {
      return { ok: false, reason: 'refused' };
    }
    for (let hop = 0; hop <= SIG_MAX_REDIRECTS; hop++) {
      if (!allowed(cur)) return { ok: false, reason: 'refused' };
      const res = await deps.fetch(cur.href, { redirect: 'manual', signal: ctl.signal });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) {
          // an engine that hides the address of a manual redirect: one plain request, then the final address is checked
          const done = await deps.fetch(cur.href, { redirect: 'follow', signal: ctl.signal });
          let finalUrl: URL;
          try {
            finalUrl = new URL(done.url || cur.href);
          } catch {
            return { ok: false, reason: 'refused' };
          }
          if (!allowed(finalUrl)) return { ok: false, reason: 'refused' };
          return await asResult(done);
        }
        try {
          cur = new URL(loc, cur);
        } catch {
          return { ok: false, reason: 'refused' };
        }
        continue;
      }
      return await asResult(res);
    }
    return { ok: false, reason: 'refused' }; // too many redirects
  } catch {
    return { ok: false, reason: 'network' };
  } finally {
    clearTimeout(timer);
  }

  async function asResult(res: Awaited<ReturnType<FetchLike>>): Promise<SigFetch> {
    if (res.status === 404 || res.status === 410) return { ok: false, reason: 'missing' };
    if (!res.ok) return { ok: false, reason: res.status >= 500 ? 'network' : 'refused' };
    const text = await readSmall(res);
    return text === null ? { ok: false, reason: 'refused' } : { ok: true, text };
  }
}

// ---------- the driver (electron-updater behind an interface) and the state machine ----------

export type FoundUpdate = { version: string; notes?: unknown; releaseBase: string | null };

export interface UpdateDriver {
  /** Asks the server. null: nothing newer. May throw (the machine turns that into a plain sentence). */
  check(): Promise<FoundUpdate | null>;
  /** Downloads the update found by the last check (the file is checked against latest.yml's sha512 by electron-updater). */
  download(onPercent: (percent: number) => void): Promise<{ file: string; fileName: string }>;
  /** Whether the downloaded file installs when the app closes (and, the first time it is turned on, makes that happen). */
  installOnQuit(on: boolean): void;
  quitAndInstall(): void;
  /** Takes the downloaded file out of electron-updater's cache; also removes it from disk. */
  discard(file: string): Promise<void>;
}

export interface UpdaterDeps {
  support: Support;
  current: string;
  driver: () => Promise<UpdateDriver>;
  /** False while the app is locked or a save or publish is in flight. */
  idle: () => boolean;
  emit: (state: UpdateState) => void;
  fetch: FetchLike;
  publicKey: string;
  /** Sig hosts; the tests add a loopback server (never in a packaged app). */
  sigHosts?: readonly string[];
  allowInsecureLoopback?: boolean;
  now?: () => number;
  /** Runs `fn` once after `ms`; returns the cancel function. Default: setTimeout (unref'd). */
  after?: (fn: () => void, ms: number) => () => void;
  firstCheckMs?: number;
  everyMs?: number;
  sigTimeoutMs?: number;
}

type Base = { current: string; lastChecked: number | null };
type Body<T> = T extends unknown ? Omit<T, keyof Base> : never;

export function createUpdater(deps: UpdaterDeps) {
  const now = deps.now ?? Date.now;
  const after = deps.after ?? ((fn: () => void, ms: number) => {
    const h = setTimeout(fn, ms);
    (h as { unref?: () => void }).unref?.();
    return () => clearTimeout(h);
  });
  let lastChecked: number | null = null;
  const rejected = new Set<string>(); // versions whose signature failed: never tried again in this session
  let found: FoundUpdate | null = null;
  let file: { path: string; name: string; digest: Buffer } | null = null;
  let onQuit = false;
  let cancelTimer: (() => void) | null = null;
  let stopped = false;
  let working = false; // a check, download or verify is running

  const unsupported = !deps.support.supported ? deps.support : null;
  let state: UpdateState = unsupported
    ? { current: deps.current, lastChecked, state: 'unsupported', reason: unsupported.reason, url: RELEASES_URL }
    : { current: deps.current, lastChecked, state: 'idle' };

  const base = (): Base => ({ current: deps.current, lastChecked });
  function set(next: Body<UpdateState>): UpdateState {
    state = { ...base(), ...next } as UpdateState;
    try {
      deps.emit(state);
    } catch {
      /* a window that is gone */
    }
    return state;
  }
  const errorState = (reason: string, version?: string) => set({ state: 'error', reason, ...(version ? { version } : {}) });

  /** Runs `fn` now when the app is idle, otherwise as soon as it is. */
  function whenIdle(fn: () => void): void {
    if (stopped) return;
    if (deps.idle()) return fn();
    after(() => whenIdle(fn), IDLE_RETRY_MS);
  }

  async function runCheck(): Promise<void> {
    working = true;
    try {
      const driver = await deps.driver();
      const r = await driver.check();
      lastChecked = now();
      const version = r ? cleanVersion(r.version) : null;
      if (!r || !version) {
        found = null;
        set({ state: 'none' });
      } else if (rejected.has(version)) {
        found = null;
        errorState(TEXT.notVerified, version);
      } else {
        found = { ...r, version };
        const notes = cleanNotes(r.notes);
        set({ state: 'available', version, ...(notes ? { notes } : {}) });
      }
    } catch {
      errorState(TEXT.checkFailed);
    } finally {
      working = false;
    }
  }

  /** The person's (or the timer's) check. Answers the state it moved to at once ('checking'); the answer follows by the event. */
  function check(): UpdateState {
    if (unsupported || stopped) return state;
    if (working || state.state === 'checking' || state.state === 'ready' || state.state === 'available' || state.state === 'downloading' || state.state === 'verifying') return state;
    const s = set({ state: 'checking' });
    whenIdle(() => void runCheck());
    return s;
  }

  async function download(): Promise<UpdateState> {
    if (unsupported || working) return state;
    if (!found || (state.state !== 'available' && state.state !== 'error')) return state;
    const version = found.version;
    if (rejected.has(version)) return errorState(TEXT.notVerified, version);
    working = true;
    let driver: UpdateDriver;
    let got: { file: string; fileName: string };
    try {
      driver = await deps.driver();
      set({ state: 'downloading', version, percent: 0 });
      let last = 0;
      got = await driver.download((p) => {
        const n = Math.max(0, Math.min(100, Math.round(Number.isFinite(p) ? p : 0)));
        if (n !== last && state.state === 'downloading') {
          last = n;
          set({ state: 'downloading', version, percent: n });
        }
      });
    } catch {
      working = false;
      return errorState(TEXT.downloadFailed, version);
    }
    try {
      set({ state: 'verifying', version });
      const url = found.releaseBase ? sigUrlFor(found.releaseBase, got.fileName) : null;
      const sig: SigFetch = url
        ? await fetchSignature(url, { fetch: deps.fetch, hosts: deps.sigHosts, timeoutMs: deps.sigTimeoutMs, allowInsecureLoopback: deps.allowInsecureLoopback })
        : { ok: false, reason: 'refused' };
      if (!sig.ok && sig.reason === 'network') {
        await driver.discard(got.file).catch(() => {});
        return errorState(TEXT.notVerifiedRetry, version);
      }
      let digest: Buffer | null = null;
      let good = false;
      if (sig.ok) {
        try {
          digest = await fileDigest(got.file);
          good = verifyDigest(digest, sig.text, deps.publicKey).ok;
        } catch {
          good = false;
        }
      }
      if (!good || !digest) {
        await driver.discard(got.file).catch(() => {});
        rejected.add(version);
        found = null;
        file = null;
        return errorState(TEXT.notVerified, version);
      }
      file = { path: got.file, name: got.fileName, digest };
      return set({ state: 'ready', version, onQuit: false });
    } catch {
      await driver.discard(got.file).catch(() => {});
      return errorState(TEXT.notVerifiedRetry, version);
    } finally {
      working = false;
    }
  }

  /** "Install when I close the app". */
  async function later(): Promise<UpdateState> {
    if (state.state !== 'ready' || !file) return state;
    try {
      (await deps.driver()).installOnQuit(true);
      onQuit = true;
    } catch {
      return state;
    }
    return set({ state: 'ready', version: state.version, onQuit });
  }

  /** "Restart to update". Checks the file once more (it is the one that was verified), then hands over to the installer. */
  async function install(): Promise<UpdateState> {
    if (state.state !== 'ready' || !file) return state;
    const version = state.version;
    if (!deps.idle()) return set({ state: 'ready', version, onQuit, notice: TEXT.busy });
    try {
      const again = await fileDigest(file.path);
      if (!sameDigest(again, file.digest)) {
        const driver = await deps.driver();
        await driver.discard(file.path).catch(() => {});
        rejected.add(version);
        file = null;
        found = null;
        return errorState(TEXT.tampered, version);
      }
      (await deps.driver()).quitAndInstall();
    } catch {
      return errorState(TEXT.notVerifiedRetry, version);
    }
    return state;
  }

  function schedule(first: number, every: number): void {
    if (stopped || unsupported) return;
    cancelTimer = after(() => {
      if (stopped) return;
      check();
      schedule(every, every);
    }, first);
  }

  return {
    /** First check 30 seconds from now, then every 6 hours. Nothing starts on an install that cannot update itself. */
    start(): void {
      if (cancelTimer || unsupported) return;
      stopped = false;
      schedule(deps.firstCheckMs ?? FIRST_CHECK_MS, deps.everyMs ?? CHECK_EVERY_MS);
    },
    stop(): void {
      stopped = true;
      cancelTimer?.();
      cancelTimer = null;
    },
    state: (): UpdateState => state,
    check,
    download,
    later,
    install,
  };
}
