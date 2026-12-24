// Reading what the AI providers answer. The server hands a provider's body on untouched (cms-worker/src/ai.js: it has no time to
// parse it), so it is read here, in main, and only here: the window never sees a provider's body, only the text added up, a
// checked object, or a picture as a data: address.
//
//   Claude  server-sent events. Only `content_block_delta` events whose delta is a `text_delta` are text (thinking and every
//           other delta are skipped; pings are skipped). `message_delta.delta.stop_reason` says how it ended; an `error` event
//           means it failed.
//   OpenAI  chat completion chunks as server-sent events: `choices[0].delta.content` is text, `choices[0].finish_reason` says
//           how it ended, and the last line is `data: [DONE]`.
//   Gemini  one JSON object: `status`, and the picture is the first `steps[].content[]` item of type `image`.
//
// Every decision is made on a status or on these fields, never on the words of a message. Pure: no Electron, no network.
import { z } from 'zod';
import type { AiData, AiJsonTool } from '../shared/ai';

/** How a writer's answer ended. `open`: the stream stopped without saying how (it broke part of the way). */
export type TextEnd = 'done' | 'cut_off' | 'declined' | 'bad_shape' | 'error' | 'open';

// ---------- server-sent events ----------

/** Splits a byte stream into the `data` of each event. Bytes may arrive cut anywhere: in the middle of a line, of an event, or
 * of one character (the decoder keeps the half until the rest comes). Comment lines and other fields are skipped. */
export function createSse() {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let data: string[] = [];
  const line = (l: string, out: string[]) => {
    if (l === '') {
      if (data.length) out.push(data.join('\n'));
      data = [];
      return;
    }
    if (l.startsWith('data:')) data.push(l.slice(l[5] === ' ' ? 6 : 5));
  };
  const drain = (out: string[]) => {
    for (;;) {
      const at = buffer.search(/\r\n|\n|\r(?!$)/);
      if (at < 0) return;
      const len = buffer.startsWith('\r\n', at) ? 2 : 1;
      line(buffer.slice(0, at), out);
      buffer = buffer.slice(at + len);
    }
  };
  return {
    push(bytes: Uint8Array): string[] {
      const out: string[] = [];
      buffer += decoder.decode(bytes, { stream: true });
      drain(out);
      return out;
    },
    /** The stream is over: what was still waiting (an event without its blank line is given too). */
    end(): string[] {
      const out: string[] = [];
      buffer += decoder.decode();
      drain(out);
      if (buffer) line(buffer.replace(/\r$/, ''), out);
      buffer = '';
      line('', out);
      return out;
    },
  };
}

// ---------- the two writers ----------

export interface TextReader {
  /** One event's data. Answers the text it added ('' for none). */
  feed(data: string): string;
  /** How the answer ended, once it said so; null while it is still coming. */
  end(): TextEnd | null;
  text(): string;
  /** The text one model wrote from start to end: what came after the last hand-over to another model (Claude's `fallback`
   *  block). A JSON answer is read from this, because unfinished JSON of the model that declined can come before it. */
  last(): string;
}

const isObj = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);
function parse(data: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(data);
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

const CLAUDE_STOP: Record<string, TextEnd> = {
  end_turn: 'done', stop_sequence: 'done', max_tokens: 'cut_off', model_context_window_exceeded: 'cut_off', refusal: 'declined', schema_enforcement_failed: 'bad_shape',
};

export function claudeReader(): TextReader {
  let text = '';
  let reason: TextEnd | null = null;
  let failed = false;
  let from = 0; // where the last model's own text begins (moved by each `fallback` block)
  let stopped = false; // message_stop came: a stream that ends without it broke part of the way
  // the kind of each content block, by its index: only a `text` block's deltas are the answer (a `fallback` block, thinking
  // and tool blocks are not)
  const blocks = new Map<number, string>();
  return {
    feed(data) {
      if (failed) return '';
      const ev = parse(data);
      if (!ev || ev.type === 'error') {
        failed = true; // a line that is not JSON, or the provider's own error event: the answer failed
        return '';
      }
      if (ev.type === 'content_block_start' && typeof ev.index === 'number' && isObj(ev.content_block) && typeof ev.content_block.type === 'string') {
        blocks.set(ev.index, ev.content_block.type);
        if (ev.content_block.type === 'fallback') from = text.length;
        return '';
      }
      if (ev.type === 'content_block_delta' && isObj(ev.delta) && ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string') {
        const kind = typeof ev.index === 'number' ? blocks.get(ev.index) : undefined;
        if (kind !== undefined && kind !== 'text') return '';
        text += ev.delta.text;
        return ev.delta.text;
      }
      if (ev.type === 'message_delta' && isObj(ev.delta) && typeof ev.delta.stop_reason === 'string') {
        reason = Object.hasOwn(CLAUDE_STOP, ev.delta.stop_reason) ? CLAUDE_STOP[ev.delta.stop_reason] : 'error';
      }
      if (ev.type === 'message_stop') stopped = true;
      return '';
    },
    end: () => (failed ? 'error' : stopped ? (reason ?? 'error') : null),
    text: () => text,
    last: () => text.slice(from),
  };
}

const OPENAI_FINISH: Record<string, TextEnd> = { stop: 'done', length: 'cut_off', content_filter: 'declined' };

export function openaiReader(): TextReader {
  let text = '';
  let reason: TextEnd | null = null;
  let failed = false;
  let done = false; // `data: [DONE]` came: a stream that ends without it broke part of the way
  return {
    feed(data) {
      if (failed) return '';
      if (data === '[DONE]') {
        done = true;
        return '';
      }
      const ev = parse(data);
      if (!ev || ev.error != null) {
        failed = true;
        return '';
      }
      const choice = Array.isArray(ev.choices) && isObj(ev.choices[0]) ? ev.choices[0] : null;
      if (!choice) return ''; // a chunk with no choice (the usage one)
      let added = '';
      if (isObj(choice.delta)) {
        // the model said no in its own field (the JSON tools): it declined, whatever the finish reason says later
        if (typeof choice.delta.refusal === 'string' && choice.delta.refusal) reason = 'declined';
        if (typeof choice.delta.content === 'string') {
          added = choice.delta.content;
          text += added;
        }
      }
      if (typeof choice.finish_reason === 'string' && reason !== 'declined') {
        reason = Object.hasOwn(OPENAI_FINISH, choice.finish_reason) ? OPENAI_FINISH[choice.finish_reason] : 'error';
      }
      return added;
    },
    end: () => (failed ? 'error' : done ? (reason ?? 'error') : null),
    text: () => text,
    last: () => text,
  };
}

// ---------- the four tools that answer an object ----------

const t = (max: number) => z.string().max(max);
const SHAPES: Record<AiJsonTool, z.ZodType<AiData>> = {
  headlines: z.strictObject({ headlines: z.array(z.strictObject({ title: t(300), why: t(600) })).max(20) }),
  seo: z.strictObject({ seoTitle: t(300), metaDescription: t(600), keywords: z.array(t(100)).max(30), excerpt: t(1000) }),
  proofread: z.strictObject({ corrections: z.array(z.strictObject({ original: t(6000), suggestion: t(6000), reason: t(600) })).max(200), summary: t(2000) }),
  social: z.strictObject({ posts: z.strictObject({ x: t(6000), facebook: t(6000), linkedin: t(6000), instagram: t(6000) }) }),
};

/** The whole answer of a JSON tool as its checked object, or null when it is not one (never shown as it came). */
export function parseTool(tool: AiJsonTool, text: string): AiData | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  const r = SHAPES[tool].safeParse(v);
  return r.success ? r.data : null;
}

// ---------- the picture ----------

const MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type PictureMime = (typeof MIMES)[number];
/** The first characters of the base64 of each kind of picture (its file signature): what is called a JPEG must be one. */
const SIGNATURE: Record<PictureMime, RegExp> = { 'image/jpeg': /^\/9j\//, 'image/png': /^iVBORw0KGgo/, 'image/webp': /^UklGR.{6}XRUJQ/ };

/** The picture in Gemini's answer as a data: address, or null: no picture, a status other than `completed`, or bytes that are
 * not the picture they are called. */
export function geminiPicture(bytes: Uint8Array): { url: string; mime: PictureMime } | null {
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (!isObj(v) || v.status !== 'completed' || !Array.isArray(v.steps)) return null;
  for (const step of v.steps) {
    if (!isObj(step) || !Array.isArray(step.content)) continue;
    for (const item of step.content) {
      if (!isObj(item) || item.type !== 'image') continue;
      const mime = MIMES.find((m) => m === item.mime_type);
      const data = item.data;
      if (!mime || typeof data !== 'string' || data.length < 64 || !SIGNATURE[mime].test(data.slice(0, 24)) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
      return { url: `data:${mime};base64,${data}`, mime };
    }
  }
  return null;
}
