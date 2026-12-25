// Small rules from the review of 2026-12-25.
import { describe, expect, it } from 'vitest';
import { coversMore } from '../src/renderer/lib/siteSettings';
import { liveOldText } from '../src/renderer/lib/wildLive';
import { guardUnsaved, hasUnsavedPage } from '../src/renderer/lib/unsaved';
import { SLOW_TIMEOUT_MS, TIMEOUT_MS, timeoutFor } from '../src/main/api';

describe('review fixes', () => {
  it('asks before the under-construction page covers more than it does now', () => {
    const some = { enabled: true, scope: 'pages', pages: ['/a/'] };
    expect(coversMore({ enabled: false }, some)).toBe(true);
    expect(coversMore(some, { enabled: true, scope: 'site', pages: [] })).toBe(true);
    expect(coversMore(some, { ...some, pages: ['/a/', '/b/'] })).toBe(true);
    expect(coversMore(some, { ...some, title: 'x' } as never)).toBe(false);
    expect(coversMore({ enabled: true, scope: 'site' }, some)).toBe(false);
    expect(coversMore(some, { enabled: false })).toBe(false);
  });
  it('gives files and publishing more time than an ordinary question', () => {
    expect(timeoutFor('media.put', 'by-name')).toBe(SLOW_TIMEOUT_MS);
    expect(timeoutFor('drafts.publish', undefined)).toBe(SLOW_TIMEOUT_MS);
    expect(timeoutFor('posts.list', undefined)).toBe(TIMEOUT_MS);
  });
  it('says when standing figures were counted', () => {
    const at = Date.UTC(2026, 11, 25, 9, 5);
    expect(liveOldText(at, false)).toBe('Counted at 12:05. The latest try to count again failed.');
    expect(liveOldText(at, true)).toContain('paused after 30 minutes');
  });
  it('knows a page with unsaved text only while it is open', () => {
    let dirty = false;
    const off = guardUnsaved(() => dirty);
    expect(hasUnsavedPage()).toBe(false);
    dirty = true;
    expect(hasUnsavedPage()).toBe(true);
    off();
    expect(hasUnsavedPage()).toBe(false);
  });
});
