// The AI tools of the editor, run in the main process: one job at a time (a text being written, or a picture being made).
// The window asks for ops (status, start, cancel, take, clear) and gets text, a checked object or a picture as a data: address;
// a provider's own body (read in aiStream.ts) and a provider's key (kept on the server) never reach it.
//
//   - A job belongs to the website "turn" it was started on (api.ts). An answer that arrives after the person changed website,
//     locked the app or signed out is dropped: nothing of it is kept, and a question from another turn is answered "idle".
//   - Progress is told with an event that carries nothing (shared/ipc.ts AI_EVENTS.changed); the window then asks `status`,
//     which holds the text so far. While text arrives the event is sent at most every EMIT_MS.
//   - When Claude declines, stops part of the way or answers in the wrong shape, and the website has a second writer, the same
//     request is asked ONCE more with `avoid: 'claude'`. Never a third time.
//   - Limits of main's own: a text may take 5 minutes in all and 90 seconds without a byte, and hold 2 MB; a picture 3 minutes
//     and 12 MB. Nothing is written to disk and nothing is kept after it is taken or cleared.
// No Electron import and injectable clocks, so the tests run in plain Node.
import { AI_JSON_TOOLS, AI_REASONS, type AiData, type AiError, type AiJsonTool, type AiReason, type AiStart, type AiState, type AiTaken, type AiTextTool, type AiWriter } from '../shared/ai';
import type { CallResult } from '../shared/ipc';
import { claudeReader, createSse, geminiPicture, openaiReader, parseTool, type TextEnd } from './aiStream';

export const TEXT_TOTAL_MS = 5 * 60_000;
export const TEXT_IDLE_MS = 90_000;
export const TEXT_MAX_BYTES = 2 * 1024 * 1024;
export const IMAGE_TOTAL_MS = 3 * 60_000;
export const IMAGE_MAX_BYTES = 12 * 1024 * 1024;
export const EMIT_MS = 80;

type Fail = Extract<CallResult, { ok: false }>;
export type Opened = { ok: true; res: Response; stale: () => boolean } | Fail;

export interface AiDeps {
  /** api.stream: the request of an AI route; the provider's body comes back unread. */
  stream: (name: 'ai.text' | 'ai.image', body: unknown, turn: number, signal: AbortSignal) => Promise<Opened>;
  /** The writers the server lists for this person on the website of `turn` (GET ai); [] when it cannot be asked. */
  writers: (turn: number) => Promise<readonly string[]>;
  /** The turn of the website being worked on now. */
  turn: () => number;
  /** The state moved: tell the windows (no data goes with it). */
  emit: () => void;
  limits?: Partial<{ textTotalMs: number; textIdleMs: number; textMaxBytes: number; imageTotalMs: number; imageMaxBytes: number; emitMs: number }>;
}

type Failure = { error: AiError; reason?: AiReason; retryAfter?: number; provider?: AiWriter | 'gemini' };
/** One try of a text: the answer, a failure that is final, or one the second writer may be asked about. */
type Try =
  | { kind: 'ok'; text: string; data: AiData | null; provider: AiWriter; cutOff: boolean }
  | { kind: 'fail'; again: boolean; failure: Failure }
  | { kind: 'gone' };

// what hides or reorders text never reaches the page (as api.ts cleanData does for every other answer)
const DECEPTIVE = new RegExp('[' + ['\u202a-\u202e', '\u2066-\u2069', '\u{e0000}-\u{e007f}'].join('') + ']', 'gu');
const clean = (s: string): string => s.replace(DECEPTIVE, '');
function cleanDeep<T>(v: T): T {
  if (typeof v === 'string') return clean(v) as T;
  if (Array.isArray(v)) return v.map((x) => cleanDeep(x)) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cleanDeep(x)])) as T;
  return v;
}

const isJsonTool = (t: AiTextTool): t is AiJsonTool => (AI_JSON_TOOLS as readonly string[]).includes(t);

/** A refused request as the reason shown: decided by the status and the server's error id, never by its words. */
export function failureOf(r: Fail): Failure {
  if (r.error === 'site_changed') return { error: 'site_changed' };
  if (r.status === 423 || r.error === 'locked') return { error: 'locked' };
  if (r.status === 401) return { error: 'signed_out' };
  if (r.error === 'not_set_up' || r.status === 409) return { error: 'not_set_up' };
  // a role the tools are not open to, and a website that has none (404 not_for_this_site): the entry is hidden either way
  if (r.status === 403 || r.error === 'not_for_this_site') return { error: 'forbidden' };
  if (r.status === 429 || r.error === 'rate_limited') {
    const wait = typeof r.retryAfter === 'number' && Number.isFinite(r.retryAfter) && r.retryAfter >= 1 ? Math.min(86_400, Math.ceil(r.retryAfter)) : undefined;
    return { error: 'rate_limited', ...(wait ? { retryAfter: wait } : {}) };
  }
  if (r.error === 'invalid' || r.status === 422 || r.status === 400 || r.status === 413) return { error: 'invalid' };
  if (r.error === 'provider_failed') {
    const reason = AI_REASONS.find((x) => x === r.reason);
    const provider = (['claude', 'openai', 'gemini'] as const).find((x) => x === r.provider);
    return { error: 'provider_failed', ...(reason ? { reason } : {}), ...(provider ? { provider } : {}) };
  }
  if (r.status === 0 && (r.error === 'network' || r.error === 'timeout' || r.error === 'no_server')) return { error: 'network' };
  return { error: 'failed' };
}

export function createAi(deps: AiDeps) {
  const L = {
    textTotalMs: TEXT_TOTAL_MS, textIdleMs: TEXT_IDLE_MS, textMaxBytes: TEXT_MAX_BYTES, imageTotalMs: IMAGE_TOTAL_MS, imageMaxBytes: IMAGE_MAX_BYTES, emitMs: EMIT_MS,
    ...(deps.limits ?? {}),
  };
  let seq = 0;
  let state: AiState = { state: 'idle' };
  /** The turn the state (and what waits to be taken) belongs to. */
  let owner = -1;
  let taken: AiTaken = null;
  /** The running job; null once it ended, was stopped or was dropped. Every await in a run is followed by `job !== mine`. */
  let job: { id: number; abort: AbortController; timedOut: boolean; total: ReturnType<typeof setTimeout> | null } | null = null;
  let emitTimer: ReturnType<typeof setTimeout> | null = null;
  let lastEmit = 0;

  /** Tells the windows now, or (while text arrives) at most every emitMs. */
  function tell(now: boolean): void {
    const send = () => {
      if (emitTimer) clearTimeout(emitTimer);
      emitTimer = null;
      lastEmit = Date.now();
      deps.emit();
    };
    if (now) return send();
    if (emitTimer) return;
    const wait = L.emitMs - (Date.now() - lastEmit);
    if (wait <= 0) send();
    else emitTimer = setTimeout(send, wait);
  }

  function endJob(): void {
    if (job?.total) clearTimeout(job.total);
    job = null;
  }

  /** Everything is forgotten: the job (its request is given up), what was written so far, and what waited to be taken. */
  function drop(): void {
    const had = job !== null || state.state !== 'idle' || taken !== null;
    job?.abort.abort();
    endJob();
    taken = null;
    state = { state: 'idle' };
    owner = -1;
    if (had) tell(true);
  }

  function failed(id: number, kind: 'text' | 'image', f: Failure): void {
    endJob();
    // the website changed, the app locked or the session ended under the job: there is nothing to say on this screen any more
    if (f.error === 'site_changed' || f.error === 'locked' || f.error === 'signed_out') return drop();
    state = { state: 'failed', id, kind, ...f };
    tell(true);
  }

  /** Reads a body to its end. `onChunk` may stop it by answering a failure. Null: read to the end. */
  async function read(mine: NonNullable<typeof job>, opened: Extract<Opened, { ok: true }>, max: number, idleMs: number | null, onChunk: (bytes: Uint8Array) => void): Promise<Failure | 'gone' | 'broken' | null> {
    const reader = opened.res.body?.getReader();
    if (!reader) return 'broken';
    const stop = () => void reader.cancel().catch(() => {});
    const announced = Number(opened.res.headers.get('content-length'));
    if (Number.isFinite(announced) && announced > max) {
      stop();
      return { error: 'too_large' };
    }
    let size = 0;
    let idle: ReturnType<typeof setTimeout> | null = null;
    let idled = false;
    const arm = () => {
      if (idleMs === null) return;
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => {
        idled = true;
        stop();
      }, idleMs);
    };
    try {
      for (;;) {
        arm();
        let step: ReadableStreamReadResult<Uint8Array>;
        try {
          step = await reader.read();
        } catch {
          if (job !== mine) return 'gone';
          return mine.timedOut || idled ? { error: 'timeout' } : 'broken';
        }
        if (job !== mine) {
          stop();
          return 'gone';
        }
        if (opened.stale()) {
          stop();
          return { error: 'site_changed' };
        }
        if (idled || mine.timedOut) return { error: 'timeout' };
        if (step.done) return null;
        size += step.value.byteLength;
        if (size > max) {
          stop();
          return { error: 'too_large' };
        }
        onChunk(step.value);
      }
    } finally {
      if (idle) clearTimeout(idle);
    }
  }

  async function tryText(mine: NonNullable<typeof job>, arg: Extract<AiStart, { kind: 'text' }>, turn: number, second: boolean): Promise<Try> {
    const body = { tool: arg.tool, input: arg.input, ...(second ? { avoid: 'claude' as const } : {}) };
    let opened: Opened;
    try {
      opened = await deps.stream('ai.text', body, turn, mine.abort.signal);
    } catch {
      return job === mine ? { kind: 'fail', again: false, failure: { error: 'invalid' } } : { kind: 'gone' };
    }
    if (job !== mine) {
      if (opened.ok) void opened.res.body?.cancel().catch(() => {});
      return { kind: 'gone' };
    }
    if (!opened.ok) return { kind: 'fail', again: false, failure: mine.timedOut ? { error: 'timeout' } : failureOf(opened) };
    const provider = (['claude', 'openai'] as const).find((p) => p === opened.res.headers.get('x-ai-provider'));
    if (!provider) {
      void opened.res.body?.cancel().catch(() => {});
      return { kind: 'fail', again: false, failure: { error: 'failed' } };
    }
    // only Claude's own trouble sends the request to the second writer; what the second writer answers is final
    const again = provider === 'claude' && !second;
    const sse = createSse();
    const reader = provider === 'claude' ? claudeReader() : openaiReader();
    const show = () => {
      if (state.state === 'running' && state.id === mine.id && state.kind === 'text') {
        state = { ...state, text: isJsonTool(arg.tool) ? '' : clean(reader.text()), provider, second };
        tell(false);
      }
    };
    show();
    const feed = (events: string[]) => {
      let added = false;
      for (const e of events) if (reader.feed(e)) added = true;
      if (added) show();
    };
    const stopped = await read(mine, opened, L.textMaxBytes, L.textIdleMs, (bytes) => feed(sse.push(bytes)));
    if (stopped === 'gone') return { kind: 'gone' };
    if (stopped === 'broken') return { kind: 'fail', again, failure: { error: 'broken', provider } };
    if (stopped) return { kind: 'fail', again: false, failure: { ...stopped, provider } };
    feed(sse.end());
    const end: TextEnd = reader.end() ?? 'open';
    if (end === 'declined') return { kind: 'fail', again, failure: { error: 'declined', provider } };
    if (end === 'bad_shape') return { kind: 'fail', again, failure: { error: 'bad_answer', provider } };
    if (end === 'error' || end === 'open') return { kind: 'fail', again, failure: { error: 'broken', provider } };
    const text = clean(reader.text());
    if (isJsonTool(arg.tool)) {
      const data = parseTool(arg.tool, reader.last());
      if (!data) return { kind: 'fail', again, failure: { error: 'bad_answer', provider } };
      return { kind: 'ok', text: '', data: cleanDeep(data), provider, cutOff: false };
    }
    if (!text.trim()) return { kind: 'fail', again, failure: { error: 'bad_answer', provider } };
    return { kind: 'ok', text, data: null, provider, cutOff: end === 'cut_off' };
  }

  async function runText(mine: NonNullable<typeof job>, arg: Extract<AiStart, { kind: 'text' }>, turn: number): Promise<void> {
    let r = await tryText(mine, arg, turn, false);
    let second = false;
    if (r.kind === 'fail' && r.again) {
      const writers = await deps.writers(turn).catch(() => [] as readonly string[]);
      if (job !== mine) return;
      if (writers.includes('openai')) {
        second = true;
        if (state.state === 'running' && state.id === mine.id && state.kind === 'text') {
          state = { ...state, text: '', provider: null, second: true };
          tell(true);
        }
        r = await tryText(mine, arg, turn, true);
      }
    }
    if (r.kind === 'gone' || job !== mine) return;
    if (r.kind === 'fail') return failed(mine.id, 'text', r.failure);
    endJob();
    state = { state: 'done', id: mine.id, kind: 'text', tool: arg.tool, text: r.text, data: r.data, provider: r.provider, second, cutOff: r.cutOff };
    taken = { kind: 'text', tool: arg.tool, text: r.text, data: r.data, provider: r.provider, second, cutOff: r.cutOff };
    tell(true);
  }

  async function runImage(mine: NonNullable<typeof job>, arg: Extract<AiStart, { kind: 'image' }>, turn: number): Promise<void> {
    const { kind: _kind, ...body } = arg;
    let opened: Opened;
    try {
      opened = await deps.stream('ai.image', body, turn, mine.abort.signal);
    } catch {
      if (job === mine) failed(mine.id, 'image', { error: 'invalid' });
      return;
    }
    if (job !== mine) {
      if (opened.ok) void opened.res.body?.cancel().catch(() => {});
      return;
    }
    if (!opened.ok) return failed(mine.id, 'image', mine.timedOut ? { error: 'timeout' } : failureOf(opened));
    const chunks: Uint8Array[] = [];
    const stopped = await read(mine, opened, L.imageMaxBytes, null, (bytes) => void chunks.push(bytes));
    if (stopped === 'gone' || job !== mine) return;
    if (stopped === 'broken') return failed(mine.id, 'image', { error: 'broken', provider: 'gemini' });
    if (stopped) return failed(mine.id, 'image', stopped);
    const all = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
    let at = 0;
    for (const c of chunks) {
      all.set(c, at);
      at += c.byteLength;
    }
    const picture = geminiPicture(all);
    if (!picture) return failed(mine.id, 'image', { error: 'no_picture', provider: 'gemini' });
    endJob();
    taken = { kind: 'image', url: picture.url, mime: picture.mime };
    state = { state: 'done', id: mine.id, kind: 'image' };
    tell(true);
  }

  /** What is kept belongs to the turn it was made on: once the website is another one, it is gone. */
  const mineOf = (turn: number): boolean => {
    if (owner !== -1 && owner !== deps.turn()) drop();
    return owner !== -1 && owner === turn;
  };

  return {
    /** The job as the window may see it; "idle" for a window of another turn. */
    status: (turn: number): AiState => (mineOf(turn) ? state : { state: 'idle' }),
    /** Starts a job (the argument was checked by the IPC layer and is checked again against the route). One at a time:
     * a second one answers `busy` and changes nothing. Answers at once; the work goes on and tells through the event. */
    start(arg: AiStart, turn: number): AiState {
      if (job) return { state: 'failed', id: 0, kind: arg.kind, error: 'busy' };
      if (turn !== deps.turn() || turn < 0) return { state: 'failed', id: 0, kind: arg.kind, error: 'site_changed' };
      taken = null;
      const mine = { id: ++seq, abort: new AbortController(), timedOut: false, total: null as ReturnType<typeof setTimeout> | null };
      mine.total = setTimeout(() => {
        mine.timedOut = true;
        mine.abort.abort();
      }, arg.kind === 'text' ? L.textTotalMs : L.imageTotalMs);
      job = mine;
      owner = turn;
      state = arg.kind === 'text' ? { state: 'running', id: mine.id, kind: 'text', tool: arg.tool, text: '', provider: null, second: false } : { state: 'running', id: mine.id, kind: 'image' };
      tell(true);
      const run = arg.kind === 'text' ? runText(mine, arg, turn) : runImage(mine, arg, turn);
      void run.catch(() => {
        if (job === mine) failed(mine.id, arg.kind, { error: 'failed' });
      });
      return state;
    },
    /** Stop: the request is given up. What a text had written so far stays readable (state `cancelled`). */
    cancel(turn: number): AiState {
      if (!mineOf(turn)) return { state: 'idle' };
      if (job && state.state === 'running') {
        const { id, kind } = state;
        const text = state.kind === 'text' ? state.text : '';
        job.abort.abort();
        endJob();
        state = { state: 'cancelled', id, kind, text };
        tell(true);
      }
      return state;
    },
    /** The finished answer, once: it leaves main when the window takes it. */
    take(turn: number): AiTaken {
      if (!mineOf(turn) || state.state !== 'done') return null;
      const out = taken;
      taken = null;
      state = { state: 'idle' };
      owner = -1;
      return out;
    },
    /** Forgets what is shown (a result not wanted, a failure read). A running job is left alone: Stop is `cancel`. */
    clear(turn: number): AiState {
      if (mineOf(turn) && !job) {
        taken = null;
        state = { state: 'idle' };
        owner = -1;
      }
      return mineOf(turn) ? state : { state: 'idle' };
    },
    /** The app locked or the session ended: nothing of the job stays. */
    stop: drop,
    /** The website may have changed: a job of another turn is dropped. */
    siteChanged(): void {
      if (owner !== -1 && owner !== deps.turn()) drop();
    },
    busy: (): boolean => job !== null,
  };
}

export type Ai = ReturnType<typeof createAi>;
