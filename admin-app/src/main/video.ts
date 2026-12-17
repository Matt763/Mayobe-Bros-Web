// Video for a post, made in the main process with an ffmpeg program found on this computer (Phase D). The renderer never sees a path
// or a command: it asks for ops (tools, pick, start, status, take, cancel, discard) and gets numbers and bytes.
//
// What is made (docs/media-conversion.md): WebM (VP9, CRF 33, no sound unless asked, then Opus), at most 720 p (or 480 p), never
// enlarged, metadata removed; a poster still as WebP; and an MP4 (H.264, CRF 23) ONLY when this ffmpeg lists libx264 (x264 is GPL:
// whether to ship such a build is the owner's decision, so the licence-safe default is WebM alone). Each file is at most 8,000,000
// bytes (the server's ceiling): a bigger result is refused with the size it would need, never quietly made worse.
//
// Safety: ffmpeg is run with an argument array (never a shell), with a time limit, from a private temporary folder that is removed
// afterwards; the input path comes only from the system file dialog; nothing is sent over a network (`-protocol_whitelist file`).
// Only type imports from 'electron' and injectable process functions, so the tests run in plain Node.
import { spawn as nodeSpawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, extname, join } from 'node:path';
import { VIDEO_MAX_BYTES, VIDEO_HEIGHTS, type VideoHeight } from '../shared/media';

export const INPUT_EXT = Object.freeze(['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi'] as const);
export const MAX_INPUT_BYTES = 2_000_000_000;
export const TIMEOUT_MS = 20 * 60_000;
export const CRF_WEBM = 33;
export const CRF_MP4 = 23;

export type VideoOptions = { height: VideoHeight; keepSound: boolean };
export type Tools = { path: string; webm: boolean; opus: boolean; x264: boolean; webp: boolean };
export type VideoState =
  | { state: 'idle' }
  | { state: 'running'; percent: number; step: string }
  | { state: 'done'; webm: number; mp4: number | null; poster: number; width: number; height: number }
  | { state: 'failed'; error: VideoError; need?: number; max?: number }
  | { state: 'cancelled' };
export type VideoError = 'no_ffmpeg' | 'no_encoder' | 'unreadable' | 'too_big' | 'timeout' | 'failed' | 'no_input' | 'busy';
export type VideoFiles = { webm: Uint8Array; mp4: Uint8Array | null; poster: Uint8Array };

// ---------- finding ffmpeg ----------

/** ffmpeg, in this order: `resources/ffmpeg/ffmpeg(.exe)` next to the packaged app, the FFMPEG_PATH variable, then PATH. Null when none. */
export function findFfmpeg(
  { resourcesPath, env, platform = process.platform, exists = existsSync }: { resourcesPath?: string; env: Record<string, string | undefined>; platform?: string; exists?: (p: string) => boolean },
): string | null {
  const exe = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  if (resourcesPath) {
    const p = join(resourcesPath, 'ffmpeg', exe);
    if (exists(p)) return p;
  }
  const fromEnv = env.FFMPEG_PATH;
  if (fromEnv && !/[\u0000-\u001f]/.test(fromEnv) && exists(fromEnv)) return fromEnv;
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, exe);
    if (exists(p)) return p;
  }
  return null;
}

/** What `ffmpeg -encoders` lists (text). */
export function encodersOf(text: string): Pick<Tools, 'webm' | 'opus' | 'x264' | 'webp'> {
  const has = (n: string) => new RegExp(`^\\s*[VAS][A-Z.]{5}\\s+${n}\\b`, 'm').test(text);
  return { webm: has('libvpx-vp9'), opus: has('libopus'), x264: has('libx264'), webp: has('libwebp') };
}

// ---------- the arguments (pure) ----------

const COMMON = ['-hide_banner', '-nostdin', '-y', '-protocol_whitelist', 'file', '-loglevel', 'error'] as const;
/** The scale filter: at most `height` high, even width, never larger than the picture that came in. */
export const scaleFilter = (height: number): string => `scale=-2:'min(${height},ih)':flags=lanczos,format=yuv420p`;

export function webmArgs(input: string, out: string, o: VideoOptions): string[] {
  return [
    ...COMMON, '-i', input, '-map', '0:v:0', ...(o.keepSound ? ['-map', '0:a:0?'] : ['-an']),
    '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
    '-vf', scaleFilter(o.height),
    '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', String(CRF_WEBM), '-row-mt', '1', '-deadline', 'good', '-cpu-used', '2', '-g', '240',
    ...(o.keepSound ? ['-c:a', 'libopus', '-b:a', '64k', '-ac', '2'] : []),
    '-f', 'webm', '-progress', 'pipe:1', '-nostats', out,
  ];
}

export function mp4Args(input: string, out: string, o: VideoOptions): string[] {
  return [
    ...COMMON, '-i', input, '-map', '0:v:0', ...(o.keepSound ? ['-map', '0:a:0?'] : ['-an']),
    '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
    '-vf', scaleFilter(o.height),
    '-c:v', 'libx264', '-crf', String(CRF_MP4), '-preset', 'slow', '-profile:v', 'high', '-movflags', '+faststart',
    ...(o.keepSound ? ['-c:a', 'aac', '-b:a', '96k', '-ac', '2'] : []),
    '-f', 'mp4', '-progress', 'pipe:1', '-nostats', out,
  ];
}

/** One still, as WebP: `at` seconds in (0 for a clip shorter than that). */
export function posterArgs(input: string, out: string, at: number, height: number): string[] {
  return [
    ...COMMON, ...(at > 0 ? ['-ss', at.toFixed(2)] : []), '-i', input, '-map', '0:v:0', '-frames:v', '1', '-an', '-map_metadata', '-1',
    '-vf', `scale=-2:'min(${height},ih)':flags=lanczos`, '-c:v', 'libwebp', '-quality', '80', '-f', 'webp', out,
  ];
}

/** `Duration: 00:00:03.00` in what `ffmpeg -i` prints, in seconds (0 when absent). */
export function durationOf(text: string): number {
  const m = /Duration:\s*(\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(text);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}
/** The last `out_time_us=` (or out_time_ms, which ffmpeg also writes in microseconds) of the -progress output, in seconds. */
export function progressSeconds(text: string): number {
  let last = -1;
  for (const m of text.matchAll(/^out_time_(?:us|ms)=(\d+)$/gm)) last = Number(m[1]);
  return last < 0 ? 0 : last / 1_000_000;
}

// ---------- the size budget (pure) ----------

export type Fit = { ok: true } | { ok: false; need: number; max: number; retry: VideoHeight | null };
/** Is a made file within the ceiling? When not: the size it came to, and 480 p as the retry when this was 720 p. */
export function fitBudget(size: number, height: VideoHeight, max = VIDEO_MAX_BYTES): Fit {
  if (size <= max) return { ok: true };
  const lower = VIDEO_HEIGHTS.find((h) => h < height) ?? null;
  return { ok: false, need: size, max, retry: lower };
}

// ---------- running ffmpeg ----------

export type Run = { code: number | null; out: string; err: string; timedOut: boolean; cancelled: boolean };
export type Spawn = typeof nodeSpawn;
type Child = { kill: (s?: NodeJS.Signals) => boolean };

function run(
  spawn: Spawn,
  bin: string,
  argv: string[],
  { timeoutMs, onOut, hold }: { timeoutMs: number; onOut?: (chunk: string) => void; hold?: (c: Child) => void },
): Promise<Run> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let timedOut = false;
    let cancelled = false;
    const child = spawn(bin, argv, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    hold?.({ kill: (s) => { cancelled = true; return child.kill(s); } });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout?.on('data', (d: Buffer) => { const t = d.toString('utf8'); out = (out + t).slice(-20_000); onOut?.(t); });
    child.stderr?.on('data', (d: Buffer) => { err = (err + d.toString('utf8')).slice(-20_000); });
    child.on('error', () => { clearTimeout(timer); resolve({ code: null, out, err, timedOut, cancelled }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err, timedOut, cancelled }); });
  });
}

export type VideoDeps = {
  resourcesPath?: string;
  env?: Record<string, string | undefined>;
  spawn?: Spawn;
  timeoutMs?: number;
  max?: number;
  tmp?: string;
};

/** One converter per app: one picked file and one job at a time. */
export function createVideo(deps: VideoDeps = {}) {
  const env = deps.env ?? process.env;
  const spawn = deps.spawn ?? nodeSpawn;
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;
  const max = deps.max ?? VIDEO_MAX_BYTES;
  let tools: Tools | null = null;
  let picked: { path: string; name: string; size: number } | null = null;
  let state: VideoState = { state: 'idle' };
  let files: VideoFiles | null = null;
  let dir: string | null = null;
  let current: Child | null = null;

  async function discoverTools(): Promise<Tools | null> {
    if (tools) return tools;
    const path = findFfmpeg({ resourcesPath: deps.resourcesPath, env });
    if (!path) return null;
    const r = await run(spawn, path, [...COMMON.slice(0, 1), '-encoders'], { timeoutMs: 15_000 });
    if (r.code !== 0) return null;
    tools = { path, ...encodersOf(r.out) };
    return tools;
  }

  async function cleanup() {
    const d = dir;
    dir = null;
    if (d) await rm(d, { recursive: true, force: true }).catch(() => {});
  }

  async function stopped() {
    await cleanup();
    files = null;
    state = { state: 'cancelled' };
  }

  async function fail(error: VideoError, extra: { need?: number; max?: number } = {}) {
    await cleanup();
    files = null;
    state = { state: 'failed', error, ...extra };
  }

  return {
    /** What this computer can do: { found, webm, mp4, sound }, never a path. */
    async tools(): Promise<{ found: boolean; webm: boolean; mp4: boolean; sound: boolean }> {
      const t = await discoverTools();
      return t ? { found: true, webm: t.webm && t.webp, mp4: t.x264, sound: t.opus } : { found: false, webm: false, mp4: false, sound: false };
    },
    /** The file chosen in the system dialog (the only way a path gets here). */
    setPicked(path: string): { name: string; size: number } | { error: 'not_video' | 'too_big' } {
      if (!INPUT_EXT.includes(extname(path).toLowerCase() as (typeof INPUT_EXT)[number])) return { error: 'not_video' };
      let st;
      try {
        st = statSync(path);
      } catch {
        return { error: 'not_video' };
      }
      if (!st.isFile()) return { error: 'not_video' };
      if (st.size > MAX_INPUT_BYTES) return { error: 'too_big' };
      picked = { path, name: basename(path), size: st.size };
      void cleanup();
      files = null;
      state = { state: 'idle' };
      return { name: picked.name, size: picked.size };
    },
    status: (): VideoState => state,
    /** Converts the picked file. Resolves when it has finished (the renderer meanwhile asks status). */
    async start(o: VideoOptions): Promise<VideoState> {
      if (state.state === 'running') return { state: 'failed', error: 'busy' };
      if (!picked) return { state: 'failed', error: 'no_input' };
      const t = await discoverTools();
      if (!t) {
        await fail('no_ffmpeg');
        return state;
      }
      if (!t.webm || !t.webp || (o.keepSound && !t.opus)) {
        await fail('no_encoder');
        return state;
      }
      await cleanup();
      files = null;
      state = { state: 'running', percent: 0, step: 'Reading the video' };
      try {
        dir = await mkdtemp(join(deps.tmp ?? tmpdir(), `mayobe-video-${randomBytes(4).toString('hex')}-`), { encoding: 'utf8' });
        const input = picked.path;
        const probe = await run(spawn, t.path, ['-hide_banner', '-nostdin', '-protocol_whitelist', 'file', '-i', input], { timeoutMs: 30_000 });
        const seconds = durationOf(probe.err);
        if (!/Video:/.test(probe.err)) {
          await fail('unreadable');
          return state;
        }
        const size = /,\s*(\d{2,5})x(\d{2,5})[\s,[]/.exec(probe.err);
        const srcW = size ? Number(size[1]) : 0;
        const srcH = size ? Number(size[2]) : 0;
        const encode = async (label: string, argv: string[], from: number, to: number) => {
          state = { state: 'running', percent: from, step: label };
          const r = await run(spawn, t.path, argv, {
            timeoutMs,
            hold: (c) => { current = c; },
            onOut: (chunk) => {
              if (seconds > 0 && state.state === 'running') {
                const p = Math.min(1, progressSeconds(chunk) / seconds);
                state = { state: 'running', percent: Math.round(from + (to - from) * p), step: label };
              }
            },
          });
          current = null;
          return r;
        };
        const webmPath = join(dir, 'clip.webm');
        const w = await encode('Making the WebM video', webmArgs(input, webmPath, o), 0, t.x264 ? 55 : 90);
        if (w.cancelled) return (await stopped(), state);
        if (w.timedOut) return (await fail('timeout'), state);
        if (w.code !== 0) return (await fail('failed'), state);
        const webmSize = (await stat(webmPath)).size;
        const fit = fitBudget(webmSize, o.height, max);
        if (!fit.ok) return (await fail('too_big', { need: fit.need, max: fit.max }), state);
        let mp4Path: string | null = null;
        let mp4Size: number | null = null;
        if (t.x264) {
          mp4Path = join(dir, 'clip.mp4');
          const m = await encode('Making the MP4 video', mp4Args(input, mp4Path, o), 55, 90);
          if (m.cancelled) return (await stopped(), state);
          if (m.timedOut) return (await fail('timeout'), state);
          if (m.code !== 0) return (await fail('failed'), state);
          mp4Size = (await stat(mp4Path)).size;
          const f2 = fitBudget(mp4Size, o.height, max);
          if (!f2.ok) return (await fail('too_big', { need: f2.need, max: f2.max }), state);
        }
        const posterPath = join(dir, 'poster.webp');
        state = { state: 'running', percent: 92, step: 'Taking the poster picture' };
        const at = seconds > 2 ? 1 : 0;
        const p = await run(spawn, t.path, posterArgs(input, posterPath, at, 720), { timeoutMs: 60_000, hold: (c) => { current = c; } });
        current = null;
        if (p.cancelled) return (await stopped(), state);
        if (p.code !== 0) return (await fail('failed'), state);
        files = {
          webm: new Uint8Array(await readFile(webmPath)),
          mp4: mp4Path ? new Uint8Array(await readFile(mp4Path)) : null,
          poster: new Uint8Array(await readFile(posterPath)),
        };
        await cleanup(); // the bytes are in memory; the folder goes now
        const height = srcH > 0 ? Math.min(o.height, srcH) : o.height;
        const width = srcW > 0 && srcH > 0 ? Math.round((srcW * height) / srcH / 2) * 2 : 0;
        state = { state: 'done', webm: files.webm.byteLength, mp4: files.mp4 ? files.mp4.byteLength : null, poster: files.poster.byteLength, width, height };
        return state;
      } catch {
        await fail('failed');
        return state;
      }
    },
    /** The made files, once (they leave main when the renderer takes them). */
    take(): VideoFiles | null {
      const f = files;
      files = null;
      if (f) state = { state: 'idle' };
      return f;
    },
    cancel(): void {
      current?.kill('SIGKILL');
      if (state.state === 'running') state = { state: 'cancelled' };
    },
    /** Forget the picked file and anything made (leaving the screen, locking, signing out). */
    async discard(): Promise<void> {
      current?.kill('SIGKILL');
      picked = null;
      files = null;
      state = { state: 'idle' };
      await cleanup();
    },
  };
}

export type Video = ReturnType<typeof createVideo>;
