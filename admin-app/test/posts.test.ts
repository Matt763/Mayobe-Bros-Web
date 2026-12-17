import { describe, it, expect } from 'vitest';
import {
  asRows, filterPosts, newestFirst, cleanData, slugFromTitle, today, asDraft, asSite, statusChip, loadDensity, saveDensity, DENSITY_KEY, loadPanelOpen, savePanelOpen, EDITOR_PANEL_KEY, readOnlyReason,
} from '../src/renderer/lib/posts';

const rows = asRows([
  { slug: 'a', title: 'Alpha guide', status: 'live', category: 'educational', label: 'study-tips', date: '2026-01-01', author: null, readOnly: false },
  { slug: 'b', title: 'Beta', status: 'draft', category: 'educational', label: null, date: null, author: 'Ana', draftId: 'd1', readOnly: false },
  { slug: 'c', title: 'Gamma', status: 'live+draft', category: 'business-ideas', label: null, date: null, author: null, draftId: 'd2', readOnly: false },
  { slug: 'necta-csee-results-2025', title: 'NECTA', status: 'live', category: 'educational', label: 'results', readOnly: true },
  { nope: 1 },
]);
const f = { show: 'all' as const, q: '', category: '', label: '', density: 'comfortable' as const };

describe('posts list', () => {
  it('reads rows and drops bad ones', () => {
    expect(rows.map((r) => r.slug)).toEqual(['a', 'b', 'c', 'necta-csee-results-2025']);
    expect(rows[3].readOnly).toBe(true);
    expect(rows[1].draftId).toBe('d1');
  });
  it('keeps a live row\'s aliases (strings only, from GET /v1/posts) and leaves them out when absent or bad', () => {
    const r = asRows([
      { slug: 'x', title: 'X', status: 'live', aliases: ['old-x', 3, '', 'older-x'], readOnly: false },
      { slug: 'y', title: 'Y', status: 'live', aliases: 'nope', readOnly: false },
    ]);
    expect(r[0].aliases).toEqual(['old-x', 'older-x']);
    expect(r[1].aliases).toBeUndefined();
    expect(rows[0].aliases).toBeUndefined();
  });
  it('filters by status, mine, category, label and search', () => {
    expect(filterPosts(rows, { ...f, show: 'published' }, 'Ana').map((r) => r.slug)).toEqual(['a', 'c', 'necta-csee-results-2025']);
    expect(filterPosts(rows, { ...f, show: 'drafts' }, 'Ana').map((r) => r.slug)).toEqual(['b', 'c']);
    expect(filterPosts(rows, { ...f, show: 'mine' }, 'Ana').map((r) => r.slug)).toEqual(['b']);
    expect(filterPosts(rows, { ...f, category: 'educational', label: 'study-tips' }, '').map((r) => r.slug)).toEqual(['a']);
    expect(filterPosts(rows, { ...f, q: 'ALPHA' }, '').map((r) => r.slug)).toEqual(['a']);
    expect(filterPosts(rows, { ...f, q: 'csee-results' }, '').map((r) => r.slug)).toEqual(['necta-csee-results-2025']);
  });
  it('"Mine" for a publisher: every row with a draft is theirs (the server sends only their own drafts, by author id), so a draft saved under a former name still shows; published posts by byline', () => {
    const list = asRows([
      { slug: 'old-name', title: 'Old name draft', status: 'draft', author: 'Ana Former', draftId: 'd9', readOnly: false },
      { slug: 'changed', title: 'Changed', status: 'live+draft', author: 'Someone Else', draftId: 'd8', readOnly: false },
      { slug: 'byline', title: 'Byline', status: 'live', author: 'Ana', readOnly: false },
      { slug: 'other', title: 'Other', status: 'live', author: 'Baraka', readOnly: false },
    ]);
    expect(filterPosts(list, { ...f, show: 'mine' }, 'Ana', true).map((r) => r.slug)).toEqual(['old-name', 'changed', 'byline']);
    // owner and admin receive everyone's drafts: by name (no author id on the rows)
    expect(filterPosts(list, { ...f, show: 'mine' }, 'Ana').map((r) => r.slug)).toEqual(['byline']);
  });
  it('lists the newest first: a draft by its last save, a live post by its date, a live post with a draft by the later of both', () => {
    const day = (d: string) => Date.parse(`${d}T00:00:00Z`);
    const list = asRows([
      { slug: 'old-live', title: 'Old', status: 'live', date: '2025-03-01', readOnly: false },
      { slug: 'draft-new', title: 'New draft', status: 'draft', date: null, draftId: 'd1', updatedAt: day('2026-12-08') + 5, readOnly: false },
      { slug: 'live-new', title: 'New live', status: 'live', date: '2026-11-30', readOnly: false },
      { slug: 'live-edited', title: 'Edited', status: 'live+draft', date: '2024-01-01', draftId: 'd2', updatedAt: day('2026-12-01'), readOnly: false },
      { slug: 'draft-old', title: 'Old draft', status: 'draft', date: null, draftId: 'd3', updatedAt: day('2026-01-01'), readOnly: false },
      { slug: 'no-date', title: 'No date', status: 'live', date: null, readOnly: false },
    ]);
    expect(list[1].updatedAt).toBe(day('2026-12-08') + 5);
    expect(newestFirst(list).map((r) => r.slug)).toEqual(['draft-new', 'live-edited', 'live-new', 'draft-old', 'old-live', 'no-date']);
    expect(list.map((r) => r.slug)[0]).toBe('old-live'); // a copy, the rows are not reordered in place
  });
});

describe('editor data', () => {
  it('cleanData drops empty values, makes lists and strings the server takes', () => {
    expect(cleanData({ title: 'T', excerpt: '', tags: ['a', ' ', 'b '], aliases: [], featured: false, draft: false, imageFocus: 40, x: undefined }))
      .toEqual({ title: 'T', tags: ['a', 'b'], draft: false, imageFocus: '40' });
    expect(cleanData({ title: 'Two\nlines' })).toEqual({ title: 'Two lines' });
  });
  it('slugFromTitle uses the site rule and stays short', () => {
    expect(slugFromTitle('Habari za leo: Kiswahili 🎉')).toBe('habari-za-leo-kiswahili');
    expect(slugFromTitle('word '.repeat(60)).length).toBeLessThanOrEqual(80);
  });
  it('today is YYYY-MM-DD', () => {
    expect(today(new Date(2026, 11, 9))).toBe('2026-12-09');
  });
  it('reads a draft and the site', () => {
    expect(asDraft({ id: 'x', rev: 1, data: {}, body: '', liveSlug: null, media: [{ name: 'a.webp', bytes: 3 }] })?.media).toHaveLength(1);
    expect(asDraft({ id: 'x' })).toBeNull();
    expect(asSite({ categories: [], assetNames: ['a.webp', 3] })?.assetNames).toEqual(['a.webp']);
  });
});

describe('status chip and density', () => {
  it('maps each row status to a chip kind', () => {
    expect(statusChip(rows[1])).toBe('draft');
    expect(statusChip(rows[0])).toBe('live');
    expect(statusChip(rows[2])).toBe('changed');
  });
  it('says why a row is read-only', () => {
    // from the row's own label (data from the site), never guessed from the slug
    expect(readOnlyReason(rows[3])).toBe('Made from the NECTA results data, not edited here.');
    expect(readOnlyReason({ ...rows[3], label: 'examination-past-papers' })).toBe('Made from the past-papers data, not edited here.');
    expect(readOnlyReason({ ...rows[3], slug: 'necta-csee-past-papers-2019', label: 'results' })).toBe('Made from the NECTA results data, not edited here.');
    expect(readOnlyReason({ ...rows[3], label: null })).toBe('Not edited here.');
  });
  it("Mine also holds the person's own published posts", () => {
    const mineLive = asRows([{ slug: 'm', title: 'Mine live', status: 'live', author: 'Ana', readOnly: false }]);
    expect(filterPosts([...rows, ...mineLive], { ...f, show: 'mine' }, 'Ana').map((r) => r.slug)).toEqual(['b', 'm']);
  });
  it('reads and saves the list density at mb-admin-density', () => {
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(DENSITY_KEY).toBe('mb-admin-density');
    expect(loadDensity(s)).toBe('comfortable');
    saveDensity(s, 'compact');
    expect(store.get('mb-admin-density')).toBe('compact');
    expect(loadDensity(s)).toBe('compact');
    store.set('mb-admin-density', 'tiny');
    expect(loadDensity(s)).toBe('comfortable');
    expect(loadDensity(undefined)).toBe('comfortable');
    const broken = {
      getItem: (): string | null => { throw new Error('no storage'); },
      setItem: (): void => { throw new Error('no storage'); },
    };
    expect(loadDensity(broken)).toBe('comfortable');
    expect(() => saveDensity(broken, 'compact')).not.toThrow();
  });
  it('remembers whether the editor\'s side panel is open at mb-admin-editor-panel (open unless closed was saved)', () => {
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(EDITOR_PANEL_KEY).toBe('mb-admin-editor-panel');
    expect(loadPanelOpen(s)).toBe(true);
    savePanelOpen(s, false);
    expect(store.get('mb-admin-editor-panel')).toBe('closed');
    expect(loadPanelOpen(s)).toBe(false);
    savePanelOpen(s, true);
    expect(store.get('mb-admin-editor-panel')).toBe('open');
    expect(loadPanelOpen(s)).toBe(true);
    expect(loadPanelOpen(undefined)).toBe(true);
    const broken = { getItem: (): string | null => { throw new Error('no storage'); }, setItem: (): void => { throw new Error('no storage'); } };
    expect(loadPanelOpen(broken)).toBe(true);
    expect(() => savePanelOpen(broken, false)).not.toThrow();
  });
});
