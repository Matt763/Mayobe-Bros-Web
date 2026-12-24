// Publish revision, 409 draft_changed, the server's new error ids and the editor's own checks of the server's rules
// (second commit after the hardening of 2026-12-14).
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { render } from 'svelte/server';
import { serverErrorText, rateLimitedText, SERVER_TEXT } from '../src/renderer/lib/serverErrors';
import { frontMatterProblems, RULE_TEXT, hasHidden } from '../src/renderer/lib/rules';
import { publishProblem, keepEarlierText, readEarlierText, dropEarlierText, clearLocalCopies } from '../src/renderer/lib/publish';
import { autosave } from '../src/renderer/lib/autosave';
import { uploadError } from '../src/renderer/lib/picture';

// FieldsForm reaches window.cms through the picture picker at import time: a stand-in, loaded before the component
vi.stubGlobal('window', { cms: {}, addEventListener: () => {}, removeEventListener: () => {} });
const { default: FieldsForm } = await import('../src/renderer/components/FieldsForm.svelte');

const file = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const fail = (error: string, status: number, more: Record<string, unknown> = {}) => ({ ok: false as const, status, error, ...more });

function memory() {
  const m = new Map<string, string>();
  return { get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

describe('item 4: the new server error ids are plain sentences', () => {
  const cases: [string, number, string][] = [
    ['too_many_drafts', 429, 'You have too many drafts. Delete one first.'],
    ['too_many_pictures', 422, 'This post has too many pictures.'],
    ['pictures_too_large', 422, 'The pictures of this post are too large together.'],
    ['unsupported_type', 415, 'That picture type is not supported.'],
    ['picture_not_allowed', 422, 'That picture is not allowed here.'],
    ['bad_name', 422, 'That file name is not available.'],
    ['blocked', 403, 'This change cannot be published from the app.'],
    ['draft_changed', 409, 'This post changed after you opened it. Reload it to see the changes.'],
  ];
  for (const [id, status, text] of cases) {
    it(`${id} says: ${text}`, () => {
      expect(serverErrorText(fail(id, status))).toBe(text);
    });
  }
  it('rate_limited uses Retry-After in seconds, one second singular, a default when it is missing, never absurd', () => {
    expect(serverErrorText(fail('rate_limited', 429, { retryAfter: 37 }))).toBe('Too many requests. Try again in 37 seconds.');
    expect(rateLimitedText(1)).toBe('Too many requests. Try again in 1 second.');
    expect(rateLimitedText(undefined)).toBe('Too many requests. Try again in 60 seconds.');
    expect(rateLimitedText(10 ** 9)).toBe('Too many requests. Try again in 3600 seconds.');
    expect(rateLimitedText(0.2)).toBe('Too many requests. Try again in 1 second.');
  });
  it('an unknown id has no sentence here', () => {
    expect(serverErrorText(fail('something_else', 500))).toBeNull();
    expect(serverErrorText(fail('toString', 500))).toBeNull();
    expect(serverErrorText(fail('draftChanged', 409))).toBeNull();
  });
  it('no sentence uses Sorry, Please or an exclamation mark', () => {
    for (const t of Object.values(SERVER_TEXT)) expect(t).not.toMatch(/sorry|please|!/i);
  });
  it('the publish dialog, the picture upload and autosave all use the table', () => {
    expect(publishProblem(fail('draft_changed', 409, { rev: 9 })).message).toBe(SERVER_TEXT.draftChanged);
    expect(publishProblem(fail('rate_limited', 429, { retryAfter: 12 })).message).toBe('Too many requests. Try again in 12 seconds.');
    expect(publishProblem(fail('blocked', 403)).message).toBe(SERVER_TEXT.blocked);
    expect(uploadError(fail('too_many_pictures', 422))).toBe(SERVER_TEXT.too_many_pictures);
    expect(uploadError(fail('unsupported_type', 415))).toBe(SERVER_TEXT.unsupported_type);
    expect(uploadError(fail('rate_limited', 429, { retryAfter: 5 }))).toBe('Too many requests. Try again in 5 seconds.');
  });
  it('autosave says too_many_drafts plainly and keeps the text', async () => {
    const store = memory();
    const a = autosave('NEW', {
      rev: 1, userId: 1, clientKey: 'k'.repeat(20), storage: store,
      save: async () => fail('too_many_drafts', 429),
    } as never);
    a.change({ data: { title: 'T' }, body: 'text' });
    await a.flush();
    let p: { message: string } | null = null;
    a.problem.subscribe((v) => (p = v))();
    expect(p).toMatchObject({ message: 'You have too many drafts. Delete one first.' });
    expect(a.pending()).toBe(true);
  });
});

describe('item 1 and 2: publish sends rev; draft_changed keeps the text', () => {
  const ed = file('../src/renderer/screens/Editor.svelte');
  it('doPublish puts the editor revision in every publish call', () => {
    expect(ed).toContain('{ rev: saver.rev() }');
    expect(ed).toMatch(/cms\.call\('drafts\.publish', \{ draftId: id \}, req\)/);
  });
  it('a 409 draft_changed opens the conflict banner with its own sentence, closes the dialog and publishes nothing', () => {
    expect(ed).toContain("r.error === 'draft_changed'");
    expect(ed).toContain('saver.startConflict(');
    expect(ed).toContain('SERVER_TEXT.draftChanged');
  });
  it('Reload keeps a copy of the unsaved text first, and Put my text back restores it', () => {
    expect(ed).toMatch(/if \(changedAfterOpen && id\) kept = keepEarlierText/);
    expect(ed).toContain('function putBack()');
    expect(ed).toContain('EARLIER_TEXT.putBack');
  });
  it('the kept copy is per person and draft, readable, and dropped with the draft', () => {
    const s = memory();
    expect(keepEarlierText(s, 'abc', 5, 4, { data: { title: 'Mine' }, body: 'my words' })).toBe(true);
    expect(readEarlierText(s, 'abc', 5)).toMatchObject({ body: 'my words', data: { title: 'Mine' }, rev: 4 });
    expect(readEarlierText(s, 'abc', 6)).toBeNull(); // another person's copy is never shown
    expect(readEarlierText(s, 'other', 5)).toBeNull();
    clearLocalCopies(s, 'abc', null);
    expect(readEarlierText(s, 'abc', 5)).toBeNull();
    keepEarlierText(s, 'abc', 5, 4, { data: {}, body: 'x' });
    dropEarlierText(s, 'abc');
    expect(readEarlierText(s, 'abc', 5)).toBeNull();
  });
  it('storage that refuses is not an error', () => {
    const refusing = { ...memory(), setItem: () => { throw new Error('quota'); } };
    expect(keepEarlierText(refusing, 'a', 1, 1, { data: {}, body: '' })).toBe(false);
    expect(keepEarlierText(null, 'a', 1, 1, { data: {}, body: '' })).toBe(false);
  });
});

describe('item 7: the editor checks the server\'s rules first', () => {
  const live = { role: 'admin' as const, live: false };
  it('a ZWJ emoji sequence, a zero-width space and a bidi mark in a title are caught', () => {
    expect(hasHidden('Family \u{1F468}‍\u{1F469}‍\u{1F467}')).toBe(true);
    expect(frontMatterProblems({ title: 'Hello​world' }, live).title).toBe(RULE_TEXT.hidden);
    expect(frontMatterProblems({ title: 'a‮b' }, live).title).toBe(RULE_TEXT.hidden);
    expect(frontMatterProblems({ title: 'plain title with a single emoji \u{1F600}' }, live).title).toBeUndefined();
  });
  it('alt text has its own sentence', () => {
    expect(frontMatterProblems({ imageAlt: 'x​y' }, live).imageAlt).toBe('Alt text has hidden characters.');
  });
  it('a publisher cannot feature; an admin can', () => {
    expect(frontMatterProblems({ featured: true }, { ...live, role: 'publisher' }).featured).toBe('Only an admin can feature a post.');
    expect(frontMatterProblems({ featured: true }, live).featured).toBeUndefined();
    expect(frontMatterProblems({ featured: false }, { ...live, role: 'publisher' }).featured).toBeUndefined();
  });
  it('aliases: at most 10, each a slug, never the post\'s own slug', () => {
    expect(frontMatterProblems({ aliases: ['old-name'] }, live).aliases).toBeUndefined();
    expect(frontMatterProblems({ aliases: ['Old Name'] }, live).aliases).toBe('Alias is not valid.');
    expect(frontMatterProblems({ slug: 'mine', aliases: ['mine'] }, live).aliases).toBe('Alias is not valid.');
    expect(frontMatterProblems({ aliases: Array.from({ length: 11 }, (_, i) => `a-${i}`) }, live).aliases).toBe(RULE_TEXT.aliasMany);
  });
  it('a new post may use only its own pictures; a live post keeps the site\'s', () => {
    expect(frontMatterProblems({ image: 'assets/img/topics/x.webp' }, live).image).toBe(RULE_TEXT.picture);
    expect(frontMatterProblems({ image: 'assets/posts/my-cover.webp' }, live).image).toBeUndefined();
    expect(frontMatterProblems({ heroImage: 'assets/img/heroes/x.webp' }, { ...live, live: true }).heroImage).toBeUndefined();
    expect(frontMatterProblems({ emailImage: '/assets/posts/x.webp' }, live).emailImage).toBe(RULE_TEXT.picture);
  });
  it('the picture source must be an https address with no user name', () => {
    expect(frontMatterProblems({ imageSource: 'https://commons.wikimedia.org/wiki/File:X.jpg' }, live).imageSource).toBeUndefined();
    expect(frontMatterProblems({ imageSource: 'http://example.com/a' }, live).imageSource).toBe(RULE_TEXT.source);
    expect(frontMatterProblems({ imageSource: 'https://user:pw@example.com/a' }, live).imageSource).toBe(RULE_TEXT.source);
    expect(frontMatterProblems({ imageSource: 'https://example.com/a b' }, live).imageSource).toBe(RULE_TEXT.source);
  });
  it('the Editor merges them into the publish dialog and passes them to the fields', () => {
    const ed = file('../src/renderer/screens/Editor.svelte');
    // both look at the front matter as the server will publish it, never at the draft's own dates
    expect(ed).toContain('withPublishDates(settled.data');
    expect(ed).toContain('frontMatterProblems(toPublish');
    expect(ed).toContain('runChecks(toPublish');
    expect(ed).toMatch(/dialogErrors = \$derived\(merge\(merge\(asItems\(checksResult\.errors\), ruleItems\), serverErrors\)\)/);
    expect(ed).toContain('fieldErrors={{ ...(problem?.fields ?? {}), ...ruleProblems }}');
  });
});

describe('item 4 and 5: field messages and the Featured switch', () => {
  const base = { data: { title: 'T', featured: false, date: '2026-12-14' } as Record<string, unknown>, slug: 'a-post', site: { categories: [], authors: [], assetNames: [] } as never, canPickAuthor: false, myName: 'Pat', live: false, onChange: () => {}, taken: new Set<string>(), media: new Map<string, string>(), ensureDraft: async () => null, onMedia: () => {}, checks: (() => '') as never };
  const html = (props: Record<string, unknown>) => render(FieldsForm as never, { props: { ...base, ...props } as never }).body;
  it('shows a server message under its field', () => {
    const out = html({ fieldErrors: { author: 'That name is not available.', aliases: 'Alias is not valid.' } });
    expect(out).toContain('That name is not available.');
    expect(out).toContain('id="f-author-err"');
    expect(out).toContain('id="f-aliases-err"');
  });
  it('a publisher\'s Featured switch is off with the reason beside it', () => {
    const out = html({ canFeature: false });
    expect(out).toMatch(/id="f-featured"[^>]*disabled/);
    expect(out).toContain('aria-describedby="f-featured-why"');
    expect(out).toContain('Only an admin can feature a post.');
  });
  it('a publisher editing a featured post is told an admin has to publish it', () => {
    const out = html({ canFeature: false, data: { ...base.data, featured: true } });
    expect(out).toContain('an admin has to publish your changes');
  });
  it('an admin\'s switch is on and has no reason line', () => {
    const out = html({ canFeature: true });
    expect(out).not.toMatch(/id="f-featured"[^>]*disabled/);
    expect(out).not.toContain('f-featured-why');
  });
});

describe('the dates are information, not fields (owner, 2026-12-24)', () => {
  const base = { data: { title: 'T' } as Record<string, unknown>, slug: 'a-post', site: { categories: [], authors: [], assetNames: [] } as never, canPickAuthor: true, myName: 'Pat', live: false, onChange: () => {}, taken: new Set<string>(), media: new Map<string, string>(), ensureDraft: async () => null, onMedia: () => {}, checks: (() => '') as never };
  /** The Publishing card's words, as a reader gets them. */
  const card = (props: Record<string, unknown>) => {
    const out = render(FieldsForm as never, { props: { ...base, ...props } as never }).body;
    expect(out).not.toMatch(/f-date|f-updated|YYYY-MM-DD/); // nobody types a date
    return out.slice(out.indexOf('pc-publishing'), out.indexOf('pc-organization')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  };
  it('a post not on the site: when its date is set, never the day its draft was started', () => {
    const text = card({ data: { title: 'T', date: '2026-12-01', updated: '2026-12-02' } });
    expect(text).toContain('Date Set on the day the post is published.');
    expect(text).not.toMatch(/2026-12-0|Updated/);
  });
  it('a post on the site: its first date, its last update and when the next one is set', () => {
    const text = card({ live: true, publishedOn: '2026-04-13', updatedOn: '2026-05-05', data: { title: 'T', date: '2026-12-01' } });
    expect(text).toContain('Published 2026-04-13');
    expect(text).toContain('Updated 2026-05-05 Set on the day the changes are published.');
    expect(text).not.toContain('2026-12-01');
  });
  it('a post on the site never updated: only when it is set', () => {
    expect(card({ live: true, publishedOn: '2026-04-13' })).toContain('Updated Set on the day the changes are published.');
  });
  it('a new post starts with no date, and the list shows a draft by its last save, in words', () => {
    const list = file('../src/renderer/screens/Posts.svelte');
    expect(list).not.toMatch(/fresh = \{ date/);
    expect(list).toMatch(/r\.status === 'draft'[^\n]*today\(new Date\(r\.updatedAt\)\)[^\n]*Draft saved/);
  });
});
