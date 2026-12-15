// The update state machine (src/main/updater.ts) with a fake driver, a fake network and real files.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  CHECK_EVERY_MS, FIRST_CHECK_MS, NOTES_MAX, RELEASES_URL, TEXT, cleanNotes, cleanVersion, createUpdater, fetchSignature, githubReleaseBase, sigUrlFor, supportFor,
  updateFeedFrom, type UpdateDriver, type FoundUpdate,
} from '../src/main/updater';
import { UPDATE_TEST_PUBLIC_KEY } from '../src/shared/updateKey';
import type { UpdateState } from '../src/shared/ipc';
import { newKeyPair, signFile } from '../scripts/lib/update-sign.mjs';
import { readFileSync } from 'node:fs';

const TEST = JSON.parse(readFileSync(new URL('../scripts/update-test-key.json', import.meta.url), 'utf8')) as { privateSeed: string };
let dir = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'upd-machine-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const RELEASE = 'https://github.com/Matt763/Mayobe-Bros-Web/releases/download/admin-v0.3.0/';

describe('small helpers', () => {
  it('cleanNotes: plain text, no markup, no control or bidi characters, at most 600 characters', () => {
    expect(cleanNotes('<p>Fixes <b>two</b> things</p><script>alert(1)</script>&amp; more')).toBe('Fixes two things\n& more');
    expect(cleanNotes('a‮b\u0000c​d')).toBe('ab cd');
    expect(cleanNotes([{ note: 'One' }, { note: '<i>Two</i>' }, 5])).toBe('One\nTwo');
    expect(cleanNotes('x'.repeat(5000))).toHaveLength(NOTES_MAX);
    expect([...(cleanNotes('é'.repeat(900)) ?? '')]).toHaveLength(NOTES_MAX);
    expect(cleanNotes('<img src=x onerror=alert(1)')).toBeUndefined();
    expect(cleanNotes('')).toBeUndefined();
    expect(cleanNotes(null)).toBeUndefined();
    expect(cleanNotes({ a: 1 })).toBeUndefined();
    expect(cleanNotes('<a href="javascript:x">link</a>')).toBe('link');
  });
  it('cleanVersion takes a plain version number only', () => {
    expect(cleanVersion('0.3.0')).toBe('0.3.0');
    expect(cleanVersion('1.2.3-beta.1')).toBe('1.2.3-beta.1');
    for (const bad of ['', '1.2', 'v1.2.3', '1.2.3 ', '1.2.3<script>', 5, null, '1.2.3-', `1.2.3-${'a'.repeat(40)}`]) expect(cleanVersion(bad)).toBeNull();
  });
  it('sigUrlFor puts `<file>.sig` beside the file and takes one safe file name', () => {
    expect(sigUrlFor(RELEASE, 'Mayobe-Admin-0.3.0-x64.exe')).toBe(`${RELEASE}Mayobe-Admin-0.3.0-x64.exe.sig`);
    for (const bad of ['', '../x', 'a/b', 'a\\b', '.hidden', 'a b', 'a..b', 'x'.repeat(130), 'a?b', 'a#b']) expect(sigUrlFor(RELEASE, bad)).toBeNull();
    expect(sigUrlFor('https://github.com/o/r/releases/download/t', 'a.exe')).toBeNull(); // no trailing slash
    expect(sigUrlFor('not a url/', 'a.exe')).toBeNull();
    expect(sigUrlFor('https://u:p@github.com/o/r/', 'a.exe')).toBeNull();
  });
  it('githubReleaseBase', () => {
    expect(githubReleaseBase('Matt763', 'Mayobe-Bros-Web', 'admin-v0.3.0')).toBe(RELEASE);
    expect(githubReleaseBase('a/b', 'r', 't')).toBeNull();
    expect(githubReleaseBase('o', 'r', '../t')).toBeNull();
  });
  it('supportFor: only a packaged Windows installer or AppImage (or the tests\' feed) can update', () => {
    expect(supportFor({ packaged: true, platform: 'win32' })).toEqual({ supported: true, mode: 'release' });
    expect(supportFor({ packaged: true, platform: 'linux', appImage: '/home/x/app.AppImage' })).toEqual({ supported: true, mode: 'release' });
    expect(supportFor({ packaged: true, platform: 'linux' })).toEqual({ supported: false, reason: TEXT.deb });
    expect(supportFor({ packaged: true, platform: 'darwin' })).toEqual({ supported: false, reason: TEXT.unsupportedOs });
    expect(supportFor({ packaged: false, platform: 'linux' })).toEqual({ supported: false, reason: TEXT.dev });
    expect(supportFor({ packaged: false, platform: 'linux', feedUrl: 'http://127.0.0.1:1/' })).toEqual({ supported: true, mode: 'feed' });
  });
  it('updateFeedFrom: only an unpackaged app and only a loopback http address', () => {
    expect(updateFeedFrom('http://127.0.0.1:5000/feed/', false)).toBe('http://127.0.0.1:5000/feed/');
    expect(updateFeedFrom('http://127.0.0.1:5000/feed/', true)).toBeUndefined();
    for (const bad of ['', undefined, 'https://127.0.0.1/', 'http://example.com/', 'http://127.0.0.1.evil.com/', 'http://u:p@127.0.0.1/', 'nope']) expect(updateFeedFrom(bad, false)).toBeUndefined();
  });
});

// ---------- fetching the signature ----------

type Reply = { status?: number; location?: string; body?: string | Buffer; url?: string; hideLocation?: boolean };
function fakeFetch(replies: Record<string, Reply>, log: string[] = []) {
  return async (url: string, init?: { redirect?: string; signal?: AbortSignal }) => {
    log.push(`${init?.redirect ?? ''} ${url}`);
    const r = replies[url];
    if (!r) throw new Error('no route');
    const status = r.status ?? 200;
    const body = Buffer.from(r.body ?? '');
    const redirectManual = init?.redirect === 'manual' && status >= 300 && status < 400;
    return {
      status,
      ok: status >= 200 && status < 300,
      url: r.url ?? url,
      headers: { get: (n: string) => (n.toLowerCase() === 'location' && !(redirectManual && r.hideLocation) ? r.location ?? null : null) },
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    };
  };
}
const SIG_URL = `${RELEASE}app.AppImage.sig`;

describe('fetchSignature', () => {
  it('reads a small file from the release', async () => {
    const r = await fetchSignature(SIG_URL, { fetch: fakeFetch({ [SIG_URL]: { body: 'abc' } }) });
    expect(r).toEqual({ ok: true, text: 'abc' });
  });
  it('follows GitHub\'s redirect to its storage host and checks every hop', async () => {
    const store = 'https://objects.githubusercontent.com/x/y?sig=1';
    const log: string[] = [];
    const r = await fetchSignature(SIG_URL, { fetch: fakeFetch({ [SIG_URL]: { status: 302, location: store }, [store]: { body: 'ok' } }, log) });
    expect(r).toEqual({ ok: true, text: 'ok' });
    expect(log).toEqual([`manual ${SIG_URL}`, `manual ${store}`]);
  });
  it('refuses a redirect to another host, to http, and a loop', async () => {
    for (const to of ['https://evil.example.com/s', 'http://objects.githubusercontent.com/s', 'https://github.com.evil.com/s', 'https://user@github.com/s', 'https://github.com:8443/s']) {
      const r = await fetchSignature(SIG_URL, { fetch: fakeFetch({ [SIG_URL]: { status: 302, location: to }, [to]: { body: 'x' } }) });
      expect(r, to).toEqual({ ok: false, reason: 'refused' });
    }
    const loop = await fetchSignature(SIG_URL, { fetch: fakeFetch({ [SIG_URL]: { status: 302, location: SIG_URL } }) });
    expect(loop).toEqual({ ok: false, reason: 'refused' });
  });
  it('refuses an address that is not https on an allowed host to begin with', async () => {
    for (const u of ['http://github.com/x.sig', 'https://evil.example.com/x.sig', 'file:///etc/passwd', 'junk']) {
      expect(await fetchSignature(u, { fetch: fakeFetch({}) })).toEqual({ ok: false, reason: 'refused' });
    }
  });
  it('404 and 410 are "missing", a long body is refused, a server error is a network failure', async () => {
    expect(await fetchSignature(SIG_URL, { fetch: fakeFetch({ [SIG_URL]: { status: 404 } }) })).toEqual({ ok: false, reason: 'missing' });
    expect(await fetchSignature(SIG_URL, { fetch: fakeFetch({ [SIG_URL]: { status: 410 } }) })).toEqual({ ok: false, reason: 'missing' });
    expect(await fetchSignature(SIG_URL, { fetch: fakeFetch({ [SIG_URL]: { body: 'x'.repeat(1025) } }) })).toEqual({ ok: false, reason: 'refused' });
    expect((await fetchSignature(SIG_URL, { fetch: fakeFetch({ [SIG_URL]: { body: 'x'.repeat(1024) } }) })).ok).toBe(true);
    expect(await fetchSignature(SIG_URL, { fetch: fakeFetch({ [SIG_URL]: { status: 503 } }) })).toEqual({ ok: false, reason: 'network' });
    expect(await fetchSignature(SIG_URL, { fetch: fakeFetch({}) })).toEqual({ ok: false, reason: 'network' });
  });
  it('an engine that hides the redirect address gets one plain request whose final host is checked', async () => {
    const store = 'https://objects.githubusercontent.com/x';
    const good = fakeFetch({ [SIG_URL]: { status: 302, hideLocation: true, url: store, body: 'fine' } });
    expect(await fetchSignature(SIG_URL, { fetch: async (u, i) => (i?.redirect === 'follow' ? { ...(await good(u, { redirect: 'manual' })), status: 200, ok: true, url: store, arrayBuffer: async () => Buffer.from('fine').buffer.slice(0, 4) } : good(u, i)) })).toMatchObject({ ok: true });
    const evil = fakeFetch({ [SIG_URL]: { status: 302, hideLocation: true, url: 'https://evil.example.com/x', body: 'no' } });
    expect(await fetchSignature(SIG_URL, { fetch: async (u, i) => (i?.redirect === 'follow' ? { ...(await evil(u, { redirect: 'manual' })), status: 200, ok: true, url: 'https://evil.example.com/x' } : evil(u, i)) })).toEqual({ ok: false, reason: 'refused' });
  });
  it('gives up after the timeout', async () => {
    const hang = (_u: string, init?: { signal?: AbortSignal }) => new Promise<never>((_r, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))));
    expect(await fetchSignature(SIG_URL, { fetch: hang as never, timeoutMs: 20 })).toEqual({ ok: false, reason: 'network' });
  });
  it('only a test run may use a loopback http address', async () => {
    const u = 'http://127.0.0.1:9/feed/a.sig';
    expect(await fetchSignature(u, { fetch: fakeFetch({ [u]: { body: 'q' } }) })).toEqual({ ok: false, reason: 'refused' });
    expect(await fetchSignature(u, { fetch: fakeFetch({ [u]: { body: 'q' } }), allowInsecureLoopback: true })).toEqual({ ok: true, text: 'q' });
  });
});

// ---------- the machine ----------

class Clock {
  t = 0;
  queue: { at: number; fn: () => void; id: number }[] = [];
  n = 0;
  after = (fn: () => void, ms: number) => {
    const id = ++this.n;
    this.queue.push({ at: this.t + ms, fn, id });
    return () => {
      this.queue = this.queue.filter((q) => q.id !== id);
    };
  };
  advance(ms: number) {
    const to = this.t + ms;
    for (;;) {
      const next = this.queue.filter((q) => q.at <= to).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.queue = this.queue.filter((q) => q !== next);
      this.t = next.at;
      next.fn();
    }
    this.t = to;
  }
}
const settle = () => new Promise((r) => setTimeout(r, 15));

function setup(opts: { found?: FoundUpdate | null; file?: Buffer; sigFor?: 'good' | 'bad' | 'missing' | 'network' | 'garbled'; idle?: () => boolean; supported?: boolean; downloadFails?: boolean } = {}) {
  const clock = new Clock();
  let seq = 0;
  const states: UpdateState[] = [];
  const calls: string[] = [];
  const found: FoundUpdate | null = opts.found === undefined ? { version: '0.3.0', notes: '<p>New <b>things</b></p>', releaseBase: RELEASE } : opts.found;
  const file = join(dir, `Mayobe-Admin-0.3.0-${++seq}-${Math.random().toString(36).slice(2)}.AppImage`);
  const fileName = file.split('/').pop() as string;
  writeFileSync(file, opts.file ?? Buffer.alloc(5000, 8));
  const driver: UpdateDriver = {
    check: async () => {
      calls.push('check');
      return found;
    },
    download: async (onPercent) => {
      calls.push('download');
      if (opts.downloadFails) throw new Error('boom');
      onPercent(10);
      onPercent(10);
      onPercent(55.4);
      onPercent(100);
      return { file, fileName };
    },
    installOnQuit: (on) => void calls.push(`quit:${on}`),
    quitAndInstall: () => void calls.push('install'),
    discard: async (f) => {
      calls.push('discard');
      rmSync(f, { force: true });
    },
  };
  const sigUrl = `${RELEASE}${fileName}.sig`;
  const mode = opts.sigFor ?? 'good';
  const fetchFn = async (url: string, init?: unknown) => {
    calls.push(`fetch:${url.endsWith('.sig') ? 'sig' : url}`);
    if (mode === 'network') throw new Error('offline');
    if (mode === 'missing') return fakeFetch({ [sigUrl]: { status: 404 } })(url, init as never);
    let text = '';
    if (mode === 'good') text = await signFile(TEST.privateSeed, file);
    else if (mode === 'bad') text = await signFile(newKeyPair().privateSeed, file);
    else text = 'not a signature';
    return fakeFetch({ [sigUrl]: { body: text } })(url, init as never);
  };
  const u = createUpdater({
    support: opts.supported === false ? { supported: false, reason: TEXT.deb } : { supported: true, mode: 'release' },
    current: '0.2.1',
    driver: async () => driver,
    idle: opts.idle ?? (() => true),
    emit: (s) => states.push(s),
    fetch: fetchFn as never,
    publicKey: UPDATE_TEST_PUBLIC_KEY,
    now: () => 1_700_000_000_000 + clock.t,
    after: clock.after,
  });
  return { u, clock, states, calls, file, fileName };
}

describe('the update machine', () => {
  it('an install that cannot update itself says why, links to the releases page and never starts or asks anything', async () => {
    const s = setup({ supported: false });
    expect(s.u.state()).toMatchObject({ state: 'unsupported', reason: TEXT.deb, url: RELEASES_URL, current: '0.2.1' });
    s.u.start();
    s.clock.advance(CHECK_EVERY_MS * 2);
    s.u.check();
    await s.u.download();
    await s.u.install();
    await settle();
    expect(s.calls).toEqual([]);
    expect(s.u.state().state).toBe('unsupported');
  });

  it('checks 30 seconds after start, then every 6 hours', async () => {
    const s = setup({ found: null });
    s.u.start();
    s.clock.advance(FIRST_CHECK_MS - 1);
    await settle();
    expect(s.calls).toEqual([]);
    s.clock.advance(1);
    await settle();
    expect(s.calls).toEqual(['check']);
    expect(s.u.state()).toMatchObject({ state: 'none', lastChecked: 1_700_000_000_000 + FIRST_CHECK_MS });
    s.clock.advance(CHECK_EVERY_MS);
    await settle();
    expect(s.calls).toEqual(['check', 'check']);
    s.u.stop();
    s.clock.advance(CHECK_EVERY_MS * 3);
    await settle();
    expect(s.calls).toEqual(['check', 'check']);
  });

  it('a check waits while the app is busy and runs when it is idle', async () => {
    let idle = false;
    const s = setup({ found: null, idle: () => idle });
    expect(s.u.check().state).toBe('checking');
    await settle();
    s.clock.advance(20_000);
    await settle();
    expect(s.calls).toEqual([]);
    expect(s.u.state().state).toBe('checking');
    idle = true;
    s.clock.advance(5_000);
    await settle();
    expect(s.calls).toEqual(['check']);
    expect(s.u.state().state).toBe('none');
  });

  it('a second press while checking does not ask twice', async () => {
    const s = setup({ found: null });
    s.u.check();
    s.u.check();
    await settle();
    expect(s.calls).toEqual(['check']);
  });

  it('finding an update only says so: nothing is downloaded until the person presses Download', async () => {
    const s = setup();
    s.u.start();
    s.clock.advance(FIRST_CHECK_MS);
    await settle();
    expect(s.u.state()).toMatchObject({ state: 'available', version: '0.3.0', notes: 'New things' });
    s.clock.advance(CHECK_EVERY_MS);
    await settle();
    expect(s.calls.filter((c) => c === 'download')).toEqual([]);
    expect(s.u.state().state).toBe('available');
  });

  it('Download, progress, verification, ready: good signature', async () => {
    const s = setup();
    s.u.check();
    await settle();
    const done = s.u.download();
    await done;
    expect(s.u.state()).toMatchObject({ state: 'ready', version: '0.3.0', onQuit: false });
    const kinds = s.states.map((x) => (x.state === 'downloading' ? `dl${x.percent}` : x.state));
    expect(kinds).toEqual(['checking', 'available', 'dl0', 'dl10', 'dl55', 'dl100', 'verifying', 'ready']);
    expect(existsSync(s.file)).toBe(true);
    expect(s.calls).toContain('fetch:sig');
    expect(s.calls).not.toContain('install');
  });

  it('a bad signature deletes the file, refuses the install and the version is never tried again in this session', async () => {
    const s = setup({ sigFor: 'bad' });
    s.u.check();
    await settle();
    await s.u.download();
    expect(s.u.state()).toMatchObject({ state: 'error', reason: TEXT.notVerified, version: '0.3.0' });
    expect(existsSync(s.file)).toBe(false);
    expect(s.calls).toContain('discard');
    await s.u.install();
    expect(s.calls).not.toContain('install');
    // another check finds the same version: it stays refused, and Download does nothing
    s.u.check();
    await settle();
    expect(s.u.state()).toMatchObject({ state: 'error', reason: TEXT.notVerified });
    const before = s.calls.length;
    await s.u.download();
    expect(s.calls.length).toBe(before);
  });

  it('a missing or garbled .sig is refused the same way', async () => {
    for (const sigFor of ['missing', 'garbled'] as const) {
      const s = setup({ sigFor });
      s.u.check();
      await settle();
      await s.u.download();
      expect(s.u.state(), sigFor).toMatchObject({ state: 'error', reason: TEXT.notVerified });
      expect(existsSync(s.file)).toBe(false);
    }
  });

  it('a signature that cannot be fetched (no network) deletes the file but is not a permanent refusal', async () => {
    const s = setup({ sigFor: 'network' });
    s.u.check();
    await settle();
    await s.u.download();
    expect(s.u.state()).toMatchObject({ state: 'error', reason: TEXT.notVerifiedRetry });
    expect(existsSync(s.file)).toBe(false);
    // a new check offers it again
    s.u.check();
    await settle();
    expect(s.u.state().state).toBe('available');
  });

  it('a failed download is a plain sentence and can be tried again', async () => {
    const s = setup({ downloadFails: true });
    s.u.check();
    await settle();
    await s.u.download();
    expect(s.u.state()).toMatchObject({ state: 'error', reason: TEXT.downloadFailed });
    expect(JSON.stringify(s.u.state())).not.toContain('boom');
  });

  it('a check that fails says so in a sentence, not the library\'s text', async () => {
    const clock = new Clock();
    const states: UpdateState[] = [];
    const u = createUpdater({
      support: { supported: true, mode: 'release' }, current: '0.2.1', driver: async () => ({ check: async () => { throw new Error('ENOTFOUND github.com secret'); } } as unknown as UpdateDriver),
      idle: () => true, emit: (s) => states.push(s), fetch: fakeFetch({}) as never, publicKey: UPDATE_TEST_PUBLIC_KEY, after: clock.after,
    });
    u.check();
    await settle();
    expect(u.state()).toMatchObject({ state: 'error', reason: TEXT.checkFailed });
    expect(JSON.stringify(states)).not.toContain('ENOTFOUND');
  });

  it('a version number that is not a version is treated as nothing new', async () => {
    const s = setup({ found: { version: '<b>9</b>', releaseBase: RELEASE } });
    s.u.check();
    await settle();
    expect(s.u.state().state).toBe('none');
  });

  it('install: only from ready, only when idle, and only the file that was verified', async () => {
    let idle = true;
    const s = setup({ idle: () => idle });
    await s.u.install();
    expect(s.calls).not.toContain('install');
    s.u.check();
    await settle();
    await s.u.download();
    idle = false;
    expect(await s.u.install()).toMatchObject({ state: 'ready', notice: TEXT.busy });
    expect(s.calls).not.toContain('install');
    idle = true;
    await s.u.install();
    expect(s.calls.filter((c) => c === 'install')).toHaveLength(1);
  });

  it('a file that changed after it was verified is not installed', async () => {
    const s = setup();
    s.u.check();
    await settle();
    await s.u.download();
    writeFileSync(s.file, Buffer.alloc(5000, 9));
    await s.u.install();
    expect(s.u.state()).toMatchObject({ state: 'error', reason: TEXT.tampered });
    expect(s.calls).not.toContain('install');
    expect(existsSync(s.file)).toBe(false);
  });

  it('Install when I close the app: asks the driver, shows it, and does not quit', async () => {
    const s = setup();
    s.u.check();
    await settle();
    await s.u.later(); // not ready yet: nothing
    expect(s.calls).not.toContain('quit:true');
    await s.u.download();
    await s.u.later();
    expect(s.calls).toContain('quit:true');
    expect(s.u.state()).toMatchObject({ state: 'ready', onQuit: true });
    expect(s.calls).not.toContain('install');
  });

  it('the state sent out never holds more than the fields of UpdateState', async () => {
    const s = setup();
    s.u.check();
    await settle();
    await s.u.download();
    for (const st of s.states) expect(Object.keys(st).every((k) => ['current', 'lastChecked', 'state', 'version', 'notes', 'percent', 'onQuit', 'notice', 'reason', 'url'].includes(k))).toBe(true);
  });
});

describe('wording', () => {
  it('no sentence the person may read carries "Sorry", "Please", an exclamation mark or the word code', () => {
    for (const t of Object.values(TEXT)) {
      expect(t).not.toMatch(/sorry|please|!|\bcodes?\b/i);
    }
  });
});

vi.setConfig({ testTimeout: 15_000 });
