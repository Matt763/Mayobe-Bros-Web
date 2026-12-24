// The AI tools of the editor, the parts main and the renderer share: the closed lists (the server's own, cms-worker/src/ai-prompts.js;
// test/ai.test.ts reads that file and fails when they differ), the sizes, and what the renderer may know about a job.
// Pure: no Node, no DOM, no zod. The key of a provider is never here: it stays on the server.

export const AI_TEXT_TOOLS = Object.freeze(['draft', 'outline', 'intro', 'conclusion', 'faq', 'continue', 'expand', 'rewrite', 'headlines', 'seo', 'proofread', 'social'] as const);
export type AiTextTool = (typeof AI_TEXT_TOOLS)[number];
/** The four tools that answer one JSON object; every other tool answers text in the website's own format. */
export const AI_JSON_TOOLS = Object.freeze(['headlines', 'seo', 'proofread', 'social'] as const);
export type AiJsonTool = (typeof AI_JSON_TOOLS)[number];
export const AI_TONES = Object.freeze(['Professional', 'Casual', 'Friendly', 'Authoritative', 'Conversational', 'Academic'] as const);
export type AiTone = (typeof AI_TONES)[number];
export const AI_REWRITE_MODES = Object.freeze(['improve', 'shorter', 'longer', 'formal', 'casual', 'fix', 'simpler', 'natural'] as const);
export type AiRewriteMode = (typeof AI_REWRITE_MODES)[number];
export const AI_SHAPES = Object.freeze(['16:9', '1:1', '4:3', '3:4'] as const);
export type AiShape = (typeof AI_SHAPES)[number];
export const AI_USES = Object.freeze(['cover', 'section'] as const);
export type AiUse = (typeof AI_USES)[number];
export type AiWriter = 'claude' | 'openai';
export type AiFormat = 'markdown' | 'html';

/** The server's caps, in characters (ai-prompts.js): what one field and one request may hold. */
export const AI_CAPS = Object.freeze({
  title: 200, instruction: 600, line: 80, body: 20_000, text: 6000, proofread: 12_000, total: 24_000, subject: 400, heading: 200, category: 40,
});
/** The server's closed list of why a provider could not answer (ai.js REASONS). */
export const AI_REASONS = Object.freeze(['key', 'credit', 'limit', 'busy', 'connection', 'model', 'request'] as const);
export type AiReason = (typeof AI_REASONS)[number];

/** What a text tool is given: only these fields, each one text. */
export type AiTextInput =
  | { tool: 'draft'; input: { title: string; instruction?: string; tone?: AiTone; category?: string; label?: string } }
  | { tool: 'outline'; input: { title: string } }
  | { tool: 'intro' | 'conclusion' | 'faq'; input: { title: string; body?: string } }
  | { tool: 'continue'; input: { title: string; body: string } }
  | { tool: 'expand'; input: { text: string } }
  | { tool: 'rewrite'; input: { text: string; mode: AiRewriteMode } }
  | { tool: 'headlines'; input: { topic: string; category?: string } }
  | { tool: 'seo' | 'social'; input: { title: string; body: string } }
  | { tool: 'proofread'; input: { text: string } };
export type AiImageInput = { subject: string; shape: AiShape; use: AiUse; heading?: string; category?: string };
/** What `cms.ai('start', ...)` takes. */
export type AiStart = ({ kind: 'text' } & AiTextInput) | ({ kind: 'image' } & AiImageInput);

/** The answers of the four JSON tools, after main checked their shape. */
export type AiHeadlines = { headlines: { title: string; why: string }[] };
export type AiSeo = { seoTitle: string; metaDescription: string; keywords: string[]; excerpt: string };
export type AiProofread = { corrections: { original: string; suggestion: string; reason: string }[]; summary: string };
export type AiSocial = { posts: { x: string; facebook: string; linkedin: string; instagram: string } };
export type AiData = AiHeadlines | AiSeo | AiProofread | AiSocial;

/** Why a job ended without an answer. `provider_failed` carries the server's `reason`; `rate_limited` may carry `retryAfter` (seconds).
 *  declined: the writer would not write this · bad_answer: the answer was not in the agreed shape · broken: the answer stopped
 *  part of the way · no_picture: no picture came back · too_large / timeout: main's own limits. */
export type AiError =
  | 'not_set_up' | 'forbidden' | 'rate_limited' | 'invalid' | 'provider_failed' | 'declined' | 'bad_answer' | 'broken' | 'no_picture'
  | 'too_large' | 'timeout' | 'network' | 'busy' | 'site_changed' | 'locked' | 'signed_out' | 'failed';

/** What the renderer may know about the one job (never a provider's raw answer). `id` goes up with every start.
 *  `second`: the first writer could not answer (declined, stopped part of the way, or the wrong shape) and the second one did. */
export type AiState =
  | { state: 'idle' }
  | { state: 'running'; id: number; kind: 'text'; tool: AiTextTool; text: string; provider: AiWriter | null; second: boolean }
  | { state: 'running'; id: number; kind: 'image' }
  | { state: 'done'; id: number; kind: 'text'; tool: AiTextTool; text: string; data: AiData | null; provider: AiWriter; second: boolean; cutOff: boolean }
  | { state: 'done'; id: number; kind: 'image' }
  | { state: 'failed'; id: number; kind: 'text' | 'image'; error: AiError; reason?: AiReason; retryAfter?: number; provider?: AiWriter | 'gemini' }
  | { state: 'cancelled'; id: number; kind: 'text' | 'image'; text: string };

/** What `take` hands over once: the finished text (and its checked object), or the picture as a data: address. */
export type AiTaken =
  | { kind: 'text'; tool: AiTextTool; text: string; data: AiData | null; provider: AiWriter; second: boolean; cutOff: boolean }
  | { kind: 'image'; url: string; mime: 'image/jpeg' | 'image/png' | 'image/webp' }
  | null;

export const AI_OPS = Object.freeze(['status', 'start', 'cancel', 'take', 'clear'] as const);
export type AiOp = (typeof AI_OPS)[number];
