import { describe, it, expect } from 'vitest';
import { stats, recentPosts, ownActivity, firstName, visibleDrafts, EYEBROW } from '../src/renderer/lib/dashboard';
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

describe('dashboard figures', () => {
  it('the eyebrow per role and the first name (profile first)', () => {
    expect(EYEBROW).toEqual({ owner: 'CEO DASHBOARD', admin: 'ADMIN DASHBOARD', publisher: 'DASHBOARD' });
    expect(firstName(me('owner', 'Account Name', 'Mclean Mbaga'))).toBe('Mclean');
    expect(firstName(me('owner', '  Neema   P '))).toBe('Neema');
    expect(firstName(null)).toBe('');
  });
  it('owner and admin count every draft; a publisher counts only their own', () => {
    expect(stats(rows, me('owner', 'O'))).toEqual({ published: 2, drafts: 3 });
    expect(stats(rows, me('publisher', 'Neema'))).toEqual({ published: 2, drafts: 2 });
    expect(visibleDrafts(rows, me('publisher', 'Neema')).map((r) => r.slug)).toEqual(['my-draft', 'mine-live']);
  });
  it("a publisher's recent posts and own activity never hold another person's draft", () => {
    expect(recentPosts(rows, me('publisher', 'Neema')).map((r) => r.slug)).toEqual(['my-draft', 'mine-live', 'their-live']);
    expect(recentPosts(rows, me('admin', 'A')).map((r) => r.slug)).toEqual(['their-draft', 'my-draft', 'mine-live', 'their-live']);
    const act = ownActivity(rows, me('publisher', 'Neema'));
    expect(act.map((a) => `${a.kind}:${a.slug}`)).toEqual(['draft:my-draft', 'draft:mine-live', 'published:mine-live']);
    expect(act.every((a) => a.slug !== 'their-draft' && a.slug !== 'their-live')).toBe(true);
    expect(ownActivity(rows, me('publisher', null))).toEqual([]);
  });
});
