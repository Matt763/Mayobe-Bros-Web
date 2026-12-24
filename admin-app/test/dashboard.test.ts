import { describe, it, expect } from 'vitest';
import { stats, recentPosts, ownActivity, firstName, visibleDrafts } from '../src/renderer/lib/dashboard';
import type { PostRow } from '../src/renderer/lib/posts';
import type { Me } from '../src/renderer/lib/forms';

const me = (role: string, name: string | null, profileName?: string): Me =>
  ({ id: 1, email: 'x@y', name: name ?? '', role, setup: {} as Me['setup'], profile: profileName ? ({ name: profileName } as Me['profile']) : null });
const row = (p: Partial<PostRow>): PostRow => ({ slug: 's', title: 'T', url: null, status: 'live', category: null, label: null, date: null, author: null, readOnly: false, ...p });

const rows = [
  row({ slug: 'their-draft', title: 'Their draft', status: 'draft', author: 'Baraka', draftId: 'd1', updatedAt: Date.UTC(2026, 11, 8) }),
  row({ slug: 'my-draft', title: 'My draft', status: 'draft', author: 'Neema', draftId: 'd2', updatedAt: Date.UTC(2026, 11, 7) }),
  row({ slug: 'mine-live', title: 'Mine live', status: 'live+draft', date: '2026-12-01', author: 'Neema', draftId: 'd3', updatedAt: Date.UTC(2026, 11, 6) }),
  row({ slug: 'their-live', title: 'Their live', status: 'live', date: '2026-11-30', author: 'Baraka' }),
];

// What GET /v1/posts sends a publisher: the server filters drafts by author id (drafts.js), so every draft row is theirs.
const forPublisher = [
  row({ slug: 'my-draft', title: 'My draft', status: 'draft', author: 'Neema Old Name', draftId: 'd2', updatedAt: Date.UTC(2026, 11, 7) }),
  row({ slug: 'mine-live', title: 'Mine live', status: 'live+draft', date: '2026-12-01', author: 'Neema', draftId: 'd3', updatedAt: Date.UTC(2026, 11, 6) }),
  row({ slug: 'their-live', title: 'Their live', status: 'live', date: '2026-11-30', author: 'Baraka' }),
];

describe('dashboard figures', () => {
  it('the first name (profile first)', () => {
    expect(firstName(me('owner', 'Account Name', 'Mclean Mbaga'))).toBe('Mclean');
    expect(firstName(me('owner', '  Neema   P '))).toBe('Neema');
    expect(firstName(null)).toBe('');
  });
  it('owner and admin count every draft the server sent', () => {
    expect(stats(rows, me('owner', 'O'))).toEqual({ published: 2, drafts: 3 });
    expect(stats(rows, me('admin', 'A'))).toEqual({ published: 2, drafts: 3 });
  });
  it("a publisher whose name changed still sees every own draft (the server's author-id filter is the lock, not the name)", () => {
    const pub = me('publisher', 'Neema', 'Neema Mwakyusa');
    expect(stats(forPublisher, pub)).toEqual({ published: 2, drafts: 2 });
    expect(visibleDrafts(forPublisher, pub).map((r) => r.slug)).toEqual(['my-draft', 'mine-live']);
    expect(recentPosts(forPublisher, pub).map((r) => r.slug)).toEqual(['my-draft', 'mine-live', 'their-live']);
  });
  it("a publisher's own activity: every draft the server sent, and published posts under their byline only", () => {
    const act = ownActivity(forPublisher, me('publisher', 'Neema', 'Neema Mwakyusa'));
    expect(act.map((a) => `${a.kind}:${a.slug}`)).toEqual(['draft:my-draft', 'draft:mine-live']);
    const byline = ownActivity(forPublisher, me('publisher', 'Neema'));
    expect(byline.map((a) => `${a.kind}:${a.slug}`)).toEqual(['draft:my-draft', 'draft:mine-live', 'published:mine-live']);
    expect(byline.some((a) => a.slug === 'their-live')).toBe(false);
  });
  it('every line of the activity has a key of its own, also two drafts without an address yet (2026-12-24: the list stopped drawing)', () => {
    const at = Date.UTC(2026, 11, 7);
    const act = ownActivity([
      row({ slug: '', title: 'One', status: 'draft', draftId: 'd1', updatedAt: at }),
      row({ slug: '', title: 'Two', status: 'draft', draftId: 'd2', updatedAt: at }),
      row({ slug: 'three', title: 'Three', status: 'live+draft', date: '2026-12-01', author: 'Neema', draftId: 'd3', updatedAt: at }),
    ], me('publisher', 'Neema'));
    expect(act).toHaveLength(4);
    expect(new Set(act.map((a) => a.key)).size).toBe(4);
  });
  it("an admin's own activity holds no colleague's draft (admins receive every draft)", () => {
    const act = ownActivity(rows, me('admin', 'Neema'));
    expect(act.some((a) => a.slug === 'their-draft')).toBe(false);
    expect(ownActivity(rows, me('admin', null))).toEqual([]);
  });
});
