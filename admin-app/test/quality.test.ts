import { describe, it, expect, vi } from 'vitest';
import {
  runQuality, targetsFor, createQualityCache, liveTotals, QUALITY_KEY, type QualityRow, type QualityTarget, type Fetched,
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
  await runQuality(rows, who, fetchOne, cache, SITE, (r) => got.push(r), { head, yieldEvery: 0 });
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

  it('a second run with the same blob (the head unchanged) does not fetch again; a new head fetches again', async () => {
    const rows = [row({ slug: 'a' }), row({ slug: 'n', status: 'draft', draftId: 'd1', updatedAt: 100 })];
    const fetchOne = vi.fn(async (t: QualityTarget) => ({ data: data(t.slug), body: GOOD_BODY, blob: t.kind === 'live' ? 'blob-a' : null, rev: 3 }));
    const store = new MemStore();
    const first = await run(rows, me('owner', 'O'), fetchOne, store);
    expect(fetchOne).toHaveBeenCalledTimes(2);
    const second = await run(rows, me('owner', 'O'), fetchOne, store);
    expect(fetchOne).toHaveBeenCalledTimes(2);
    expect(second.got).toEqual(first.got);
    // the draft saved again (a new save time): only it is asked for
    await run([rows[0], row({ ...rows[1], updatedAt: 200 })], me('owner', 'O'), fetchOne, store);
    expect(fetchOne).toHaveBeenCalledTimes(3);
    expect(fetchOne.mock.calls[2][0].key).toBe('draft:d1');
    // another commit on the site: live posts are asked for again
    await run(rows.slice(0, 1), me('owner', 'O'), fetchOne, store, 'h2');
    expect(fetchOne).toHaveBeenCalledTimes(4);
    // stored under the session key, per person
    expect(JSON.parse(store.getItem(QUALITY_KEY)!).user).toBe(1);
  });

  it('a failed row is not kept: the next run asks again; another person never reads the stored rows', async () => {
    const store = new MemStore();
    let fail = true;
    const fetchOne = vi.fn(async (t: QualityTarget) => {
      if (fail) throw new Error('network');
      return { data: data(t.slug), body: GOOD_BODY, blob: 'x' };
    });
    await run([row({ slug: 'a' })], me('owner', 'O'), fetchOne, store);
    fail = false;
    const again = await run([row({ slug: 'a' })], me('owner', 'O'), fetchOne, store);
    expect(fetchOne).toHaveBeenCalledTimes(2);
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
    await runQuality(rows, me('owner', 'O'), fetchOne, createQualityCache(new MemStore(), 1), SITE, (r) => got.push(r), { head: 'h', signal: ctl.signal, yieldEvery: 0 });
    expect(fetchOne.mock.calls.length).toBeLessThanOrEqual(4);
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
