import { describe, it, expect } from 'vitest';
import { asRow, asList, asCounts, waiting, waitingLine, reasonText, checkReply, ago, leavesView, failureText, isOff, COMMENT_TEXT, REPLY_MAX } from '../src/renderer/lib/comments';

const row = { id: 5, slug: 'my-post', postTitle: 'My post', postPath: '/post/educational/my-post/', status: 'pending', reasons: ['link'], at: 1_700_000_000_000, excerpt: 'Hello' + String.fromCharCode(0x202e) + ' there', isReply: false, isQuestion: true, needsReply: false };

describe('reading answers', () => {
  it('rebuilds a row field by field and cleans text', () => {
    const r = asRow({ ...row, name: 'Jane', email: 'a@b.c' });
    expect(r).toMatchObject({ id: 5, status: 'pending', reasons: ['Has a link'], excerpt: 'Hello there' });
    expect(r).not.toHaveProperty('name');
    expect(r).not.toHaveProperty('email');
  });
  it('refuses rows that are not rows and paths off the site', () => {
    expect(asRow(null)).toBeNull();
    expect(asRow({ ...row, id: 0 })).toBeNull();
    expect(asRow({ ...row, slug: 'Bad Slug' })).toBeNull();
    expect(asRow({ ...row, status: 'weird' })).toBeNull();
    expect(asRow({ ...row, postPath: 'https://evil.example/x' })?.postPath).toBe('');
    expect(asRow({ ...row, postPath: '/post//x' })?.postPath).toBe('');
    expect(asRow({ ...row, postPath: '//evil.example/x' })?.postPath).toBe('');
    expect(asRow({ ...row, postPath: '/animals/mammals/lion/' })?.postPath).toBe('/animals/mammals/lion/'); // the second website's addresses
  });
  it('lists, counts and cursors', () => {
    expect(asList('x')).toBeNull();
    const l = asList({ rows: [row, { nope: 1 }], next: 4, counts: { pending: 3, needsReply: 'x' } });
    expect(l?.rows).toHaveLength(1);
    expect(l?.next).toBe(4);
    expect(l?.counts).toEqual({ pending: 3, needsReply: 0 });
    expect(asList({ rows: [], next: 0 })?.next).toBeNull();
    expect(asCounts({ state: 'ok', pending: 2, needsReply: 1 })).toEqual({ state: 'ok', pending: 2, needsReply: 1 });
    expect(asCounts({ state: 'bad', pending: -1 })).toEqual({ state: 'none', pending: 0, needsReply: 0 });
  });
});

describe('words', () => {
  it('reasons, waiting line, time', () => {
    expect(reasonText('profanity')).toBe('Has strong language');
    expect(reasonText('some_thing')).toBe('Some thing');
    expect(waiting({ pending: 2, needsReply: 3 })).toBe(5);
    expect(waitingLine({ pending: 1, needsReply: 2 })).toBe('1 comment is waiting for approval, 2 questions need an answer');
    const now = 1_700_000_000_000;
    expect(ago(now - 5_000, now)).toBe('just now');
    expect(ago(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(ago((now - 3 * 3_600_000) / 1000, now)).toBe('3 h ago');
    expect(ago(now - 86_400_000, now)).toBe('1 day ago');
    expect(ago(now - 40 * 86_400_000, now)).toMatch(/^\d{4}-\d\d-\d\d$/);
  });
  it('no user text has the forbidden words', () => {
    const all = JSON.stringify(COMMENT_TEXT);
    expect(all).not.toMatch(/sorry|please|!|\bcode\b/i);
  });
  it('failures', () => {
    expect(failureText({ ok: false, status: 502, error: 'comments_unavailable' })).toBe(COMMENT_TEXT.unavailable);
    expect(failureText({ ok: false, status: 404, error: 'not_found' })).toBe(COMMENT_TEXT.gone);
    expect(isOff({ ok: false, status: 503, error: 'comments_off' })).toBe(true);
  });
});

describe('reply and rows leaving', () => {
  it('checks length and characters', () => {
    expect(checkReply('a')).toEqual({ error: 'The reply must be at least 2 characters.' });
    expect(checkReply('x'.repeat(REPLY_MAX + 1))).toHaveProperty('error');
    expect(checkReply('Hi' + String.fromCharCode(0x200b) + ' there')).toHaveProperty('error');
    expect(checkReply('  Thanks, glad it helped.\r\nBye ')).toEqual({ text: 'Thanks, glad it helped.\nBye' });
  });
  it('which actions take a row out of which tab', () => {
    expect(leavesView('pending', 'approve')).toBe(true);
    expect(leavesView('pending', 'reply')).toBe(false);
    expect(leavesView('needs_reply', 'reply')).toBe(true);
    expect(leavesView('all', 'approve')).toBe(false);
    expect(leavesView('all', 'delete')).toBe(true);
  });
});
