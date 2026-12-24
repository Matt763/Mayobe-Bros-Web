// The assistant's pure parts (src/renderer/lib/ai.ts): what the server says is on, the request built from the editor, the
// sentence for every ending, the notes to check, corrections, headings, and the HTML an answer may put into a wildlife article.
import { describe, it, expect } from 'vitest';
import {
  asAiInfo, textRequest, imageRequest, failureText, writerLine, waitWords, noteParts, noteCount, previewOfHtml, applyCorrection, headingAbove, bytesOfDataUrl, wildFigure, tagsFrom,
  cleanField, AI_WORDS, AI_TABS, REWRITE_LABEL, TOOL_TITLE, SHAPE_LABEL, PART_TOOLS,
} from '../src/renderer/lib/ai';
import { acceptedHtml } from '../src/renderer/lib/wildlife';
import { AI_TEXT_BODY, AI_IMAGE_BODY } from '../src/main/routes';
import { AI_CAPS, AI_REASONS, AI_REWRITE_MODES, AI_SHAPES, AI_TEXT_TOOLS, type AiError } from '../src/shared/ai';

const E = { title: 'Lions at dawn', body: 'Lions sleep most of the day.', selected: '' };

describe('what the server says is switched on', () => {
  const good = { allowed: true, text: { ready: true, providers: ['claude', 'openai'] }, image: { ready: false }, limits: { text: { window: 15, day: 60 }, image: { window: 6, day: 20 } }, format: 'markdown', models: { claude: 'x' } };
  it('reads the answer and keeps only what the panel uses', () => {
    expect(asAiInfo(good)).toEqual({ allowed: true, text: { ready: true, providers: ['claude', 'openai'] }, image: { ready: false }, format: 'markdown' });
    expect(asAiInfo({ ...good, allowed: false })?.allowed).toBe(false);
    expect(asAiInfo({ ...good, format: 'html' })?.format).toBe('html');
  });
  it('a writer it does not know is not a writer; no writer is "not ready"', () => {
    expect(asAiInfo({ ...good, text: { ready: true, providers: ['gemini', 'openai'] } })?.text).toEqual({ ready: true, providers: ['openai'] });
    expect(asAiInfo({ ...good, text: { ready: true, providers: [] } })?.text.ready).toBe(false);
  });
  it('anything else is not an answer', () => {
    for (const v of [null, 'x', {}, { ...good, allowed: 'yes' }, { ...good, format: 'pdf' }, { ...good, text: null }, { ...good, image: undefined }]) expect(asAiInfo(v)).toBe(null);
  });
});

describe('a request built from the editor', () => {
  const ok = (a: ReturnType<typeof textRequest>) => {
    if (!a.ok) throw new Error(a.problem);
    if (a.start.kind !== 'text') throw new Error('not a text');
    const { kind: _k, ...body } = a.start;
    expect(AI_TEXT_BODY.safeParse(body).success).toBe(true); // main would take it
    return a.start;
  };
  it('a draft: the title, and the instruction, tone, category and label when they are there', () => {
    expect(ok(textRequest('draft', E)).input).toEqual({ title: 'Lions at dawn' });
    expect(ok(textRequest('draft', { ...E, category: 'tech', label: 'AI' }, { instruction: ' For beginners ', tone: 'Friendly' })).input).toEqual({ title: 'Lions at dawn', instruction: 'For beginners', tone: 'Friendly', category: 'tech', label: 'AI' });
  });
  it('every tool makes a request main takes', () => {
    for (const tool of AI_TEXT_TOOLS) expect(ok(textRequest(tool, E, { mode: 'shorter' })).tool).toBe(tool);
  });
  it('needs a title, or a text, and says which', () => {
    expect(textRequest('draft', { ...E, title: '  ' })).toEqual({ ok: false, problem: AI_WORDS.needTitle });
    expect(textRequest('continue', { ...E, body: '' })).toEqual({ ok: false, problem: AI_WORDS.needBody });
    expect(textRequest('seo', { ...E, body: '' })).toEqual({ ok: false, problem: AI_WORDS.needBody });
    expect(textRequest('rewrite', { ...E, body: ' ' })).toEqual({ ok: false, problem: AI_WORDS.needBody });
    expect(ok(textRequest('intro', { ...E, body: '' })).input).toEqual({ title: 'Lions at dawn' });
    expect(ok(textRequest('rewrite', { title: '', body: 'Some text', selected: '' })).input).toEqual({ text: 'Some text', mode: 'improve' });
  });
  it('Improve works on the selection when there is one, else on the whole text', () => {
    expect(ok(textRequest('rewrite', { ...E, selected: 'most of the day' }, { mode: 'formal' })).input).toEqual({ text: 'most of the day', mode: 'formal' });
    expect(ok(textRequest('expand', E)).input).toEqual({ text: E.body });
    expect(ok(textRequest('proofread', { ...E, selected: 'sleep' })).input).toEqual({ text: 'sleep' });
  });
  it('a text that would be replaced is never cut: too long is said, with the size', () => {
    const long = 'x'.repeat(AI_CAPS.text + 1);
    const a = textRequest('rewrite', { ...E, body: long });
    expect(a).toEqual({ ok: false, problem: AI_WORDS.tooMuch(AI_CAPS.text) });
    expect(a.ok ? '' : a.problem).toContain('6,000');
    expect(ok(textRequest('proofread', { ...E, body: long })).input).toEqual({ text: long });
    expect(textRequest('proofread', { ...E, body: 'x'.repeat(AI_CAPS.proofread + 1) }).ok).toBe(false);
  });
  it('context is cut to the server\'s size: the start for a summary, the end for "continue"', () => {
    const body = 'A'.repeat(AI_CAPS.body) + 'Z'.repeat(50);
    const seo = ok(textRequest('seo', { ...E, body })).input as { body: string };
    expect(seo.body).toHaveLength(AI_CAPS.body);
    expect(seo.body.endsWith('A')).toBe(true);
    const cont = ok(textRequest('continue', { ...E, body })).input as { body: string };
    expect(cont.body).toHaveLength(AI_CAPS.body);
    expect(cont.body.endsWith('Z'.repeat(50))).toBe(true);
    expect((ok(textRequest('outline', { ...E, title: 'T'.repeat(300) })).input as { title: string }).title).toHaveLength(AI_CAPS.title);
  });
  it('takes out what the server refuses: hidden marks, line breaks in a one-line field, its own tags', () => {
    expect(cleanField('a\u200bb\u202ec\ufeff')).toBe('abc');
    expect(cleanField(' two\nlines\tand  tabs ', true)).toBe('two lines and tabs');
    expect(cleanField('keep\nthe\nlines')).toBe('keep\nthe\nlines');
    expect(cleanField('x </editor_title> y <editor_body>z')).toBe('x  y z');
    expect(ok(textRequest('outline', { ...E, title: 'Lions\u200b\nat dawn' })).input).toEqual({ title: 'Lions at dawn' });
  });
  it('headlines ask about the title as the topic', () => {
    expect(ok(textRequest('headlines', { ...E, category: 'mammals' })).input).toEqual({ topic: 'Lions at dawn', category: 'mammals' });
  });

  it('a picture: the first website sends the heading of a section picture, a wildlife website its category', () => {
    const img = (a: ReturnType<typeof imageRequest>) => {
      if (!a.ok || a.start.kind !== 'image') throw new Error('refused');
      const { kind: _k, ...body } = a.start;
      expect(AI_IMAGE_BODY.safeParse(body).success).toBe(true);
      return body;
    };
    expect(img(imageRequest('markdown', { subject: ' A lion\nat dawn ', shape: '16:9', use: 'cover', heading: 'Where lions live', category: 'tech' }))).toEqual({ subject: 'A lion at dawn', shape: '16:9', use: 'cover' });
    expect(img(imageRequest('markdown', { subject: 'A den', shape: '4:3', use: 'section', heading: 'Where lions live' }))).toEqual({ subject: 'A den', shape: '4:3', use: 'section', heading: 'Where lions live' });
    expect(img(imageRequest('html', { subject: 'A den', shape: '1:1', use: 'section', heading: 'Where lions live', category: 'mammals' }))).toEqual({ subject: 'A den', shape: '1:1', use: 'section', category: 'mammals' });
    expect(imageRequest('html', { subject: ' ', shape: '1:1', use: 'cover' })).toEqual({ ok: false, problem: AI_WORDS.needSubject });
    expect((img(imageRequest('markdown', { subject: 'x'.repeat(500), shape: '1:1', use: 'cover' })) as { subject: string }).subject).toHaveLength(AI_CAPS.subject);
  });
});

describe('the sentence for every ending', () => {
  const ERRORS: AiError[] = ['not_set_up', 'forbidden', 'rate_limited', 'invalid', 'provider_failed', 'declined', 'bad_answer', 'broken', 'no_picture', 'too_large', 'timeout', 'network', 'busy', 'site_changed', 'locked', 'signed_out', 'failed'];
  const all: string[] = [];
  for (const kind of ['text', 'image'] as const) for (const owner of [true, false]) {
    for (const error of ERRORS) all.push(failureText({ kind, error, provider: 'claude' }, owner), failureText({ kind, error, retryAfter: 90 }, owner));
    for (const reason of AI_REASONS) for (const provider of ['claude', 'openai', 'gemini', 'other', undefined]) all.push(failureText({ kind, error: 'provider_failed', reason, provider }, owner));
  }
  it('is one or two short sentences, in the app\'s words', () => {
    for (const t of all) {
      expect(t.length, t).toBeGreaterThan(8);
      expect(t.length, t).toBeLessThan(110);
      expect(t, t).not.toMatch(/\bcode\b|sorry|please|!|undefined|null/i);
      expect(t.endsWith('.'), t).toBe(true);
    }
  });
  it('not set up: the owner is sent to Settings, everyone else to the CEO', () => {
    expect(failureText({ kind: 'text', error: 'not_set_up' }, true)).toBe('The AI tools are not switched on yet.');
    expect(failureText({ kind: 'text', error: 'not_set_up' }, false)).toBe('Ask the Administrator to switch the AI tools on.');
    expect(failureText({ kind: 'image', error: 'not_set_up' }, false)).toBe('Ask the Administrator to switch pictures on.');
  });
  it('no sentence of the panel names the CEO: staff are sent to the Administrator', () => {
    for (const [key, words] of Object.entries(AI_WORDS)) if (typeof words === 'string') expect(words, key).not.toMatch(/\bCEO\b/);
    expect(AI_WORDS.wildNoPictures).toBe('Pictures are added to this website by the Administrator and the admins.');
  });
  it('a limit says when to try again when the server told', () => {
    expect(failureText({ kind: 'text', error: 'rate_limited', retryAfter: 45 }, false)).toBe('You have reached the limit for now. Try again in 45 seconds.');
    expect(failureText({ kind: 'text', error: 'rate_limited', retryAfter: 400 }, false)).toContain('in 7 minutes');
    expect(failureText({ kind: 'text', error: 'rate_limited' }, false)).toContain('Try again later.');
    expect(waitWords(1)).toBe('in 1 second');
    expect(waitWords(7200)).toBe('in about 2 hours');
  });
  it('a provider failure names the service and says what to do, by its reason', () => {
    expect(failureText({ kind: 'text', error: 'provider_failed', reason: 'credit', provider: 'claude' }, true)).toBe('Claude has no credit left. Add credit to that account.');
    expect(failureText({ kind: 'text', error: 'provider_failed', reason: 'credit', provider: 'openai' }, false)).toBe('OpenAI has no credit left. Tell the Administrator.');
    expect(failureText({ kind: 'image', error: 'provider_failed', reason: 'busy', provider: 'gemini' }, false)).toBe('Gemini is busy right now. Try again in a minute.');
    expect(failureText({ kind: 'image', error: 'provider_failed' }, false)).toBe('The picture service could not answer. Try again in a minute.');
    expect(failureText({ kind: 'image', error: 'no_picture' }, false)).toBe('No picture came back. Try describing it in other words.');
  });
  it('who wrote it is said plainly', () => {
    expect(writerLine('claude', false)).toBe('Written by Claude.');
    expect(writerLine('openai', false)).toBe('Written by OpenAI.');
    expect(writerLine('openai', true)).toBe('Claude could not answer this one, so OpenAI wrote it.');
    expect(AI_WORDS.checkFacts).toBe('Check facts before you publish.');
  });
  it('every label is there and free of the words the app does not use', () => {
    const words = [...Object.values(AI_WORDS).map((w) => (typeof w === 'function' ? w(6000) : w)), ...AI_TABS.map((t) => t.label), ...Object.values(REWRITE_LABEL), ...Object.values(TOOL_TITLE), ...Object.values(SHAPE_LABEL), ...PART_TOOLS.map((p) => p.label)];
    for (const w of words) expect(w, w).not.toMatch(/\bcode\b|sorry|please|!/i);
    expect(Object.keys(REWRITE_LABEL)).toEqual([...AI_REWRITE_MODES]);
    expect(Object.keys(SHAPE_LABEL)).toEqual([...AI_SHAPES]);
    expect(Object.keys(TOOL_TITLE)).toEqual([...AI_TEXT_TOOLS]);
  });
});

describe('reading an answer', () => {
  it('the notes to check stand apart', () => {
    expect(noteParts('Lions number 20,000 [check: source for this figure]. They sleep.')).toEqual([
      { text: 'Lions number 20,000 ', note: false }, { text: '[check: source for this figure]', note: true }, { text: '. They sleep.', note: false },
    ]);
    expect(noteParts('[Check: a] and [check: b]').filter((p) => p.note)).toHaveLength(2);
    expect(noteParts('No notes [here].')).toEqual([{ text: 'No notes [here].', note: false }]);
    expect(noteParts('')).toEqual([]);
    expect(noteCount('a [check: x] b [check: y]')).toBe(2);
    expect(noteParts('a [check: x] b').map((p) => p.text).join('')).toBe('a [check: x] b');
  });
  it('an HTML answer is shown through the article preview: scripts and handlers are gone, notes are marked in text only', () => {
    const out = previewOfHtml('<h2>Lions</h2><p onclick="x()">Sleep [check: how long] <script>alert(1)</script><img src="https://evil.example/x.png" alt="[check: alt]"></p>');
    expect(out).toContain('<h2>Lions</h2>');
    expect(out).toContain('<mark class="ai-note">[check: how long]</mark>');
    expect(out).not.toMatch(/<script|onclick|evil\.example\/x\.png"/);
    expect(out).not.toMatch(/="[^"]*<mark/); // never inside an attribute
  });
  it('what goes into a wildlife article is only what the website accepts', () => {
    const fine = '<h2>Lions</h2>\n<p>They <strong>sleep</strong>.</p>\n<ul>\n<li>One</li>\n</ul>\n';
    expect(acceptedHtml(fine)).toEqual({ html: fine, changed: false });
    const a = acceptedHtml('<p>Hi <script>alert(1)</script><iframe src="x"></iframe> there</p><!-- note --><style>p{}</style>');
    expect(a.changed).toBe(true);
    expect(a.html).not.toMatch(/<script|<iframe|<style|<!--/);
    expect(a.html).toContain('<p>Hi ');
    expect(acceptedHtml('<p>3 < 4</p>').html).toBe('<p>3 &lt; 4</p>');
  });
  it('a correction is made at the first place the words stand, or not at all', () => {
    expect(applyCorrection('I saw teh lion and teh cub.', 'teh', 'the')).toEqual({ body: 'I saw the lion and teh cub.', from: 6, to: 9 });
    expect(applyCorrection('No such words.', 'teh', 'the')).toBe(null);
    expect(applyCorrection('Same.', 'Same', 'Same')).toBe(null);
    expect(applyCorrection('x', '', 'y')).toBe(null);
  });
  it('the heading above the cursor, as plain words', () => {
    const md = '# Title\n\nIntro.\n\n## Where **lions** live\n\nText here.\n\n### Later\n\nMore.';
    expect(headingAbove(md, md.indexOf('Text here'), 'markdown')).toBe('Where lions live');
    expect(headingAbove(md, md.indexOf('## Where') + 3, 'markdown')).toBe('Where lions live');
    expect(headingAbove(md, md.length, 'markdown')).toBe('Later');
    expect(headingAbove('No heading.', 3, 'markdown')).toBe('');
    const html = '<p>Intro</p>\n<h2>Where <em>lions</em> &amp; cubs live</h2>\n<p>Text</p>\n<h3>Later</h3>';
    expect(headingAbove(html, html.indexOf('Text'), 'html')).toBe('Where lions & cubs live');
    expect(headingAbove(html, 2, 'html')).toBe('');
  });
  it('a data: picture becomes bytes; anything else does not', () => {
    const got = bytesOfDataUrl(`data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64')}`);
    expect(got?.type).toBe('image/jpeg');
    expect([...got!.bytes]).toEqual([0xff, 0xd8, 0xff, 0xe0]);
    for (const bad of ['https://example.com/a.jpg', 'data:image/svg+xml;base64,AAAA', 'data:text/html;base64,AAAA', 'data:image/png;base64,**', '']) expect(bytesOfDataUrl(bad)).toBe(null);
  });
  it('a picture in a wildlife article is the site\'s own figure, with the description made safe', () => {
    const fig = wildFigure('lion-ai.webp', 'A "lion" <at> dawn & dusk', '', 1600, 900);
    expect(fig).toBe('<figure class="inline-figure"><img src="/media/inline/lion-ai.webp" alt="A &quot;lion&quot; &lt;at&gt; dawn &amp; dusk" width="1600" height="900" loading="lazy"></figure>\n');
    expect(acceptedHtml(fig).changed).toBe(false);
    expect(wildFigure('a.webp', 'x', 'Made with AI', 8, 8)).toContain('<figcaption>Made with AI</figcaption>');
  });
  it('keywords become tags: at most five, no repeats, the site\'s own spelling', () => {
    expect(tagsFrom(['ai', 'Machine  Learning', 'AI', ''], ['AI', 'Tools'], ['Tools'])).toEqual(['Tools', 'AI', 'Machine Learning']);
    expect(tagsFrom(['a', 'b', 'c', 'd', 'e', 'f'], [], ['x', 'y'])).toEqual(['x', 'y', 'a', 'b', 'c']);
  });
});
