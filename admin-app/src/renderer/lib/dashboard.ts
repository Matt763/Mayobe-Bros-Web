// The Dashboard's figures (spec 5.3), from the post list only: published posts, drafts (a publisher's own; everyone's
// for owner and admin), the newest posts and a person's own recent work. Pure, so it is unit tested.
import type { Me } from './forms';
import type { PostRow } from './posts';
import { dayOf } from './calendar';

export const EYEBROW: Record<string, string> = { owner: 'CEO DASHBOARD', admin: 'ADMIN DASHBOARD', publisher: 'DASHBOARD' };

export const nameOf = (m: Me | null): string => m?.profile?.name ?? m?.name ?? '';

/** The first word of the person's name (profile first), or '' with none. */
export function firstName(m: Me | null): string {
  return nameOf(m).trim().split(/\s+/)[0] ?? '';
}

const privileged = (m: Me | null) => m?.role === 'owner' || m?.role === 'admin';

/** The rows this person may see as drafts: every open draft for owner and admin, only their own for a publisher (the
 * server already sends no other; this is a second lock). */
export function visibleDrafts(rows: PostRow[], m: Me | null): PostRow[] {
  const me = nameOf(m);
  return rows.filter((r) => r.draftId && (privileged(m) || (!!me && r.author === me)));
}

export function stats(rows: PostRow[], m: Me | null): { published: number; drafts: number } {
  return { published: rows.filter((r) => r.status !== 'draft').length, drafts: visibleDrafts(rows, m).length };
}

/** The newest posts (the list is newest first already): published posts, and drafts only where this person may see them. */
export function recentPosts(rows: PostRow[], m: Me | null, n = 6): PostRow[] {
  const me = nameOf(m);
  return rows.filter((r) => r.status !== 'draft' || privileged(m) || (!!me && r.author === me)).slice(0, n);
}

export type MyItem = { kind: 'draft' | 'published'; title: string; slug: string; day: string; at: number };

/** This person's own recent work from the post list (not the activity log, which is the owner's): drafts by their
 * last save, published posts by their date. Newest first. */
export function ownActivity(rows: PostRow[], m: Me | null, n = 6): MyItem[] {
  const me = nameOf(m);
  if (!me) return [];
  const out: MyItem[] = [];
  for (const r of rows) {
    if (r.author !== me) continue;
    const title = r.title || r.slug;
    if (r.draftId && typeof r.updatedAt === 'number') out.push({ kind: 'draft', title, slug: r.slug, day: dayOf(r.updatedAt), at: r.updatedAt });
    if (r.status !== 'draft' && r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date)) out.push({ kind: 'published', title, slug: r.slug, day: r.date, at: Date.parse(`${r.date}T00:00:00Z`) });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, n);
}
