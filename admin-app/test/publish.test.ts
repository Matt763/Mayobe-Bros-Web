import { describe, it, expect } from 'vitest';
import {
  PUBLISH_TEXT, STEPS, REASON_MIN, reasonLength, stepStates, stageLine, etaText, asStatus, postUrl, lineDiff, sideBySide,
  fieldRows, clearLocalCopies, publishProblem, removeProblem, isPublished, asPublished, asConflict, unpublishBody, noteLength,
} from '../src/renderer/lib/publish';

function memStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}

describe('publish wording', () => {
  it('uses the brief and the decisions word for word', () => {
    expect(STEPS).toEqual(['Saving to GitHub...', 'Building...', 'Putting it live...', 'Live']);
    expect(PUBLISH_TEXT.cache).toBe('Readers who opened the page in the last 10 minutes may see the old version for a short while.');
    expect(PUBLISH_TEXT.failed).toBe('The build failed. The site still shows the previous version.');
    expect(PUBLISH_TEXT.tooLong).toBe('Still building after 15 minutes. Check again later.');
    expect(PUBLISH_TEXT.saveFirst).toBe('Save did not finish. Publish needs the latest text saved.');
    expect(PUBLISH_TEXT.reasonLabel).toBe('Reason for publishing with warnings');
    expect(PUBLISH_TEXT.startAgain).toBe('Your changes in this draft will be replaced.');
    expect(PUBLISH_TEXT.review).toBe('Send for review');
    expect(PUBLISH_TEXT.reviewNote).toBe('The owner or an admin publishes it. Save your draft and tell them it is ready.');
    expect([PUBLISH_TEXT.publish, PUBLISH_TEXT.update, PUBLISH_TEXT.republish]).toEqual(['Publish', 'Update', 'Re-publish']);
    expect(PUBLISH_TEXT.unpublishTitle('Ndiyo 📚')).toBe('Unpublish “Ndiyo 📚”?');
    expect(PUBLISH_TEXT.unpublishText).toBe('It goes back to a draft and leaves the site.');
    expect(PUBLISH_TEXT.deleteTitle('A post')).toBe('Delete “A post”?');
  });
  it('builds the unpublish body: a note only goes with a notice page', () => {
    expect(unpublishBody('removed', 'ignored')).toEqual({ mode: 'removed' });
    expect(unpublishBody('updating', '   ')).toEqual({ mode: 'updating' });
    expect(unpublishBody('review', '  We are  checking\n one figure. ')).toEqual({ mode: 'review', note: 'We are checking one figure.' });
    expect(noteLength('a  b\n c')).toBe(5);
  });
  it('has no "Sorry", "Please" or "!" in any message', () => {
    const all: string[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === 'function') all.push((v as (s: string) => string)('x'));
      else if (typeof v === 'string') all.push(v);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    Object.values(PUBLISH_TEXT).forEach(walk);
    for (const c of ['not_found', 'not_live', 'read_only', 'try_again', 'catalog_unavailable', 'forbidden', 'x']) all.push(removeProblem(c));
    for (const e of ['busy', 'already_published', 'not_open', 'try_again', 'picture_exists', 'catalog_unavailable', 'index_stale', 'forbidden', 'blocked', 'network', 'x']) {
      all.push(publishProblem({ ok: false, status: 409, error: e, name: 'a.webp' }).message);
    }
    for (const s of all) expect(s).not.toMatch(/Sorry|Please|!/);
  });
});

describe('reason', () => {
  it('counts characters as the server does: spaces collapsed, ends trimmed, emoji as one', () => {
    expect(REASON_MIN).toBe(10);
    expect(reasonLength('   a   b  ')).toBe(3);
    expect(reasonLength('📚📚📚📚📚📚📚📚📚📚')).toBe(10);
  });
});

describe('build status', () => {
  it('marks the four steps from the server stage', () => {
    expect(stepStates('saving')).toEqual(['now', 'waiting', 'waiting', 'waiting']);
    expect(stepStates('queued')).toEqual(['done', 'now', 'waiting', 'waiting']);
    expect(stepStates('building')).toEqual(['done', 'now', 'waiting', 'waiting']);
    expect(stepStates('deploying')).toEqual(['done', 'done', 'now', 'waiting']);
    expect(stepStates('live')).toEqual(['done', 'done', 'done', 'done']);
    expect(stepStates('failed', 'building')).toEqual(['done', 'failed', 'waiting', 'waiting']);
    expect(stepStates('failed', 'deploying')).toEqual(['done', 'done', 'failed', 'waiting']);
    expect(stageLine('deploying')).toBe('Putting it live...');
    expect(stageLine('failed')).toBe(PUBLISH_TEXT.failed);
  });
  it('says about N minutes from the server, or from a fixed 2-minute build without one', () => {
    expect(etaText(150, 0)).toBe('about 3 minutes');
    expect(etaText(30, 0)).toBe('about 1 minute');
    expect(etaText(0, 0)).toBe('about 1 minute');
    expect(etaText(null, 0)).toBe('about 2 minutes');
    expect(etaText(null, 90_000)).toBe('about 1 minute');
    expect(etaText(null, 600_000)).toBe('about 1 minute');
  });
  it('reads the status answer and drops anything else', () => {
    expect(asStatus({ stage: 'building', steps: [], etaSeconds: 40 })).toEqual({ stage: 'building', etaSeconds: 40 });
    expect(asStatus({ stage: 'failed', etaSeconds: null, failedStep: 'Build site' })).toEqual({ stage: 'failed', etaSeconds: null, failedStep: 'Build site' });
    expect(asStatus({ stage: 'live', etaSeconds: 0, url: 'https://mayobebros.com/post/a/b/' })?.url).toBe('https://mayobebros.com/post/a/b/');
    expect(asStatus({ stage: 'live', url: 'javascript:alert(1)' })?.url).toBeUndefined();
    expect(asStatus({ stage: 'odd' })).toBeNull();
    expect(asStatus(null)).toBeNull();
  });
  it('makes the site address of a post as the site does: /post/<category>/<label>/<slug>/', () => {
    expect(postUrl('educational', 'study-tips', 'habari')).toBe('https://mayobebros.com/post/educational/study-tips/habari/');
    expect(postUrl('business-ideas', null, 'x')).toBe('https://mayobebros.com/post/business-ideas/x/');
    expect(postUrl('', null, 'x')).toBeNull();
  });
  it('reads the publish answer', () => {
    expect(asPublished({ commit: 'a'.repeat(40), url: 'https://mayobebros.com/post/a/b/' })).toEqual({ commit: 'a'.repeat(40), url: 'https://mayobebros.com/post/a/b/' });
    expect(asPublished({ commit: 'nope' })).toBeNull();
    expect(asPublished({ commit: 'a'.repeat(40), url: 'https://evil.example/' })).toEqual({ commit: 'a'.repeat(40), url: null });
    expect(isPublished({ commit: 'b'.repeat(40) })).toBe(true);
  });
});

describe('conflict', () => {
  it('reads the 409 answer', () => {
    const c = asConflict({ ok: false, status: 409, error: 'live_changed', live: { data: { title: 'A' }, body: 'x', oid: 'f'.repeat(40) }, draft: { data: { title: 'B' }, body: 'y' } });
    expect(c?.live?.oid).toBe('f'.repeat(40));
    expect(c?.draft.body).toBe('y');
    expect(asConflict({ ok: false, status: 409, error: 'live_changed', live: null, draft: { data: {}, body: '' } })?.live).toBeNull();
    expect(asConflict({ ok: false, status: 409, error: 'busy' })).toBeNull();
  });
  it('diffs by line', () => {
    const ops = lineDiff('a\nb\nc\nd', 'a\nB\nc\nd\ne');
    expect(ops).toEqual([
      { kind: 'same', text: 'a', l: 1, r: 1 },
      { kind: 'del', text: 'b', l: 2 },
      { kind: 'add', text: 'B', r: 2 },
      { kind: 'same', text: 'c', l: 3, r: 3 },
      { kind: 'same', text: 'd', l: 4, r: 4 },
      { kind: 'add', text: 'e', r: 5 },
    ]);
    expect(lineDiff('same', 'same')).toEqual([{ kind: 'same', text: 'same', l: 1, r: 1 }]);
  });
  it('a very long text still diffs (no line-by-line table blow-up)', () => {
    const a = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n');
    const b = Array.from({ length: 5000 }, (_, i) => `row ${i}`).join('\n');
    const ops = lineDiff(a, b);
    expect(ops.filter((o) => o.kind === 'del')).toHaveLength(5000);
    expect(ops.filter((o) => o.kind === 'add')).toHaveLength(5000);
  });
  it('pairs changes side by side and folds long unchanged runs', () => {
    const live = ['1', '2', '3', '4', '5', '6', '7', '8', 'old', '10'].join('\n');
    const mine = ['1', '2', '3', '4', '5', '6', '7', '8', 'new', '10'].join('\n');
    const rows = sideBySide(lineDiff(live, mine), 2);
    expect(rows[0]).toEqual({ kind: 'skip', count: 6 });
    expect(rows.find((r) => r.kind === 'change')).toEqual({ kind: 'change', left: { n: 9, text: 'old' }, right: { n: 9, text: 'new' } });
    expect(rows.at(-1)).toEqual({ kind: 'same', left: { n: 10, text: '10' }, right: { n: 10, text: '10' } });
  });
  it('lists the fields of both versions, changed ones marked', () => {
    const rows = fieldRows({ title: 'A', tags: ['x', 'y'], custom: 'kept' }, { title: 'B', tags: ['x', 'y'] });
    expect(rows.find((r) => r.key === 'title')).toEqual({ key: 'title', label: 'Title', live: 'A', draft: 'B', changed: true });
    expect(rows.find((r) => r.key === 'tags')).toMatchObject({ live: 'x, y', draft: 'x, y', changed: false });
    expect(rows.find((r) => r.key === 'custom')).toMatchObject({ label: 'custom', live: 'kept', draft: '', changed: true });
  });
  it('leaves the dates out: the server sets both at publish, so neither version decides them', () => {
    const rows = fieldRows({ title: 'A', date: '2026-04-13', updated: '2026-12-20' }, { title: 'A', date: '2026-12-01' });
    expect(rows.map((r) => r.key)).toEqual(['title']);
  });
});

describe('after a publish', () => {
  it('clears this draft\'s local copy and a stale new-post copy made with its request key', () => {
    const s = memStore({
      'mb-admin-draft-d1': '{}',
      'mb-admin-draft-new': JSON.stringify({ v: 1, clientKey: 'k'.repeat(20) }),
      'mb-admin-draft-d2': '{}',
    });
    clearLocalCopies(s, 'd1', 'k'.repeat(20));
    expect([...s.m.keys()]).toEqual(['mb-admin-draft-d2']);
  });
  it('keeps a new-post copy that belongs to another post', () => {
    const s = memStore({ 'mb-admin-draft-new': JSON.stringify({ v: 1, clientKey: 'z'.repeat(20) }) });
    clearLocalCopies(s, 'd1', 'k'.repeat(20));
    clearLocalCopies(s, 'd1', null);
    expect([...s.m.keys()]).toEqual(['mb-admin-draft-new']);
  });
});

describe('problems', () => {
  it('reads refusals into a message, errors and warnings', () => {
    expect(publishProblem({ ok: false, status: 422, error: 'invalid', errors: ['unknown category "x"'] })).toEqual({ message: PUBLISH_TEXT.fixErrors, errors: ['unknown category "x"'], warnings: [] });
    expect(publishProblem({ ok: false, status: 422, error: 'invalid', errors: ['That slug is already used.'], fields: { slug: 'That slug is already used.' } }).errors).toEqual(['That slug is already used.']);
    expect(publishProblem({ ok: false, status: 422, error: 'reason_needed', warnings: ['only 10 words'] })).toEqual({ message: PUBLISH_TEXT.reasonShort, errors: [], warnings: ['only 10 words'] });
    expect(publishProblem({ ok: false, status: 409, error: 'picture_exists', name: 'a.webp' }).message).toContain('a.webp');
    expect(publishProblem({ ok: false, status: 0, error: 'network' }).message).toBe('The server could not be reached. Try again.');
  });
});
