import { describe, it, expect, vi } from 'vitest';
import {
  runQuality, targetsFor, createQualityCache, clearQualityStore, liveTotals, coverIssues, QUALITY_KEY, type QualityRow, type QualityTarget, type Fetched,
} from '../src/renderer/lib/quality';
import type { PostRow } from '../src/renderer/lib/posts';
import type { Me } from '../src/renderer/lib/forms';

const me = (role: string, name: string, id = 1): Me => ({ id, email: `${id}@x`, name, role, setup: {} as Me['setup'], profile: { name } as Me['profile'] });
const row = (p: Partial<PostRow>): PostRow => ({ slug: 's', title: 'T', url: null, status: 'live', category: null, label: null, date: null, author: null, readOnly: false, ...p });
const SITE = { categories: [{ name: 'Educational', slug: 'educational', labels: [] }], assetNames: ['cover.webp'] };
const GOOD_BODY = `## Part one\n\nSome words here with a [source](https://example.org).\n\n## Common questions\n\nAnswer.\n\n## What to do next\n\nGo.\n\n## Sources and further reading\n\n- [A source](https://example.org)\n`;
const data = (title: string, extra: Record<string, unknown> = {}) => ({
  title, date: '2026-01-02', category: 'Educational', excerpt: 'x'.repeat(130), image: 'assets/posts/cover.webp', imageAlt: 'A literal picture',
  imageCredit: 'Cover drawn by Mayobe Bros.', tags: ['a', 'b', 'c'], ...extra,
});

class MemStore {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

async function run(rows: PostRow[], who: Me, fetchOne: (t: QualityTarget) => Promise<Fetched>, store = new MemStore(), head = 'h1') {
  const cache = createQualityCache(store, who.id);
  const got: QualityRow[] = [];
  await runQuality(rows, who, fetchOne, cache, SITE, (r) => got.push(r), { head, yieldEvery: 0, retryWait: 0 });
  cache.flush();
  return { got, store, cache };
}

describe('targetsFor', () => {
  it('a live post, a live post with its draft (two lines), a new draft; results, past papers and read-only rows are left out', () => {
    const rows = [
      row({ slug: 'a' }),
      row({ slug: 'b', status: 'live+draft', draftId: 'd-b', updatedAt: 5 }),
      row({ slug: 'c', status: 'draft', draftId: 'd-c', updatedAt: 6 }),
      row({ slug: 'necta-csee-results-2025' }),
      row({ slug: 'necta-acsee-past-papers-2019', readOnly: false }),
      row({ slug: 'locked', readOnly: true }),
    ];
    expect(targetsFor(rows, me('owner', 'O')).map((t) => t.key)).toEqual(['live:a', 'live:b', 'draft:d-b', 'draft:d-c']);
  });
  it('nobody signed in: nothing', () => {
    expect(targetsFor([row({})], null)).toEqual([]);
  });
});

describe('runQuality', () => {
  it('a fetch that throws for one post: that row says failed, every other row is complete', async () => {
    const rows = ['a', 'b', 'c', 'd', 'e', 'f'].map((s) => row({ slug: s, title: s }));
    const { got } = await run(rows, me('owner', 'O'), async (t) => {
      if (t.slug === 'c') throw new Error('catalog_unavailable');
      return { data: data(`Title ${t.slug}`), body: GOOD_BODY, blob: `blob-${t.slug}` };
    });
    expect(got).toHaveLength(6);
    const c = got.find((r) => r.slug === 'c')!;
    expect(c.failed).toBe('catalog_unavailable');
    expect(c.title).toBe('c');
    for (const r of got.filter((x) => x.slug !== 'c')) {
      expect(r.failed).toBeUndefined();
      expect(r.title).toBe(`Title ${r.slug}`);
      expect(r.kind).toBe('live');
      expect(r.words).toBeGreaterThan(0);
      expect(r.cover).toEqual({ image: 'assets/posts/cover.webp', alt: true, credit: true });
    }
  });

  it("a publisher's run never asks for another author's draft (the server's list holds only their own drafts)", async () => {
    // server-shaped rows for a publisher: the owner's draft of a live post is not in the list (the row is plain live),
    // and the owner's new drafts are absent; only the publisher's own draft carries a draftId
    const rows = [row({ slug: 'owners-live-with-a-draft' }), row({ slug: 'mine', status: 'draft', draftId: 'd-mine', updatedAt: 9, author: 'Former Name' })];
    const fetchOne = vi.fn(async (t: QualityTarget) => ({ data: data(t.slug), body: GOOD_BODY, blob: t.kind === 'live' ? 'b1' : null }));
    const { got } = await run(rows, me('publisher', 'Neema', 7), fetchOne);
    expect(fetchOne.mock.calls.map(([t]) => t.key)).toEqual(['live:owners-live-with-a-draft', 'draft:d-mine']);
    expect(fetchOne.mock.calls.every(([t]) => t.kind === 'live' || t.row.draftId === 'd-mine')).toBe(true);
    expect(got.map((r) => r.kind)).toEqual(['live', 'draft']);
  });

  it('runs at most 4 at a time', async () => {
    let now = 0;
    let most = 0;
    const rows = Array.from({ length: 13 }, (_, i) => row({ slug: `p${i}` }));
    await run(rows, me('owner', 'O'), async (t) => {
      now++;
      most = Math.max(most, now);
      await new Promise((r) => setTimeout(r, 2));
      now--;
      return { data: data(t.slug), body: GOOD_BODY, blob: t.slug };
    });
    expect(most).toBe(4);
  });

  it('a published post is kept by its blob, a draft by id and rev: a new head commit with the same blob fetches nothing', async () => {
    const rows = [row({ slug: 'a', blob: 'blob-a' }), row({ slug: 'n', status: 'draft', draftId: 'd1', updatedAt: 100, rev: 3 })];
    const fetchOne = vi.fn(async (t: QualityTarget) => ({ data: data(t.slug), body: GOOD_BODY, blob: t.kind === 'live' ? 'blob-a' : null, rev: 3 }));
    const store = new MemStore();
    const first = await run(rows, me('owner', 'O'), fetchOne, store);
    expect(fetchOne).toHaveBeenCalledTimes(2);
    // another commit on main (a publish of some other post): same blobs, nothing is read again
    const second = await run(rows, me('owner', 'O'), fetchOne, store, 'h2');
    expect(fetchOne).toHaveBeenCalledTimes(2);
    expect(second.got).toEqual(first.got);
    // the draft saved again (a new rev): only it is asked for
    await run([rows[0], row({ ...rows[1], rev: 4, updatedAt: 200 })], me('owner', 'O'), fetchOne, store, 'h3');
    expect(fetchOne).toHaveBeenCalledTimes(3);
    expect(fetchOne.mock.calls[2][0].key).toBe('draft:d1');
    // the post's own file changed (a new blob): it is asked for again
    await run([row({ slug: 'a', blob: 'blob-a2' })], me('owner', 'O'), fetchOne, store, 'h3');
    expect(fetchOne).toHaveBeenCalledTimes(4);
    // stored under the session key, per person
    expect(JSON.parse(store.getItem(QUALITY_KEY)!).user).toBe(1);
  });

  it('the site facts a check reads: new categories, or a picture the post uses that is gone, read it again; another picture does not', async () => {
    const rows = [row({ slug: 'a', blob: 'blob-a' })];
    const fetchOne = vi.fn(async () => ({ data: data('A'), body: GOOD_BODY, blob: 'blob-a' }));
    const store = new MemStore();
    const go = async (site: typeof SITE) => {
      const cache = createQualityCache(store, 1);
      await runQuality(rows, me('owner', 'O'), fetchOne, cache, site, () => {}, { head: 'h', yieldEvery: 0 });
      cache.flush();
    };
    await go(SITE);
    await go({ ...SITE, assetNames: ['cover.webp', 'someone-else.webp'] });
    expect(fetchOne).toHaveBeenCalledTimes(1);
    await go({ ...SITE, assetNames: ['someone-else.webp'] });
    expect(fetchOne).toHaveBeenCalledTimes(2);
    await go({ ...SITE, assetNames: ['someone-else.webp'], categories: [{ name: 'Other', slug: 'other', labels: [] }] });
    expect(fetchOne).toHaveBeenCalledTimes(3);
  });

  it('a busy or failing server is asked once more after a short wait; a post that is not there is not', async () => {
    let calls = 0;
    const flaky = vi.fn(async (t: QualityTarget) => {
      if (calls++ === 0) throw new Error('catalog_unavailable');
      return { data: data(t.slug), body: GOOD_BODY, blob: 'b' };
    });
    const ok = await run([row({ slug: 'a', blob: 'b' })], me('owner', 'O'), flaky);
    expect(flaky).toHaveBeenCalledTimes(2);
    expect(ok.got[0].failed).toBeUndefined();
    const gone = vi.fn(async () => { throw new Error('not_found'); });
    const missing = await run([row({ slug: 'a', blob: 'b' })], me('owner', 'O'), gone);
    expect(gone).toHaveBeenCalledTimes(1);
    expect(missing.got[0].failed).toBe('not_found');
  });

  it('the stored copy is written at most once a second while a run goes on, and at once on finish or Stop', () => {
    vi.useFakeTimers();
    try {
      const store = new MemStore();
      const write = vi.spyOn(store, 'setItem');
      const cache = createQualityCache(store, 1);
      const entry = (k: string) => ({ head: 'h', stamp: '', version: k, facts: '', assets: {}, row: { slug: k } as QualityRow });
      for (let i = 0; i < 50; i++) cache.set(`live:p${i}`, entry(`p${i}`));
      expect(write).toHaveBeenCalledTimes(0);
      vi.advanceTimersByTime(1000);
      expect(write).toHaveBeenCalledTimes(1);
      cache.set('live:q', entry('q'));
      cache.setMeta({ at: 1, complete: true, rows: [] });
      expect(write).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(2000);
      expect(write).toHaveBeenCalledTimes(2);
      expect(Object.keys(JSON.parse(store.getItem(QUALITY_KEY)!).entries)).toHaveLength(51);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failed row is not kept: the next run asks again; another person never reads the stored rows', async () => {
    const store = new MemStore();
    let fail = true;
    const fetchOne = vi.fn(async (t: QualityTarget) => {
      if (fail) throw new Error('network');
      return { data: data(t.slug), body: GOOD_BODY, blob: 'x' };
    });
    await run([row({ slug: 'a' })], me('owner', 'O'), fetchOne, store);
    expect(fetchOne).toHaveBeenCalledTimes(2); // asked once more after a short wait
    fail = false;
    const again = await run([row({ slug: 'a' })], me('owner', 'O'), fetchOne, store);
    expect(fetchOne).toHaveBeenCalledTimes(3);
    expect(again.got[0].failed).toBeUndefined();
    const other = createQualityCache(store, 2);
    expect(other.get('live:a')).toBeUndefined();
  });

  it('Stop: an aborted run starts no new fetch', async () => {
    const ctl = new AbortController();
    const rows = Array.from({ length: 20 }, (_, i) => row({ slug: `p${i}` }));
    const fetchOne = vi.fn(async (t: QualityTarget) => {
      if (t.slug === 'p1') ctl.abort();
      await new Promise((r) => setTimeout(r, 1));
      return { data: data(t.slug), body: GOOD_BODY, blob: t.slug };
    });
    const got: QualityRow[] = [];
    await runQuality(rows, me('owner', 'O'), fetchOne, createQualityCache(new MemStore(), 1), SITE, (r) => got.push(r), { head: 'h', signal: ctl.signal, yieldEvery: 0, retryWait: 0 });
    expect(fetchOne.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('Stop during the wait before a retry ends the wait at once and asks no second time', async () => {
    const ctl = new AbortController();
    const fetchOne = vi.fn(async () => {
      throw new Error('network');
    });
    const got: QualityRow[] = [];
    const t0 = Date.now();
    const p = runQuality([row({ slug: 'a' })], me('owner', 'O'), fetchOne, createQualityCache(new MemStore(), 1), SITE, (r) => got.push(r), { head: 'h', signal: ctl.signal, yieldEvery: 0, retryWait: 60_000 });
    await new Promise((r) => setTimeout(r, 20));
    ctl.abort();
    await p;
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(fetchOne).toHaveBeenCalledTimes(1);
    expect(got[0].failed).toBe('network');
  });

  it("a draft's own dates are never a problem (the server sets them at publish); a published post is checked as it is", async () => {
    const odd = [{ date: 'soon', updated: 'later' }, { date: '2099-01-01' }, { date: undefined }];
    for (const d of odd) {
      const fetchOne = async (t: QualityTarget) => ({ data: data('T', t.kind === 'draft' ? d : { date: '2099-01-01' }), body: GOOD_BODY, blob: t.kind === 'live' ? 'b' : null });
      const { got } = await run([
        row({ slug: 'new', status: 'draft', draftId: 'd1', updatedAt: 5 }),
        row({ slug: 'old', status: 'live+draft', date: '2026-04-13', draftId: 'd2', updatedAt: 6 }),
      ], me('owner', 'O'), fetchOne);
      const clean = await run([row({ slug: 'new', status: 'draft', draftId: 'd1', updatedAt: 5 })], me('owner', 'O'), async () => ({ data: data('T'), body: GOOD_BODY, blob: null }));
      for (const r of got.filter((x) => x.kind === 'draft')) expect([r.errors, r.byKind], r.slug).toEqual([clean.got[0].errors, clean.got[0].byKind]);
      expect(got.find((x) => x.kind === 'live')!.byKind['date-future']).toBe(1);
    }
  });

  it('counts errors, warnings by kind, words and the last change', async () => {
    const { got } = await run([row({ slug: 'thin' })], me('owner', 'O'), async () => ({ data: { title: 'Thin', date: '2026-01-02', updated: '2026-02-03' }, body: 'Few words.', blob: 'b' }));
    const r = got[0];
    expect(r.errors).toBeGreaterThan(0); // no category
    expect(r.warnings).toBeGreaterThan(0);
    expect(r.byKind['words-few']).toBe(1);
    expect(Object.values(r.byKind).reduce((a, b) => a + b, 0)).toBe(r.warnings);
    expect(r.words).toBe(2);
    expect(r.updated).toBe('2026-02-03');
    expect(r.cover).toEqual({ image: null, alt: false, credit: false });
  });
});

describe('coverIssues', () => {
  it('names the cover problem of each published post in words: none, no alt text, no credit, shared; drafts and failed rows are left out', () => {
    const c = (image: string | null, alt = true, credit = true) => ({ image, alt, credit });
    const rows = [
      { key: 'live:a', slug: 'a', kind: 'live', cover: c('x.webp') },
      { key: 'live:b', slug: 'b', kind: 'live', cover: c('x.webp', true, false) },
      { key: 'live:c', slug: 'c', kind: 'live', cover: c(null, false, false) },
      { key: 'live:d', slug: 'd', kind: 'live', cover: c('d.webp', false) },
      { key: 'live:e', slug: 'e', kind: 'live', cover: c('e.webp') },
      { key: 'draft:f', slug: 'f', kind: 'draft', cover: c(null) },
      { key: 'live:g', slug: 'g', kind: 'live', failed: 'network' },
    ] as QualityRow[];
    const m = coverIssues(rows);
    expect(Object.fromEntries(m)).toEqual({
      'live:a': ['Shared cover'],
      'live:b': ['No credit', 'Shared cover'],
      'live:c': ['No cover'],
      'live:d': ['No alt text'],
    });
  });
});

describe('liveTotals', () => {
  it('warnings of the live posts that loaded; failed rows counted apart', () => {
    const rows = [
      { slug: 'a', kind: 'live', warnings: 3, errors: 0 },
      { slug: 'b', kind: 'draft', warnings: 9, errors: 1 },
      { slug: 'c', kind: 'live', warnings: 0, errors: 2 },
      { slug: 'd', kind: 'live', warnings: 0, errors: 0, failed: 'network' },
    ] as QualityRow[];
    expect(liveTotals(rows)).toEqual({ posts: 2, warnings: 3, errors: 2, withErrors: 1, failed: 1 });
  });
});

// Two websites, never mixed: the report of one website is kept apart from another's for the session, and a run that is still
// going when the person changes website asks nothing more (main answers site_changed, and that is never asked again).
describe('the quality report and two websites', () => {
  it('each website has its own kept report; the first one keeps the key it had', () => {
    const store = new MemStore();
    const first = createQualityCache(store, 1);
    first.set('live:a', { blob: 'b1', sig: 's', row: { slug: 'a', title: 'First site A', kind: 'live', errors: 0, warnings: 0, byKind: {}, words: 1, updated: null } } as never);
    first.setMeta({ at: 5, complete: true, rows: [{ slug: 'a', title: 'First site A', kind: 'live', errors: 0, warnings: 0, byKind: {}, words: 1, updated: null }] });
    expect([...store.m.keys()]).toEqual([QUALITY_KEY]);

    const second = createQualityCache(store, 1, 'wildlife');
    expect(second.meta()).toBe(null);
    expect(second.get('live:a')).toBeUndefined(); // the same address on the other website: nothing of the first's
    second.setMeta({ at: 9, complete: true, rows: [] });
    expect([...store.m.keys()].sort()).toEqual([QUALITY_KEY, `${QUALITY_KEY}@wildlife`]);

    expect(createQualityCache(store, 1).meta()?.rows[0].title).toBe('First site A');
    second.clear();
    expect([...store.m.keys()]).toEqual([QUALITY_KEY]);
    // and a kept report that says another website than its key is not taken
    store.setItem(`${QUALITY_KEY}@wildlife`, store.getItem(QUALITY_KEY)!);
    expect(createQualityCache(store, 1, 'wildlife').meta()).toBe(null);
  });

  it('sign-out: the kept report of every website goes, and nothing else on this computer', () => {
    const m = new Map<string, string>([[QUALITY_KEY, '{}'], [`${QUALITY_KEY}@wildlife`, '{}'], ['mb-admin-theme', 'dark'], [`${QUALITY_KEY}x`, 'not ours']]);
    clearQualityStore({ get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, removeItem: (k) => void m.delete(k) });
    expect([...m.keys()]).toEqual(['mb-admin-theme', `${QUALITY_KEY}x`]);
    expect(() => clearQualityStore(undefined)).not.toThrow();
  });

  it('a post the app may not ask about any more (the website changed) is not asked a second time, and nothing of it is kept', async () => {
    const fetchOne = vi.fn(async (): Promise<Fetched> => {
      throw new Error('site_changed');
    });
    const r = await run([row({ slug: 'a' }), row({ slug: 'b' })], me('owner', 'O'), fetchOne);
    expect(fetchOne).toHaveBeenCalledTimes(2); // once each: never "once more after a short wait"
    expect(r.got.map((x) => x.failed)).toEqual(['site_changed', 'site_changed']);
    expect(r.cache.get('live:a')).toBeUndefined();
  });
});
