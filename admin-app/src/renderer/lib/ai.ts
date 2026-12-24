// The assistant in the editor, the pure parts (no DOM, so the unit tests run in Node): reading what the server says is switched
// on, building a request from what the editor holds (cleaned and cut to the server's sizes), the sentence for every way a job
// can end, the notes the writer left to check, and the small text operations (a correction, the heading above the cursor).
// The job itself runs in main (src/main/ai.ts); a provider's key and its raw answer never reach this file.
import { AI_CAPS, AI_TONES, type AiError, type AiFormat, type AiReason, type AiRewriteMode, type AiShape, type AiStart, type AiTextTool, type AiTone, type AiUse, type AiWriter } from '../../shared/ai';
import { previewHtml } from './wildlife';

export interface AiInfo {
  allowed: boolean;
  text: { ready: boolean; providers: AiWriter[] };
  image: { ready: boolean };
  format: AiFormat;
}

/** GET ai, checked; null when it is not that answer (the entry then stays hidden). */
export function asAiInfo(v: unknown): AiInfo | null {
  const o = v as { allowed?: unknown; text?: { ready?: unknown; providers?: unknown }; image?: { ready?: unknown }; format?: unknown } | null;
  if (!o || typeof o !== 'object' || typeof o.allowed !== 'boolean' || !o.text || typeof o.text !== 'object' || !o.image || typeof o.image !== 'object') return null;
  if (o.format !== 'markdown' && o.format !== 'html') return null;
  const providers = Array.isArray(o.text.providers) ? o.text.providers.filter((p): p is AiWriter => p === 'claude' || p === 'openai') : [];
  return { allowed: o.allowed, text: { ready: o.text.ready === true && providers.length > 0, providers }, image: { ready: o.image.ready === true }, format: o.format };
}

export type AiTab = 'write' | 'improve' | 'seo' | 'share' | 'picture';
export const AI_TABS: readonly { id: AiTab; label: string }[] = Object.freeze([
  { id: 'write', label: 'Write' }, { id: 'improve', label: 'Improve' }, { id: 'seo', label: 'Title and SEO' }, { id: 'share', label: 'Share' }, { id: 'picture', label: 'Picture' },
]);

export const REWRITE_LABEL: Record<AiRewriteMode, string> = {
  improve: 'Improve', shorter: 'Shorter', longer: 'Longer', formal: 'More formal', casual: 'More casual', fix: 'Fix mistakes', simpler: 'Simpler', natural: 'More natural',
};
export const PART_TOOLS: readonly { tool: 'outline' | 'intro' | 'conclusion' | 'faq' | 'continue'; label: string }[] = Object.freeze([
  { tool: 'outline', label: 'Outline' }, { tool: 'intro', label: 'Introduction' }, { tool: 'conclusion', label: 'Conclusion' }, { tool: 'faq', label: 'Questions' }, { tool: 'continue', label: 'Continue' },
]);
export const TOOL_TITLE: Record<AiTextTool, string> = {
  draft: 'Draft', outline: 'Outline', intro: 'Introduction', conclusion: 'Conclusion', faq: 'Questions and answers', continue: 'Next part', expand: 'Expanded text', rewrite: 'New wording',
  headlines: 'Headline ideas', seo: 'Search fields', proofread: 'Proofreading', social: 'Social posts',
};
export const SHAPE_LABEL: Record<AiShape, string> = { '16:9': 'Wide', '1:1': 'Square', '4:3': 'Classic', '3:4': 'Tall' };
export const TONES: readonly AiTone[] = AI_TONES;

export const AI_WORDS = Object.freeze({
  open: 'Assistant',
  notSetUpOwner: 'The AI tools are not switched on yet.',
  notSetUpOther: 'Ask the Administrator to switch the AI tools on.',
  picturesOffOwner: 'Pictures are not switched on yet.',
  picturesOffOther: 'Ask the Administrator to switch pictures on.',
  toSettings: 'Open Settings',
  checkFacts: 'Check facts before you publish.',
  stoppedEarly: 'It stopped early. Insert this, then use Continue to go on.',
  stopped: 'Stopped. What arrived is below.',
  stoppedEmpty: 'Stopped.',
  needTitle: 'Give the post a title first.',
  needBody: 'Write some text first.',
  needSubject: 'Say what the picture should show.',
  needAlt: 'Describe the picture first.',
  needCredit: 'Say where the picture comes from.',
  tooMuch: (max: number) => `That is too much text at once. Select a part of up to ${max.toLocaleString('en-US')} characters.`,
  replaceAllTitle: 'Replace the whole text?',
  replaceAllText: 'Everything in the article is replaced by this answer. Undo in the editor brings the old text back.',
  moved: 'The text changed since. The answer was put at the cursor instead.',
  htmlCleaned: 'Parts the website does not accept were taken out.',
  aiCredit: 'Image made with AI (Gemini).',
  noMistakes: 'No mistakes found.',
  notFound: 'Not in the text any more',
  applied: 'Applied',
  copied: 'Copied',
  pictureLimitOwner: 'Gemini has reached the limit of this key. Pictures need billing switched on in Google AI Studio.',
  pictureLimitOther: 'Gemini has reached its limit for pictures. Tell the Administrator.',
  wildNoPictures: 'Pictures are added to this website by the Administrator and the admins.',
  libraryNote: 'The picture is added to the website’s pictures.',
});

const NAMES: Record<string, string> = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini' };
const nameOf = (p: string | undefined, kind: 'text' | 'image'): string => (p && NAMES[p]) || (kind === 'image' ? 'The picture service' : 'The writer');

/** "Written by Claude." or, after the first writer could not answer, the plain truth about who did. */
export function writerLine(provider: AiWriter, second: boolean): string {
  return second ? `Claude could not answer this one, so ${NAMES[provider]} wrote it.` : `Written by ${NAMES[provider]}.`;
}

/** "in 2 minutes", "in 40 seconds", "in about 3 hours". */
export function waitWords(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  if (s < 90) return `in ${s} second${s === 1 ? '' : 's'}`;
  if (s < 5400) return `in ${Math.ceil(s / 60)} minutes`;
  return `in about ${Math.round(s / 3600)} hours`;
}

const BY_REASON: Record<AiReason, (n: string, owner: boolean) => string> = {
  key: (n, owner) => `${n} did not accept its key. ${owner ? 'Check it in Settings.' : 'Tell the Administrator.'}`,
  credit: (n, owner) => `${n} has no credit left. ${owner ? 'Add credit to that account.' : 'Tell the Administrator.'}`,
  limit: (n) => `${n} is getting too many requests. Try again in a minute.`,
  busy: (n) => `${n} is busy right now. Try again in a minute.`,
  connection: (n) => `${n} could not be reached. Try again in a minute.`,
  model: (n, owner) => `${n} does not know the model chosen in Settings. ${owner ? 'Choose another one there.' : 'Tell the Administrator.'}`,
  request: (n) => `${n} did not accept the request. Try other words.`,
};

/** One short sentence for a job that ended without an answer. Fixed words: nothing a provider said is in it. */
export function failureText(f: { kind: 'text' | 'image'; error: AiError; reason?: AiReason; retryAfter?: number; provider?: string }, owner: boolean): string {
  switch (f.error) {
    case 'not_set_up': return f.kind === 'image' ? (owner ? AI_WORDS.picturesOffOwner : AI_WORDS.picturesOffOther) : owner ? AI_WORDS.notSetUpOwner : AI_WORDS.notSetUpOther;
    case 'forbidden': return 'The AI tools are not open to your role.';
    case 'rate_limited': return `You have reached the limit for now. Try again ${f.retryAfter ? waitWords(f.retryAfter) : 'later'}.`;
    case 'invalid': return 'This cannot be sent as it is. Shorten it and try again.';
    case 'provider_failed':
      // Google's real answer to a key on its free plan (2026-12-24): 429 "limit: 0 requests per day" for every picture model,
      // told apart from a passing limit by nothing but its words, so the one sentence says both
      if (f.kind === 'image' && f.reason === 'limit') return owner ? AI_WORDS.pictureLimitOwner : AI_WORDS.pictureLimitOther;
      return f.reason ? BY_REASON[f.reason](nameOf(f.provider, f.kind), owner) : `${nameOf(f.provider, f.kind)} could not answer. Try again in a minute.`;
    case 'declined': return `${nameOf(f.provider, f.kind)} declined to write this. Try other words.`;
    case 'bad_answer': return 'The answer could not be read. Try again.';
    case 'broken': return 'The answer stopped part of the way. Try again.';
    case 'no_picture': return 'No picture came back. Try describing it in other words.';
    case 'too_large': return 'The answer was too long to take. Ask for something shorter.';
    case 'timeout': return 'This took too long and was stopped. Try again.';
    case 'network': return 'The server could not be reached. Check the connection and try again.';
    case 'busy': return 'The assistant is still working on the last request.';
    default: return 'Something went wrong. Try again.';
  }
}

// ---------- building a request ----------

// what the server refuses in any field (ai-prompts.js HIDDEN_RE): taken out here, so a pasted invisible mark never fails a request
const HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\uFEFF]/g;
// the tags the server's prompts keep for themselves: it takes them out, so the lengths are counted without them here too
const OWN_TAG = /<\/?editor_[a-z]+>/gi;
/** A field as the server takes it: hidden marks out, trimmed; `line`: one line. Not cut. */
export const cleanField = (s: string, line = false): string => {
  const t = s.replace(HIDDEN, '').replace(OWN_TAG, '');
  return (line ? t.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ') : t).trim();
};
const head = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);
const tail = (s: string, max: number) => (s.length > max ? s.slice(-max) : s);

export interface EditorText {
  title: string;
  body: string;
  /** The selected text ('' when nothing is selected). */
  selected: string;
  category?: string;
  label?: string;
}
export type Asked = { ok: true; start: AiStart } | { ok: false; problem: string };
const problem = (p: string): Asked => ({ ok: false, problem: p });

/** The request of a text tool from what the editor holds. Context (the article behind an introduction, a search title) is cut
 * to the server's size; a text that will be REPLACED (rewrite, expand, proofread) is never cut: too long is said instead. */
export function textRequest(tool: AiTextTool, e: EditorText, more: { instruction?: string; tone?: AiTone | ''; mode?: AiRewriteMode } = {}): Asked {
  const title = head(cleanField(e.title, true), AI_CAPS.title);
  const body = cleanField(e.body);
  const ok = (t: Extract<AiStart, { kind: 'text' }>): Asked => ({ ok: true, start: t });
  if (tool === 'expand' || tool === 'rewrite' || tool === 'proofread') {
    const text = cleanField(e.selected) || body;
    if (!text) return problem(AI_WORDS.needBody);
    const max = tool === 'proofread' ? AI_CAPS.proofread : AI_CAPS.text;
    if (text.length > max) return problem(AI_WORDS.tooMuch(max));
    if (tool === 'rewrite') return ok({ kind: 'text', tool, input: { text, mode: more.mode ?? 'improve' } });
    return ok({ kind: 'text', tool, input: { text } });
  }
  if (!title) return problem(AI_WORDS.needTitle);
  if (tool === 'draft') {
    const instruction = head(cleanField(more.instruction ?? ''), AI_CAPS.instruction);
    const category = head(cleanField(e.category ?? '', true), AI_CAPS.line);
    const label = head(cleanField(e.label ?? '', true), AI_CAPS.line);
    return ok({ kind: 'text', tool, input: { title, ...(instruction ? { instruction } : {}), ...(more.tone ? { tone: more.tone } : {}), ...(category ? { category } : {}), ...(label ? { label } : {}) } });
  }
  if (tool === 'outline') return ok({ kind: 'text', tool, input: { title } });
  if (tool === 'headlines') {
    const category = head(cleanField(e.category ?? '', true), AI_CAPS.line);
    return ok({ kind: 'text', tool, input: { topic: title, ...(category ? { category } : {}) } });
  }
  if (tool === 'continue') return body ? ok({ kind: 'text', tool, input: { title, body: tail(body, AI_CAPS.body) } }) : problem(AI_WORDS.needBody);
  if (tool === 'seo' || tool === 'social') return body ? ok({ kind: 'text', tool, input: { title, body: head(body, AI_CAPS.body) } }) : problem(AI_WORDS.needBody);
  const part = head(body, AI_CAPS.body);
  return ok({ kind: 'text', tool, input: { title, ...(part ? { body: part } : {}) } });
}

/** The request of a picture. The first website sends the heading of a section picture; a "wildlife" website its category. */
export function imageRequest(format: AiFormat, p: { subject: string; shape: AiShape; use: AiUse; heading?: string; category?: string }): Asked {
  const subject = head(cleanField(p.subject, true), AI_CAPS.subject);
  if (!subject) return problem(AI_WORDS.needSubject);
  const heading = format === 'markdown' && p.use === 'section' ? head(cleanField(p.heading ?? '', true), AI_CAPS.heading) : '';
  const category = format === 'html' ? head(cleanField(p.category ?? '', true), AI_CAPS.category) : '';
  return { ok: true, start: { kind: 'image', subject, shape: p.shape, use: p.use, ...(heading ? { heading } : {}), ...(category ? { category } : {}) } };
}

// ---------- reading an answer ----------

const NOTE = /\[check:[^\]\n]{0,300}\]/gi;
/** The text in parts: the notes the writer left to check ("[check: source for this figure]") apart from the rest. */
export function noteParts(text: string): { text: string; note: boolean }[] {
  const out: { text: string; note: boolean }[] = [];
  let at = 0;
  for (const m of text.matchAll(NOTE)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), note: false });
    out.push({ text: m[0], note: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), note: false });
  return out;
}
export const noteCount = (text: string): number => text.match(NOTE)?.length ?? 0;

/** An HTML answer as the panel shows it: only what the article preview lets through (lib/wildlife.ts previewHtml: rebuilt tags,
 * nothing loaded, no link followed), with the notes to check marked. Marks go into text only, never inside a tag. */
export function previewOfHtml(html: string): string {
  return previewHtml(html).split(/(<[^>]*>)/).map((part) => (part.startsWith('<') ? part : part.replace(NOTE, (n) => `<mark class="ai-note">${n}</mark>`))).join('');
}

/** The text with one correction made: the first place `original` stands, or null when it is not there (or nothing would change). */
export function applyCorrection(body: string, original: string, suggestion: string): { body: string; from: number; to: number } | null {
  if (!original || original === suggestion) return null;
  const at = body.indexOf(original);
  return at < 0 ? null : { body: body.slice(0, at) + suggestion + body.slice(at + original.length), from: at, to: at + original.length };
}

const plain = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
/** The nearest heading at or above `pos`, as plain words ('' when there is none): what a section picture is about. */
export function headingAbove(body: string, pos: number, format: AiFormat): string {
  const upTo = body.slice(0, Math.max(0, Math.min(body.length, body.indexOf('\n', pos) < 0 ? body.length : body.indexOf('\n', pos))));
  const all = format === 'html' ? [...upTo.matchAll(/<h[2-4][^>]*>([\s\S]*?)<\/h[2-4]>/g)].map((m) => m[1]) : [...upTo.matchAll(/^#{1,6}[ \t]+(.+?)[ \t]*#*$/gm)].map((m) => m[1]);
  return all.length ? plain(all[all.length - 1]).slice(0, AI_CAPS.heading) : '';
}

/** The bytes of a data: picture main handed over (the window may not fetch, so they are read here). Null when it is not one. */
export function bytesOfDataUrl(url: string): { bytes: Uint8Array<ArrayBuffer>; type: string } | null {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
  if (!m) return null;
  try {
    const bin = atob(m[2]);
    const bytes = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { bytes, type: m[1] };
  } catch {
    return null;
  }
}

/** A value for an attribute written in double quotes. */
export const attrText = (s: string): string => s.replace(/\s+/g, ' ').trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** A picture in a "wildlife" article: the site's own figure, with its credit under it. */
export function wildFigure(name: string, alt: string, credit: string, width: number, height: number): string {
  const cap = credit.trim() ? `<figcaption>${attrText(credit)}</figcaption>` : '';
  return `<figure class="inline-figure"><img src="/media/inline/${name}" alt="${attrText(alt)}" width="${width}" height="${height}" loading="lazy">${cap}</figure>\n`;
}

/** The keywords of the search fields as tags of the first website: at most 5, no repeats, the site's own spelling when it has the tag. */
export function tagsFrom(keywords: readonly string[], siteTags: readonly string[], now: readonly string[]): string[] {
  const out = [...now];
  for (const k of keywords) {
    const word = k.replace(/\s+/g, ' ').trim();
    if (!word) continue;
    const known = siteTags.find((t) => t.toLowerCase() === word.toLowerCase()) ?? word;
    if (out.length < 5 && !out.some((t) => t.toLowerCase() === known.toLowerCase())) out.push(known);
  }
  return out;
}
