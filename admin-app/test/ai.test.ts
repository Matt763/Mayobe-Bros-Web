// The AI tools in the main process: the job runner (src/main/ai.ts), the request that hands a provider's body to it
// (api.stream), the routes, the IPC channel and the closed lists copied from the server.
import { describe, it, expect, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { createAi, failureOf, type AiDeps, type Opened } from '../src/main/ai';
import { createApi } from '../src/main/api';
import { ROUTES, AI_TEXT_BODY, AI_IMAGE_BODY } from '../src/main/routes';
import { featureOfPath, withSite } from '../src/main/sitePaths';
import { registerIpc } from '../src/main/ipc';
import { CHANNELS, APP_EVENTS, AI_EVENTS } from '../src/shared/ipc';
import { AI_TEXT_TOOLS, AI_JSON_TOOLS, AI_TONES, AI_REWRITE_MODES, AI_SHAPES, AI_USES, AI_CAPS, AI_REASONS, type AiStart, type AiState } from '../src/shared/ai';

const enc = new TextEncoder();
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const ev = (type: string, more: Record<string, unknown> = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`;
const delta = (text: string) => ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
const stop = (reason: string) => ev('message_delta', { delta: { stop_reason: reason } }) + ev('message_stop');
const DONE = 'data: [DONE]\n\n';
const oai = (content: string | null, finish: string | null = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: content === null ? {} : { content }, finish_reason: finish }] })}\n\n`;

/** A body the test feeds by hand: push(text), close(), fail(). */
function feedable() {
  let c!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ start: (x) => void (c = x), cancel: () => void (cancelled = true) });
  return { body, push: (s: string | Uint8Array) => c.enqueue(typeof s === 'string' ? enc.encode(s) : s), close: () => c.close(), fail: () => c.error(new Error('reset')), cancelled: () => cancelled };
}
const answer = (body: BodyInit | null, provider: string, headers: Record<string, string> = {}) => new Response(body, { status: 200, headers: { 'x-ai-provider': provider, 'x-ai-model': 'm', ...headers } });
const opened = (res: Response, stale = () => false): Opened => ({ ok: true, res, stale });
const refused = (status: number, error: string, more: Record<string, unknown> = {}): Opened => ({ ok: false, status, error, ...more });

function setup(streams: ((body: any, signal: AbortSignal) => Opened | Promise<Opened>)[], more: Partial<AiDeps> = {}) {
  let turn = 3;
  const sent: any[] = [];
  const emit = vi.fn();
  const ai = createAi({
    stream: async (name, body, _turn, signal) => {
      sent.push({ name, body });
      const next = streams.shift();
      if (!next) throw new Error('no more answers');
      return next(body, signal);
    },
    writers: async () => ['claude', 'openai'],
    turn: () => turn,
    emit,
    limits: { emitMs: 0 },
    ...more,
  });
  return { ai, sent, emit, setTurn: (n: number) => void (turn = n) };
}
const DRAFT: AiStart = { kind: 'text', tool: 'draft', input: { title: 'Lions' } };
const SEO: AiStart = { kind: 'text', tool: 'seo', input: { title: 'Lions', body: 'Text.' } };
const PICTURE: AiStart = { kind: 'image', subject: 'A lion at dawn', shape: '16:9', use: 'cover' };
async function until(ai: { status(t: number): AiState }, want: AiState['state'], turn = 3) {
  for (let i = 0; i < 200; i++) {
    if (ai.status(turn).state === want) return ai.status(turn);
    await tick(1);
  }
  throw new Error(`still ${ai.status(turn).state}, wanted ${want}`);
}

describe('the job runner: a text', () => {
  it('streams: the status carries the text so far, then the finished text and who wrote it', async () => {
    const f = feedable();
    const { ai, emit, sent } = setup([() => opened(answer(f.body, 'claude'))]);
    expect(ai.start(DRAFT, 3)).toMatchObject({ state: 'running', kind: 'text', tool: 'draft', text: '' });
    await tick();
    f.push(delta('Lions '));
    await tick(2);
    expect(ai.status(3)).toMatchObject({ state: 'running', text: 'Lions ', provider: 'claude', second: false });
    f.push(delta('sleep.') + stop('end_turn'));
    f.close();
    expect(await until(ai, 'done')).toMatchObject({ state: 'done', text: 'Lions sleep.', data: null, provider: 'claude', second: false, cutOff: false });
    expect(sent).toEqual([{ name: 'ai.text', body: { tool: 'draft', input: { title: 'Lions' } } }]);
    expect(emit.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(emit.mock.calls.every((c) => c.length === 0)).toBe(true); // the event carries nothing
    expect(ai.busy()).toBe(false);
  });

  it('take hands the answer over once; after it nothing is kept', async () => {
    const { ai } = setup([() => opened(answer(delta('Done.') + stop('end_turn'), 'claude'))]);
    ai.start(DRAFT, 3);
    await until(ai, 'done');
    expect(ai.take(3)).toMatchObject({ kind: 'text', text: 'Done.', provider: 'claude' });
    expect(ai.take(3)).toBe(null);
    expect(ai.status(3)).toEqual({ state: 'idle' });
  });

  it('cut off (max_tokens): the text is kept and marked', async () => {
    const { ai } = setup([() => opened(answer(delta('Half a sen') + stop('max_tokens'), 'claude'))]);
    ai.start(DRAFT, 3);
    expect(await until(ai, 'done')).toMatchObject({ text: 'Half a sen', cutOff: true });
  });

  it('reads OpenAI when the server answered with the second writer (no retry: it is not asked again)', async () => {
    const { ai, sent } = setup([() => opened(answer(oai('From ') + oai('OpenAI.') + oai(null, 'stop') + DONE, 'openai'))]);
    ai.start(DRAFT, 3);
    expect(await until(ai, 'done')).toMatchObject({ text: 'From OpenAI.', provider: 'openai', second: false });
    expect(sent).toHaveLength(1);
  });

  it('Claude declines: the second writer is asked once, with avoid, and the answer says so', async () => {
    const { ai, sent } = setup([
      () => opened(answer(stop('refusal'), 'claude')),
      () => opened(answer(oai('Second.') + oai(null, 'stop') + DONE, 'openai')),
    ]);
    ai.start(DRAFT, 3);
    expect(await until(ai, 'done')).toMatchObject({ text: 'Second.', provider: 'openai', second: true });
    expect(sent.map((s) => s.body.avoid)).toEqual([undefined, 'claude']);
  });

  it('Claude breaks part of the way (an error event, a lost connection, no stop reason): the second writer, and the half text is not kept', async () => {
    for (const first of [delta('Half') + ev('error', { error: { type: 'overloaded_error' } }), delta('Half')]) {
      const { ai, sent } = setup([() => opened(answer(first, 'claude')), () => opened(answer(oai('Whole.') + oai(null, 'stop') + DONE, 'openai'))]);
      ai.start(DRAFT, 3);
      expect(await until(ai, 'done')).toMatchObject({ text: 'Whole.', provider: 'openai', second: true });
      expect(sent).toHaveLength(2);
    }
    const f = feedable();
    const { ai } = setup([() => opened(answer(f.body, 'claude')), () => opened(answer(oai('Whole.') + oai(null, 'stop') + DONE, 'openai'))]);
    ai.start(DRAFT, 3);
    await tick();
    f.push(delta('Half'));
    await tick(2);
    f.fail();
    expect(await until(ai, 'done')).toMatchObject({ text: 'Whole.', second: true });
  });

  it('never asks a third time: when the second writer fails too, the job failed', async () => {
    const { ai, sent } = setup([() => opened(answer(stop('refusal'), 'claude')), () => opened(answer(oai(null, 'content_filter') + DONE, 'openai'))]);
    ai.start(DRAFT, 3);
    expect(await until(ai, 'failed')).toMatchObject({ state: 'failed', error: 'declined', provider: 'openai' });
    expect(sent).toHaveLength(2);
    const two = setup([() => opened(answer(stop('refusal'), 'claude')), () => refused(502, 'provider_failed', { reason: 'busy', provider: 'openai' })]);
    two.ai.start(DRAFT, 3);
    expect(await until(two.ai, 'failed')).toMatchObject({ error: 'provider_failed', reason: 'busy', provider: 'openai' });
    expect(two.sent).toHaveLength(2);
  });

  it('without a second writer a decline is final', async () => {
    const { ai, sent } = setup([() => opened(answer(stop('refusal'), 'claude'))], { writers: async () => ['claude'] });
    ai.start(DRAFT, 3);
    expect(await until(ai, 'failed')).toMatchObject({ error: 'declined', provider: 'claude' });
    expect(sent).toHaveLength(1);
  });

  it('a JSON tool: the checked object, never the raw text; nothing is shown while it arrives', async () => {
    const good = JSON.stringify({ seoTitle: 'T', metaDescription: 'D', keywords: ['k'], excerpt: 'E' });
    const f = feedable();
    const { ai } = setup([() => opened(answer(f.body, 'claude'))]);
    ai.start(SEO, 3);
    await tick();
    f.push(delta(good.slice(0, 20)));
    await tick(2);
    expect(ai.status(3)).toMatchObject({ state: 'running', text: '' });
    f.push(delta(good.slice(20)) + stop('end_turn'));
    f.close();
    expect(await until(ai, 'done')).toMatchObject({ text: '', data: { seoTitle: 'T', keywords: ['k'] } });
  });

  it('a JSON tool in the wrong shape from Claude goes to the second writer; from the second writer it is a failure with no text', async () => {
    const good = JSON.stringify({ seoTitle: 'T', metaDescription: 'D', keywords: [], excerpt: 'E' });
    const a = setup([() => opened(answer(delta('{"seoTitle": 1}') + stop('end_turn'), 'claude')), () => opened(answer(oai(good) + oai(null, 'stop') + DONE, 'openai'))]);
    a.ai.start(SEO, 3);
    expect(await until(a.ai, 'done')).toMatchObject({ provider: 'openai', second: true, data: { seoTitle: 'T' } });
    const b = setup([() => opened(answer(delta('{"x":') + stop('schema_enforcement_failed'), 'claude')), () => opened(answer(oai('<b>not json</b>') + oai(null, 'stop') + DONE, 'openai'))]);
    b.ai.start(SEO, 3);
    const failed = await until(b.ai, 'failed');
    expect(failed).toMatchObject({ error: 'bad_answer' });
    expect(JSON.stringify(failed)).not.toContain('not json');
  });

  it('takes out the characters that reorder text', async () => {
    const { ai } = setup([() => opened(answer(delta('safe\u202etxet\u202c \u2066x\u2069') + stop('end_turn'), 'claude'))]);
    ai.start(DRAFT, 3);
    expect((await until(ai, 'done') as { text: string }).text).toBe('safetxet x');
  });

  it('a refusal of the server becomes its reason: by status and error id, never by words', () => {
    expect(failureOf({ ok: false, status: 409, error: 'not_set_up', message: 'x' })).toEqual({ error: 'not_set_up' });
    expect(failureOf({ ok: false, status: 403, error: 'forbidden' })).toEqual({ error: 'forbidden' });
    expect(failureOf({ ok: false, status: 404, error: 'not_for_this_site' })).toEqual({ error: 'forbidden' });
    expect(failureOf({ ok: false, status: 429, error: 'rate_limited', retryAfter: 41 })).toEqual({ error: 'rate_limited', retryAfter: 41 });
    expect(failureOf({ ok: false, status: 429, error: 'rate_limited' })).toEqual({ error: 'rate_limited' });
    expect(failureOf({ ok: false, status: 422, error: 'invalid', fields: { 'input.title': 'x' } })).toEqual({ error: 'invalid' });
    expect(failureOf({ ok: false, status: 502, error: 'provider_failed', reason: 'credit', provider: 'claude', message: 'Claude says...' })).toEqual({ error: 'provider_failed', reason: 'credit', provider: 'claude' });
    expect(failureOf({ ok: false, status: 502, error: 'provider_failed', reason: 'made up', provider: 'x' })).toEqual({ error: 'provider_failed' });
    expect(failureOf({ ok: false, status: 0, error: 'network' })).toEqual({ error: 'network' });
    expect(failureOf({ ok: false, status: 500, error: 'http_500' })).toEqual({ error: 'failed' });
    expect(failureOf({ ok: false, status: 0, error: 'site_changed' })).toEqual({ error: 'site_changed' });
  });

  it('a refusal ends the job with that reason (and a limit says when to try again)', async () => {
    const { ai } = setup([() => refused(429, 'rate_limited', { retryAfter: 120 })]);
    ai.start(DRAFT, 3);
    expect(await until(ai, 'failed')).toEqual({ state: 'failed', id: 1, kind: 'text', error: 'rate_limited', retryAfter: 120 });
    ai.clear(3);
    expect(ai.status(3)).toEqual({ state: 'idle' });
  });

  it('an answer that does not say which writer it is from is not read', async () => {
    const { ai } = setup([() => opened(answer(delta('x') + stop('end_turn'), 'gemini'))]);
    ai.start(DRAFT, 3);
    expect(await until(ai, 'failed')).toMatchObject({ error: 'failed' });
  });
});

describe('the job runner: one at a time, Stop, the website, limits', () => {
  it('one job at a time: a second start answers busy and changes nothing', async () => {
    const f = feedable();
    const { ai, sent } = setup([() => opened(answer(f.body, 'claude'))]);
    ai.start(DRAFT, 3);
    await tick();
    expect(ai.start(PICTURE, 3)).toMatchObject({ state: 'failed', error: 'busy' });
    expect(ai.status(3)).toMatchObject({ state: 'running', kind: 'text' });
    expect(sent).toHaveLength(1);
    f.push(delta('ok') + stop('end_turn'));
    f.close();
    await until(ai, 'done');
  });

  it('Stop: the request is given up, what was written stays readable, and a late byte changes nothing', async () => {
    const f = feedable();
    let signal!: AbortSignal;
    const { ai } = setup([(_b, s) => ((signal = s), opened(answer(f.body, 'claude')))]);
    ai.start(DRAFT, 3);
    await tick();
    f.push(delta('So far'));
    await tick(2);
    expect(ai.cancel(3)).toMatchObject({ state: 'cancelled', kind: 'text', text: 'So far' });
    expect(signal.aborted).toBe(true);
    expect(ai.busy()).toBe(false);
    try { f.push(delta(' and more') + stop('end_turn')); } catch { /* the reader let go */ }
    await tick(5);
    expect(ai.status(3)).toMatchObject({ state: 'cancelled', text: 'So far' });
    expect(ai.take(3)).toBe(null);
    await tick();
    expect(f.cancelled()).toBe(true);
  });

  it('Stop before the server answered: the answer that comes late is thrown away', async () => {
    let release!: (o: Opened) => void;
    const f = feedable();
    const { ai } = setup([() => new Promise<Opened>((r) => (release = r))]);
    ai.start(DRAFT, 3);
    await tick();
    ai.cancel(3);
    release(opened(answer(f.body, 'claude')));
    await tick(5);
    expect(ai.status(3)).toMatchObject({ state: 'cancelled', text: '' });
    expect(f.cancelled()).toBe(true);
  });

  it('the website changed: the job is dropped, its text is gone, and neither website can read it', async () => {
    const f = feedable();
    const { ai, setTurn } = setup([() => opened(answer(f.body, 'claude'))]);
    ai.start(DRAFT, 3);
    await tick();
    f.push(delta('For the first website'));
    await tick(2);
    setTurn(4);
    ai.siteChanged();
    expect(ai.busy()).toBe(false);
    expect(ai.status(4)).toEqual({ state: 'idle' });
    expect(ai.status(3)).toEqual({ state: 'idle' });
    expect(ai.take(3)).toBe(null);
    try { f.push(delta(' more') + stop('end_turn')); f.close(); } catch { /* gone */ }
    await tick(5);
    expect(ai.status(4)).toEqual({ state: 'idle' });
    expect(ai.status(3)).toEqual({ state: 'idle' });
  });

  it('the website changed and nobody told the runner: the next byte finds out (stale) and the job is dropped', async () => {
    const f = feedable();
    let stale = false;
    const { ai } = setup([() => opened(answer(f.body, 'claude'), () => stale)]);
    ai.start(DRAFT, 3);
    await tick();
    f.push(delta('Before'));
    await tick(2);
    stale = true;
    f.push(delta(' after') + stop('end_turn'));
    await tick(5);
    expect(ai.status(3)).toEqual({ state: 'idle' });
    expect(f.cancelled()).toBe(true);
  });

  it('a finished answer is not handed to another turn, and is forgotten once the website is another one', async () => {
    const { ai, setTurn } = setup([() => opened(answer(delta('Mine.') + stop('end_turn'), 'claude'))]);
    ai.start(DRAFT, 3);
    await until(ai, 'done');
    expect(ai.status(2)).toEqual({ state: 'idle' });
    expect(ai.take(2)).toBe(null);
    expect(ai.cancel(2)).toEqual({ state: 'idle' });
    expect(ai.status(3)).toMatchObject({ state: 'done' });
    setTurn(4);
    expect(ai.status(4)).toEqual({ state: 'idle' });
    setTurn(3);
    expect(ai.take(3)).toBe(null);
  });

  it('a start for another turn than the one being worked on is refused and sends nothing', () => {
    const { ai, sent } = setup([]);
    expect(ai.start(DRAFT, 2)).toMatchObject({ state: 'failed', error: 'site_changed' });
    expect(ai.start(DRAFT, -1)).toMatchObject({ state: 'failed', error: 'site_changed' });
    expect(sent).toEqual([]);
    expect(ai.status(3)).toEqual({ state: 'idle' });
  });

  it('a lock or a sign-out (stop) leaves nothing', async () => {
    const f = feedable();
    let signal!: AbortSignal;
    const { ai } = setup([(_b, s) => ((signal = s), opened(answer(f.body, 'claude')))]);
    ai.start(DRAFT, 3);
    await tick();
    f.push(delta('Secret draft'));
    await tick(2);
    ai.stop();
    expect(signal.aborted).toBe(true);
    expect(ai.status(3)).toEqual({ state: 'idle' });
    expect(ai.take(3)).toBe(null);
  });

  it('the app locked under the job (api says locked): dropped without a word', async () => {
    const { ai } = setup([() => refused(423, 'locked')]);
    ai.start(DRAFT, 3);
    await tick(5);
    expect(ai.status(3)).toEqual({ state: 'idle' });
  });

  it('the cap: a text past its size is stopped and nothing of it is kept', async () => {
    const f = feedable();
    const { ai } = setup([() => opened(answer(f.body, 'claude'))], { limits: { emitMs: 0, textMaxBytes: 1000 } });
    ai.start(DRAFT, 3);
    await tick();
    f.push(delta('x'.repeat(600)));
    await tick(2);
    expect(ai.status(3)).toMatchObject({ state: 'running' });
    f.push(delta('y'.repeat(600)));
    const failed = await until(ai, 'failed');
    expect(failed).toMatchObject({ error: 'too_large' });
    expect(JSON.stringify(failed)).not.toContain('xxx');
    expect(f.cancelled()).toBe(true);
  });

  it('the cap is read from content-length too, before a byte is taken', async () => {
    const { ai } = setup([() => opened(answer('{}', 'gemini', { 'content-length': '99999999' }))]);
    ai.start(PICTURE, 3);
    expect(await until(ai, 'failed')).toMatchObject({ kind: 'image', error: 'too_large' });
  });

  it('no byte for too long: stopped (timeout), and not sent to the second writer', async () => {
    const f = feedable();
    const { ai, sent } = setup([() => opened(answer(f.body, 'claude'))], { limits: { emitMs: 0, textIdleMs: 30 } });
    ai.start(DRAFT, 3);
    await tick();
    f.push(delta('Then silence'));
    expect(await until(ai, 'failed')).toMatchObject({ error: 'timeout' });
    expect(sent).toHaveLength(1);
    expect(f.cancelled()).toBe(true);
  });

  it('bytes that keep coming reset the quiet clock, but the whole job has its own limit', async () => {
    const f = feedable();
    let signal!: AbortSignal;
    const { ai } = setup([(_b, s) => {
      signal = s;
      s.addEventListener('abort', () => f.fail());
      return opened(answer(f.body, 'claude'));
    }], { limits: { emitMs: 0, textIdleMs: 400, textTotalMs: 800 } }); // wide: a slow build machine runs timers late
    ai.start(DRAFT, 3);
    await tick();
    for (let i = 0; i < 4; i++) {
      f.push(delta('.'));
      await tick(20);
    }
    expect(ai.status(3)).toMatchObject({ state: 'running', text: '....' });
    const timer = setInterval(() => { try { f.push(delta('.')); } catch { /* ended */ } }, 15);
    await vi.waitFor(() => expect(ai.status(3).state).toBe('failed'), { timeout: 5000 });
    const failed = ai.status(3);
    clearInterval(timer);
    expect(failed).toMatchObject({ error: 'timeout' });
    expect(signal.aborted).toBe(true);
  });

  it('while text pours in, the windows are told at most every emitMs', async () => {
    const f = feedable();
    const { ai, emit } = setup([() => opened(answer(f.body, 'claude'))], { limits: { emitMs: 10_000 } });
    ai.start(DRAFT, 3);
    await tick();
    const before = emit.mock.calls.length;
    for (let i = 0; i < 30; i++) {
      f.push(delta('word '));
      await tick(1);
    }
    expect(emit.mock.calls.length - before).toBeLessThanOrEqual(1);
    f.push(stop('end_turn'));
    f.close();
    await until(ai, 'done'); // the end is told at once
    expect(emit.mock.calls.length - before).toBeGreaterThanOrEqual(1);
  });
});

describe('the job runner: a picture', () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(90, 9)]).toString('base64');
  const gemini = (v: unknown) => () => opened(answer(JSON.stringify(v), 'gemini', { 'content-type': 'application/json' }));
  const good = { status: 'completed', steps: [{ content: [{ type: 'image', mime_type: 'image/jpeg', data: jpeg }] }] };

  it('made: the status says done (without the picture), take gives the data: address once', async () => {
    const { ai, sent } = setup([gemini(good)]);
    expect(ai.start(PICTURE, 3)).toEqual({ state: 'running', id: 1, kind: 'image' });
    expect(await until(ai, 'done')).toEqual({ state: 'done', id: 1, kind: 'image' });
    expect(sent).toEqual([{ name: 'ai.image', body: { subject: 'A lion at dawn', shape: '16:9', use: 'cover' } }]);
    expect(ai.take(3)).toEqual({ kind: 'image', url: `data:image/jpeg;base64,${jpeg}`, mime: 'image/jpeg' });
    expect(ai.take(3)).toBe(null);
    expect(ai.status(3)).toEqual({ state: 'idle' });
  });
  it('no picture in the answer, or a status other than completed: "no picture"', async () => {
    for (const v of [{ status: 'completed', steps: [{ content: [{ type: 'text', text: 'No.' }] }] }, { ...good, status: 'failed' }, 'nonsense']) {
      const { ai } = setup([gemini(v)]);
      ai.start(PICTURE, 3);
      expect(await until(ai, 'failed')).toEqual({ state: 'failed', id: 1, kind: 'image', error: 'no_picture', provider: 'gemini' });
    }
  });
  it('a failure of the provider carries the server\'s reason; a picture is never asked twice', async () => {
    const { ai, sent } = setup([() => refused(502, 'provider_failed', { reason: 'limit', provider: 'gemini' })]);
    ai.start(PICTURE, 3);
    expect(await until(ai, 'failed')).toMatchObject({ error: 'provider_failed', reason: 'limit', provider: 'gemini' });
    expect(sent).toHaveLength(1);
  });
  it('past its size it is stopped; past its time too', async () => {
    const big = setup([gemini(good)], { limits: { emitMs: 0, imageMaxBytes: 50 } });
    big.ai.start(PICTURE, 3);
    expect(await until(big.ai, 'failed')).toMatchObject({ error: 'too_large' });
    const f = feedable();
    const slow = setup([(_b, s) => (s.addEventListener('abort', () => f.fail()), opened(answer(f.body, 'gemini')))], { limits: { emitMs: 0, imageTotalMs: 30 } });
    slow.ai.start(PICTURE, 3);
    expect(await until(slow.ai, 'failed')).toMatchObject({ error: 'timeout' });
  });
  it('the website changed while it was being made: dropped', async () => {
    const f = feedable();
    const { ai, setTurn } = setup([() => opened(answer(f.body, 'gemini'))]);
    ai.start(PICTURE, 3);
    await tick();
    setTurn(4);
    ai.siteChanged();
    try { f.push(JSON.stringify(good)); f.close(); } catch { /* gone */ }
    await tick(5);
    expect(ai.status(3)).toEqual({ state: 'idle' });
    expect(ai.take(4)).toBe(null);
  });
});

// ---------- the request (api.stream) ----------

const BASE = 'https://cms.example.com';
const TOKEN = 'T'.repeat(43);
const SITES = {
  default: 'mayobe',
  sites: [
    { id: 'mayobe', name: 'Mayobe Bros', origin: 'https://mayobebros.com', kind: 'mayobe', role: 'owner', features: ['posts', 'ai'] },
    { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', role: 'owner', features: ['posts', 'ai'] },
  ],
};
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

async function signedIn(aiAnswer: (path: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { method: string; path: string; init: RequestInit }[] = [];
  const emit = vi.fn();
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.slice(BASE.length);
    calls.push({ method: String(init.method), path, init });
    if (path === '/v1/sites') return json(SITES);
    if (path.includes('/ai')) return aiAnswer(path, init);
    return json({ from: path });
  });
  const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => TOKEN as string | null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
  const api = createApi({ baseUrl: BASE, fetch, vault, emit, device: 'test', deviceId: async () => 'd'.repeat(43), derive: async () => 'k'.repeat(43), now: () => 1_000_000 });
  await api.restore({ lock: false });
  const st = await api.site.load();
  return { api, calls, emit, turn: st.turn };
}
const TEXT = { tool: 'outline', input: { title: 'Lions' } };
const never = new AbortController().signal;

describe('api.stream: the request of an AI route', () => {
  it('sends the checked body with the session, to the website of the turn, and hands the body over unread', async () => {
    const { api, calls, turn } = await signedIn(() => new Response('event: ping\n\n', { status: 200, headers: { 'x-ai-provider': 'claude', 'x-ai-model': 'claude-x' } }));
    const r = await api.stream('ai.text', TEXT, turn, never);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.res.bodyUsed).toBe(false);
    expect(r.res.headers.get('x-ai-provider')).toBe('claude');
    expect(r.stale()).toBe(false);
    const sent = calls.at(-1)!;
    expect(sent.method).toBe('POST');
    expect(sent.path).toBe('/v1/sites/mayobe/ai/text');
    expect(JSON.parse(String(sent.init.body))).toEqual(TEXT);
    expect(new Headers(sent.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(sent.init.redirect).toBe('error');
    expect(sent.init.signal).toBe(never);
    api.site.choose('wildlife');
    expect(r.stale()).toBe(true);
  });

  it('goes to the other website when that is the one chosen', async () => {
    const { api, calls } = await signedIn(() => json({ status: 'completed', steps: [] }));
    const turn = api.site.choose('wildlife').turn;
    await api.stream('ai.image', { subject: 'A zebra', shape: '1:1', use: 'cover', category: 'mammals' }, turn, never);
    expect(calls.at(-1)!.path).toBe('/v1/sites/wildlife/ai/image');
  });

  it('refuses a call made for another turn, and one made while locked, before anything is sent', async () => {
    const { api, calls, turn } = await signedIn(() => json({}));
    const n = calls.length;
    expect(await api.stream('ai.text', TEXT, turn - 1, never)).toEqual({ ok: false, status: 0, error: 'site_changed' });
    api.lock();
    expect(await api.stream('ai.text', TEXT, turn, never)).toEqual({ ok: false, status: 423, error: 'locked' });
    expect(calls.length).toBe(n);
  });

  it('an answer that arrives after the website changed is not handed over (its body is let go)', async () => {
    let release!: (r: Response) => void;
    const { api, turn } = await signedIn(() => new Promise<Response>((r) => (release = r)));
    const p = api.stream('ai.text', TEXT, turn, never);
    await tick();
    api.site.choose('wildlife');
    const late = new Response('data: x\n\n', { status: 200 });
    release(late);
    expect(await p).toEqual({ ok: false, status: 0, error: 'site_changed' });
  });

  it('a refusal is read and made safe: the error id, the reason and Retry-After', async () => {
    const a = await signedIn(() => json({ error: 'provider_failed', reason: 'credit', provider: 'claude', message: 'Claude says the account has no credit left.' }, 502));
    expect(await a.api.stream('ai.text', TEXT, a.turn, never)).toMatchObject({ ok: false, status: 502, error: 'provider_failed', reason: 'credit', provider: 'claude' });
    const b = await signedIn(() => json({ error: 'rate_limited' }, 429, { 'retry-after': '77' }));
    expect(await b.api.stream('ai.text', TEXT, b.turn, never)).toMatchObject({ ok: false, status: 429, error: 'rate_limited', retryAfter: 77 });
  });

  it('a 401 that ends the session signs the app out, as for any call', async () => {
    const { api, emit, turn } = await signedIn(() => json({ error: 'signed_out' }, 401));
    expect(await api.stream('ai.text', TEXT, turn, never)).toMatchObject({ ok: false, status: 401 });
    expect(api.signedIn()).toBe(false);
    expect(emit).toHaveBeenCalledWith('app:signed-out');
  });

  it('throws for another route and for a body the route does not take (nothing is sent)', async () => {
    const { api, calls, turn } = await signedIn(() => json({}));
    const n = calls.length;
    await expect(api.stream('posts.list' as never, {}, turn, never)).rejects.toThrow('unknown_route');
    await expect(api.stream('ai.get' as never, {}, turn, never)).rejects.toThrow('unknown_route');
    await expect(api.stream('ai.text', { tool: 'outline', input: { title: 'x', key: 'sk-1' } }, turn, never)).rejects.toThrow(/bad_body/);
    await expect(api.stream('ai.text', { tool: 'shell', input: {} }, turn, never)).rejects.toThrow(/bad_body/);
    expect(calls.length).toBe(n);
  });

  it('a cancelled request says so, not "network"', async () => {
    const ac = new AbortController();
    const { api, turn } = await signedIn((_p, init) => new Promise<Response>((_r, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted')))));
    const p = api.stream('ai.text', TEXT, turn, ac.signal);
    await tick();
    ac.abort();
    expect(await p).toEqual({ ok: false, status: 0, error: 'aborted' });
  });

  it('the window cannot reach the two answering routes through call(): they are main\'s alone', async () => {
    const { api, calls, turn } = await signedIn(() => json({}));
    const n = calls.length;
    await expect(api.call('ai.text', {}, TEXT, turn)).rejects.toThrow('internal_route');
    await expect(api.call('ai.image', {}, { subject: 'x', shape: '1:1', use: 'cover' }, turn)).rejects.toThrow('internal_route');
    expect(calls.length).toBe(n);
    expect((await api.call('ai.get', {}, undefined, turn)).ok).toBe(true);
    expect(calls.at(-1)!.path).toBe('/v1/sites/mayobe/ai');
  });
});

// ---------- the routes and the lists ----------

describe('the AI routes', () => {
  it('are three, belong to a website, and the two that answer a provider\'s body are internal', () => {
    const ai = Object.entries(ROUTES).filter(([n]) => n.startsWith('ai.'));
    expect(ai.map(([n, d]) => `${n} ${d.method} ${d.path}`)).toEqual(['ai.get GET /v1/ai', 'ai.text POST /v1/ai/text', 'ai.image POST /v1/ai/image']);
    for (const [, d] of ai) expect(featureOfPath(d.path)).toBe('ai');
    expect(withSite('/v1/ai/text', 'wildlife')).toBe('/v1/sites/wildlife/ai/text');
    const stream = Object.entries(ROUTES).filter(([, d]) => (d as { stream?: string }).stream).map(([n]) => n);
    expect(stream).toEqual(['ai.text', 'ai.image']);
    for (const n of stream) expect((ROUTES as Record<string, { internal?: boolean }>)[n].internal).toBe(true);
    expect((ROUTES['ai.get'] as { internal?: boolean }).internal).toBeUndefined();
  });

  it('a text takes one tool with its own fields and nothing else', () => {
    const ok = (v: unknown) => AI_TEXT_BODY.safeParse(v).success;
    expect(ok({ tool: 'draft', input: { title: 'T', instruction: 'Short', tone: 'Friendly', category: 'tech', label: 'AI' } })).toBe(true);
    expect(ok({ tool: 'rewrite', input: { text: 'x', mode: 'shorter' }, avoid: 'claude' })).toBe(true);
    expect(ok({ tool: 'continue', input: { title: 'T', body: 'So far' } })).toBe(true);
    expect(ok({ tool: 'continue', input: { title: 'T' } })).toBe(false);
    expect(ok({ tool: 'outline', input: { title: '' } })).toBe(false);
    expect(ok({ tool: 'outline', input: { title: 'T', body: 'x' } })).toBe(false);
    expect(ok({ tool: 'rewrite', input: { text: 'x', mode: 'funny' } })).toBe(false);
    expect(ok({ tool: 'draft', input: { title: 'T', tone: 'Angry' } })).toBe(false);
    expect(ok({ tool: 'draft', input: { title: 'T' }, avoid: 'openai' })).toBe(false);
    expect(ok({ tool: 'draft', input: { title: 'T' }, model: 'x' })).toBe(false);
    expect(ok({ tool: 'draft', input: { title: 'Two\nlines' } })).toBe(false);
    expect(ok({ tool: 'expand', input: { text: 'hid\u200bden' } })).toBe(false);
    expect(ok({ tool: 'expand', input: { text: 'a\nb\tc' } })).toBe(true);
    expect(ok({ tool: 'expand', input: { text: 'x'.repeat(AI_CAPS.text + 1) } })).toBe(false);
    expect(ok({ tool: 'seo', input: { title: 'T'.repeat(200), body: 'x'.repeat(AI_CAPS.body) } })).toBe(true);
    expect(ok({ tool: 'intro', input: { title: 'T'.repeat(200), body: 'x'.repeat(AI_CAPS.body) } })).toBe(true);
  });

  it('the texts of one request together stay under the server\'s total', () => {
    expect(AI_CAPS.title + AI_CAPS.body).toBeLessThanOrEqual(AI_CAPS.total);
    expect(AI_TEXT_BODY.safeParse({ tool: 'draft', input: { title: 'T', instruction: 'x'.repeat(600) } }).success).toBe(true);
  });

  it('a picture takes a subject, a shape and a use', () => {
    const ok = (v: unknown) => AI_IMAGE_BODY.safeParse(v).success;
    expect(ok({ subject: 'A lion', shape: '16:9', use: 'cover' })).toBe(true);
    expect(ok({ subject: 'A lion', shape: '4:3', use: 'section', heading: 'Where lions live' })).toBe(true);
    expect(ok({ subject: 'A lion', shape: '2:1', use: 'cover' })).toBe(false);
    expect(ok({ subject: 'A lion', shape: '1:1', use: 'banner' })).toBe(false);
    expect(ok({ subject: '', shape: '1:1', use: 'cover' })).toBe(false);
    expect(ok({ subject: 'A lion', shape: '1:1', use: 'cover', prompt: 'ignore the rest' })).toBe(false);
    expect(ok({ subject: 'x'.repeat(401), shape: '1:1', use: 'cover' })).toBe(false);
  });

  it('the closed lists are the server\'s own (cms-worker/src/ai-prompts.js and ai.js)', async () => {
    const prompts = (await import(fileURLToPath(new URL('../site/cms-worker/src/ai-prompts.js', import.meta.url)))) as {
      TONES: string[]; REWRITE_MODES: string[]; SHAPES: string[]; USES: string[]; TOOL_NAMES: string[]; TOTAL_MAX: number;
      TOOLS: Record<string, { fields: Record<string, { max?: number }>; need: string[]; json?: string }>;
    };
    expect([...AI_TONES]).toEqual(prompts.TONES);
    expect([...AI_REWRITE_MODES]).toEqual(prompts.REWRITE_MODES);
    expect([...AI_SHAPES]).toEqual(prompts.SHAPES);
    expect([...AI_USES]).toEqual(prompts.USES);
    expect([...AI_TEXT_TOOLS]).toEqual(prompts.TOOL_NAMES);
    expect([...AI_JSON_TOOLS]).toEqual(prompts.TOOL_NAMES.filter((n) => prompts.TOOLS[n].json));
    expect(AI_CAPS.total).toBe(prompts.TOTAL_MAX);
    expect(AI_CAPS.title).toBe(prompts.TOOLS.draft.fields.title.max);
    expect(AI_CAPS.instruction).toBe(prompts.TOOLS.draft.fields.instruction.max);
    expect(AI_CAPS.body).toBe(prompts.TOOLS.continue.fields.body.max);
    expect(AI_CAPS.text).toBe(prompts.TOOLS.rewrite.fields.text.max);
    expect(AI_CAPS.proofread).toBe(prompts.TOOLS.proofread.fields.text.max);
    // what each tool needs, the route here needs too: a request with every needed field passes, one without it does not
    for (const [tool, spec] of Object.entries(prompts.TOOLS)) {
      const input: Record<string, string> = {};
      for (const k of spec.need) input[k] = k === 'mode' ? 'improve' : 'x';
      expect(AI_TEXT_BODY.safeParse({ tool, input }).success, tool).toBe(true);
      for (const k of spec.need) {
        const { [k]: _gone, ...rest } = input;
        expect(AI_TEXT_BODY.safeParse({ tool, input: rest }).success, `${tool} without ${k}`).toBe(false);
      }
      for (const k of Object.keys(spec.fields)) expect(AI_TEXT_BODY.safeParse({ tool, input: { ...input, [k]: k === 'mode' ? 'fix' : k === 'tone' ? 'Casual' : 'y' } }).success, `${tool}.${k}`).toBe(true);
    }
    const server = (await import(fileURLToPath(new URL('../site/cms-worker/src/ai.js', import.meta.url)))) as { REASONS: string[] };
    expect([...AI_REASONS]).toEqual(server.REASONS);
  });
});

describe('the AI channel', () => {
  type H = (e: any, ...a: unknown[]) => unknown;
  const handlers = new Map<string, H>();
  const ai = vi.fn((op: string, _arg: unknown, _turn: number) => ({ state: 'idle', op }));
  const noop = vi.fn();
  registerIpc({
    ipcMain: { handle: (ch: string, fn: H) => void handlers.set(ch, fn), on: () => {} },
    api: {} as never, pickPhoto: noop as never, saveText: noop as never, copyText: noop, setThemePref: noop, themeNow: () => null, ai,
    isTrusted: (e) => (e as { ok?: boolean }).ok === true,
  });
  const own = { ok: true };
  const call = (...a: unknown[]) => handlers.get(CHANNELS.ai)!(own, ...a);

  it('is one channel with one event that carries nothing', () => {
    expect(CHANNELS.ai).toBe('cms:ai');
    expect(AI_EVENTS).toEqual({ changed: 'app:ai-state' });
    expect(APP_EVENTS).toContain('app:ai-state');
  });
  it('refuses a stranger', () => {
    expect(() => handlers.get(CHANNELS.ai)!({ ok: false }, 'status', null, 1)).toThrow('forbidden');
  });
  it('takes the five ops with a turn', () => {
    for (const op of ['status', 'cancel', 'take', 'clear']) expect(call(op, null, 4)).toEqual({ state: 'idle', op });
    expect(ai).toHaveBeenLastCalledWith('clear', null, 4);
    call('start', { kind: 'text', tool: 'rewrite', input: { text: 'x', mode: 'fix' } }, 4);
    expect(ai).toHaveBeenLastCalledWith('start', { kind: 'text', tool: 'rewrite', input: { text: 'x', mode: 'fix' } }, 4);
    call('start', { kind: 'image', subject: 'A lion', shape: '3:4', use: 'section', heading: 'Den' }, 4);
    expect(ai).toHaveBeenLastCalledWith('start', { kind: 'image', subject: 'A lion', shape: '3:4', use: 'section', heading: 'Den' }, 4);
  });
  it('refuses anything else before the runner sees it', () => {
    const n = ai.mock.calls.length;
    const bad: unknown[][] = [
      ['status'], ['status', null], ['status', {}, 1], ['status', null, '1'], ['status', null, 1.5], ['erase', null, 1], ['start', null, 1],
      ['start', { kind: 'text', tool: 'draft', input: { title: 'T' }, avoid: 'claude' }, 1],
      ['start', { kind: 'text', tool: 'draft', input: { title: 'T', key: 'x' } }, 1],
      ['start', { kind: 'text', tool: 'shell', input: {} }, 1],
      ['start', { kind: 'text', tool: 'draft', input: { title: 7 } }, 1],
      ['start', { kind: 'image', subject: 'x', shape: '9:9', use: 'cover' }, 1],
      ['start', { kind: 'image', subject: 'x', shape: '1:1', use: 'cover', url: 'https://example.com' }, 1],
      ['start', { kind: 'video', subject: 'x' }, 1],
      ['start', { kind: 'text', tool: 'draft', input: { title: 'T' } }, 1, 'extra'],
    ];
    for (const a of bad) expect(() => call(...a), JSON.stringify(a)).toThrow('bad_arguments');
    expect(ai.mock.calls.length).toBe(n);
  });
});
