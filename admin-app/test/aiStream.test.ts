// Reading the AI providers' answers (src/main/aiStream.ts): Claude's and OpenAI's streams however the network cuts them, the
// four JSON tools' shapes, and Gemini's picture.
import { describe, it, expect } from 'vitest';
import { createSse, claudeReader, openaiReader, parseTool, geminiPicture, type TextReader } from '../src/main/aiStream';

const enc = new TextEncoder();
const ev = (type: string, more: Record<string, unknown> = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`;
const delta = (text: string) => ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
const stop = (reason: string) => ev('message_delta', { delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 3 } }) + ev('message_stop');
const chunk = (content: string | null, finish: string | null = null, more: Record<string, unknown> = {}) =>
  `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: content === null ? {} : { content, ...more }, finish_reason: finish }] })}\n\n`;

/** Feeds `body` to a reader in pieces of `size` bytes (the network cuts wherever it likes). */
function run(reader: TextReader, body: string, size = Infinity) {
  const sse = createSse();
  const bytes = enc.encode(body);
  for (let at = 0; at < bytes.length; at += Math.min(size, bytes.length)) for (const e of sse.push(bytes.subarray(at, at + size))) reader.feed(e);
  for (const e of sse.end()) reader.feed(e);
  return { text: reader.text(), end: reader.end() };
}

describe('server-sent events', () => {
  it('gives the data of each event, with \\n, \\r\\n or \\r line ends, comments and other fields skipped', () => {
    const sse = createSse();
    expect(sse.push(enc.encode(': ping\n\nevent: a\ndata: one\n\ndata: two\r\n\r\nid: 7\rdata: three\r\r'))).toEqual(['one', 'two']);
    expect(sse.end()).toEqual(['three']);
  });
  it('joins the data lines of one event and gives a last event that has no blank line after it', () => {
    const sse = createSse();
    expect(sse.push(enc.encode('data: a\ndata:b\n\ndata: tail'))).toEqual(['a\nb']);
    expect(sse.end()).toEqual(['tail']);
  });
  it('waits for the rest of a line cut in two, and of \\r\\n cut between its two bytes', () => {
    const sse = createSse();
    expect(sse.push(enc.encode('data: hel'))).toEqual([]);
    expect(sse.push(enc.encode('lo\r'))).toEqual([]);
    expect(sse.push(enc.encode('\n\r\n'))).toEqual(['hello']);
  });
});

describe('Claude', () => {
  const start = ev('message_start', { message: { id: 'm1', role: 'assistant', content: [] } }) + ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  const normal = start + ev('ping') + delta('Lions ') + delta('sleep a lot.') + ev('content_block_stop', { index: 0 }) + stop('end_turn');

  it('adds up the text deltas and ends on end_turn', () => {
    expect(run(claudeReader(), normal)).toEqual({ text: 'Lions sleep a lot.', end: 'done' });
  });
  it('skips thinking, signatures and every other delta', () => {
    const body = start + ev('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } }) + ev('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'xx' } })
      + ev('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '{"a"' } }) + delta('Only this.') + stop('end_turn');
    expect(run(claudeReader(), body)).toEqual({ text: 'Only this.', end: 'done' });
  });
  it('max_tokens is cut off (the text is kept), refusal is declined, schema_enforcement_failed is a bad shape', () => {
    expect(run(claudeReader(), start + delta('Half a sen') + stop('max_tokens'))).toEqual({ text: 'Half a sen', end: 'cut_off' });
    expect(run(claudeReader(), start + stop('refusal')).end).toBe('declined');
    expect(run(claudeReader(), start + delta('{"a":') + stop('schema_enforcement_failed')).end).toBe('bad_shape');
    expect(run(claudeReader(), start + delta('x') + stop('something_new')).end).toBe('error');
  });
  it('an error event fails the answer, also after text arrived', () => {
    expect(run(claudeReader(), start + delta('Some ') + ev('error', { error: { type: 'overloaded_error', message: 'Overloaded' } })).end).toBe('error');
  });
  it('a line that is not JSON fails the answer', () => {
    expect(run(claudeReader(), start + delta('ok') + 'data: {"type":"content_block_delta","delta":{\n\n' + stop('end_turn')).end).toBe('error');
  });
  it('a stream that stops without a stop reason, or without message_stop, has not ended', () => {
    expect(run(claudeReader(), start + delta('and then')).end).toBe(null);
    expect(run(claudeReader(), start + delta('all of it') + ev('message_delta', { delta: { stop_reason: 'end_turn' } })).end).toBe(null);
  });
  it('the text of a fallback block (or any block that is not text) is not the answer', () => {
    const body = ev('message_start', { message: { model: 'claude-x' } }) + ev('content_block_start', { index: 0, content_block: { type: 'fallback', from: 'a', to: 'b' } })
      + ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'not this' } }) + ev('content_block_stop', { index: 0 })
      + ev('content_block_start', { index: 1, content_block: { type: 'text', text: '' } }) + ev('content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'This.' } }) + stop('end_turn');
    expect(run(claudeReader(), body)).toEqual({ text: 'This.', end: 'done' });
  });
  it('after a hand-over to another model, a JSON answer is only what came after the last fallback block', () => {
    // the documented shape: the model that declined can leave unfinished JSON before the `fallback` block
    const r = claudeReader();
    const feed = (o: unknown) => r.feed(JSON.stringify(o));
    feed({ type: 'message_start', message: { model: 'claude-a' } });
    feed({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    feed({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"seoTitle":"Lio' } });
    feed({ type: 'content_block_stop', index: 0 });
    feed({ type: 'content_block_start', index: 1, content_block: { type: 'fallback', from: { model: 'claude-a' }, to: { model: 'claude-b' } } });
    feed({ type: 'content_block_stop', index: 1 });
    feed({ type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } });
    feed({ type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: '{"seoTitle":"Lions"}' } });
    feed({ type: 'message_delta', delta: { stop_reason: 'end_turn' } });
    feed({ type: 'message_stop' });
    expect(r.end()).toBe('done');
    expect(r.last()).toBe('{"seoTitle":"Lions"}');
    expect(r.text()).toBe('{"seoTitle":"Lio{"seoTitle":"Lions"}'); // prose keeps everything: the next model continues the text
  });
  it('reads the same whatever the size of the network reads, down to one byte', () => {
    for (const size of [1, 2, 3, 7, 16, 64]) expect(run(claudeReader(), normal, size), `size ${size}`).toEqual({ text: 'Lions sleep a lot.', end: 'done' });
  });
  it('keeps a character whose bytes arrive in two reads (é, 象, an emoji)', () => {
    const words = 'Café 象 🦁 naïve — “quoted”';
    const body = start + delta(words) + stop('end_turn');
    for (const size of [1, 2, 3, 5]) expect(run(claudeReader(), body, size).text, `size ${size}`).toBe(words);
  });
});

describe('OpenAI', () => {
  const normal = chunk('') + chunk('Lions ') + chunk('sleep a lot.') + chunk(null, 'stop') + 'data: [DONE]\n\n';
  it('adds up delta.content and ends on stop; [DONE] is the last line', () => {
    expect(run(openaiReader(), normal)).toEqual({ text: 'Lions sleep a lot.', end: 'done' });
  });
  it('length is cut off (the text is kept) and content_filter is declined', () => {
    expect(run(openaiReader(), chunk('Half a sen') + chunk(null, 'length') + 'data: [DONE]\n\n')).toEqual({ text: 'Half a sen', end: 'cut_off' });
    expect(run(openaiReader(), chunk('') + chunk(null, 'content_filter') + 'data: [DONE]\n\n').end).toBe('declined');
  });
  it('a refusal field is declined, whatever the finish reason says', () => {
    expect(run(openaiReader(), chunk(null, null) + chunk('', null, { refusal: 'No.' }) + chunk(null, 'stop') + 'data: [DONE]\n\n').end).toBe('declined');
  });
  it('an error object, or a line that is not JSON, fails the answer', () => {
    expect(run(openaiReader(), chunk('a') + 'data: {"error":{"type":"server_error"}}\n\n').end).toBe('error');
    expect(run(openaiReader(), chunk('a') + 'data: {"choices":[\n\n').end).toBe('error');
    expect(run(openaiReader(), chunk('a') + chunk(null, 'tool_calls') + 'data: [DONE]\n\n').end).toBe('error');
  });
  it('a stream that stops before a finish reason, or without [DONE], has not ended; a chunk with no choice is skipped', () => {
    expect(run(openaiReader(), chunk('and then')).end).toBe(null);
    expect(run(openaiReader(), chunk('a') + chunk(null, 'stop')).end).toBe(null);
    expect(run(openaiReader(), chunk('a') + 'data: {"choices":[],"usage":{"total_tokens":9}}\n\n' + chunk(null, 'stop') + 'data: [DONE]\n\n').end).toBe('done');
  });
  it('reads the same whatever the size of the network reads, multi-byte characters included', () => {
    const words = 'Zèbre 象 🦓';
    const body = chunk(words) + chunk(' fin') + chunk(null, 'stop') + 'data: [DONE]\n\n';
    for (const size of [1, 2, 3, 7, 50]) expect(run(openaiReader(), body, size), `size ${size}`).toEqual({ text: `${words} fin`, end: 'done' });
  });
});

describe('the four tools that answer an object', () => {
  it('takes exactly the agreed shape', () => {
    expect(parseTool('headlines', JSON.stringify({ headlines: [{ title: 'A', why: 'B' }] }))).toEqual({ headlines: [{ title: 'A', why: 'B' }] });
    expect(parseTool('seo', JSON.stringify({ seoTitle: 'T', metaDescription: 'D', keywords: ['a', 'b'], excerpt: 'E' }))).toBeTruthy();
    expect(parseTool('proofread', JSON.stringify({ corrections: [{ original: 'teh', suggestion: 'the', reason: 'Spelling' }], summary: 'One.' }))).toBeTruthy();
    expect(parseTool('social', JSON.stringify({ posts: { x: '1', facebook: '2', linkedin: '3', instagram: '4' } }))).toBeTruthy();
  });
  it('refuses broken JSON, text around the object, a missing or extra field and a wrong type', () => {
    expect(parseTool('seo', '{"seoTitle":"T"')).toBe(null);
    expect(parseTool('seo', 'Here you go: {"seoTitle":"T","metaDescription":"D","keywords":[],"excerpt":"E"}')).toBe(null);
    expect(parseTool('seo', JSON.stringify({ seoTitle: 'T', metaDescription: 'D', keywords: [] }))).toBe(null);
    expect(parseTool('seo', JSON.stringify({ seoTitle: 'T', metaDescription: 'D', keywords: [], excerpt: 'E', html: '<b>x</b>' }))).toBe(null);
    expect(parseTool('headlines', JSON.stringify({ headlines: [{ title: 1, why: 'B' }] }))).toBe(null);
    expect(parseTool('social', JSON.stringify({ posts: { x: '1', facebook: '2', linkedin: '3' } }))).toBe(null);
    expect(parseTool('proofread', JSON.stringify({ corrections: 'none', summary: '' }))).toBe(null);
    expect(parseTool('headlines', JSON.stringify({ headlines: Array.from({ length: 21 }, () => ({ title: 'A', why: 'B' })) }))).toBe(null);
  });
});

describe('Gemini', () => {
  const b64 = (first: number[]) => Buffer.concat([Buffer.from(first), Buffer.alloc(80, 7)]).toString('base64');
  const jpeg = b64([0xff, 0xd8, 0xff, 0xe0]);
  const png = b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const webp = b64([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);
  const answer = (v: unknown) => enc.encode(JSON.stringify(v));
  const step = (content: unknown[]) => ({ type: 'model_output', content });

  it('takes the first image of the steps as a data: address', () => {
    const r = geminiPicture(answer({ id: 'i1', status: 'completed', steps: [step([{ type: 'thought', text: 'x' }]), step([{ type: 'text', text: 'Here.' }, { type: 'image', mime_type: 'image/jpeg', data: jpeg }, { type: 'image', mime_type: 'image/png', data: png }])] }));
    expect(r).toEqual({ url: `data:image/jpeg;base64,${jpeg}`, mime: 'image/jpeg' });
    expect(geminiPicture(answer({ status: 'completed', steps: [step([{ type: 'image', mime_type: 'image/png', data: png }])] }))?.mime).toBe('image/png');
    expect(geminiPicture(answer({ status: 'completed', steps: [step([{ type: 'image', mime_type: 'image/webp', data: webp }])] }))?.mime).toBe('image/webp');
  });
  it('no picture, or a status other than completed, is no picture', () => {
    expect(geminiPicture(answer({ status: 'completed', steps: [step([{ type: 'text', text: 'I cannot draw that.' }])] }))).toBe(null);
    expect(geminiPicture(answer({ status: 'failed', steps: [step([{ type: 'image', mime_type: 'image/jpeg', data: jpeg }])] }))).toBe(null);
    expect(geminiPicture(answer({ status: 'in_progress', steps: [] }))).toBe(null);
    expect(geminiPicture(answer({ status: 'completed' }))).toBe(null);
    expect(geminiPicture(enc.encode('not json'))).toBe(null);
    expect(geminiPicture(new Uint8Array([0xff, 0xfe, 0x00]))).toBe(null);
  });
  it('refuses bytes that are not the picture they are called, another type, and data that is not base64', () => {
    expect(geminiPicture(answer({ status: 'completed', steps: [step([{ type: 'image', mime_type: 'image/png', data: jpeg }])] }))).toBe(null);
    expect(geminiPicture(answer({ status: 'completed', steps: [step([{ type: 'image', mime_type: 'image/svg+xml', data: jpeg }])] }))).toBe(null);
    expect(geminiPicture(answer({ status: 'completed', steps: [step([{ type: 'image', mime_type: 'image/jpeg', data: `${jpeg}"><script>` }])] }))).toBe(null);
    expect(geminiPicture(answer({ status: 'completed', steps: [step([{ type: 'image', mime_type: 'image/jpeg', data: '/9j/' }])] }))).toBe(null);
  });
});
