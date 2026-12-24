// The Dashboard's figures (spec 5.3), from the post list only: published posts, drafts (a publisher's own; everyone's
// for owner and admin), the newest posts and a person's own recent work. Pure, so it is unit tested.
import type { Me } from './forms';
import type { PostRow } from './posts';
import { dayOf } from './calendar';

export const nameOf = (m: Me | null): string => m?.profile?.name ?? m?.name ?? '';

/** The first word of the person's name (profile first), or '' with none. */
export function firstName(m: Me | null): string {
  return nameOf(m).trim().split(/\s+/)[0] ?? '';
}


/** The open drafts in the list. The server is the lock: GET /v1/posts sends a publisher only the drafts whose author id
 * is theirs (cms-worker drafts.js), owner and admin every draft. The front-matter `author` is NOT a key: it is the name
 * written when the draft was saved, so a renamed person would lose their own drafts. */
export function visibleDrafts(rows: PostRow[], _m?: Me | null): PostRow[] {
  return rows.filter((r) => !!r.draftId);
}

export function stats(rows: PostRow[], m: Me | null): { published: number; drafts: number } {
  return { published: rows.filter((r) => r.status !== 'draft').length, drafts: visibleDrafts(rows, m).length };
}

/** The newest posts (the list is newest first already, and holds only what this person may see: see visibleDrafts). */
export function recentPosts(rows: PostRow[], _m?: Me | null, n = 6): PostRow[] {
  return rows.slice(0, n);
}

/** `key` is the line's own: two drafts may both have no address yet, so the address alone does not tell them apart. */
export type MyItem = { key: string; kind: 'draft' | 'published'; title: string; slug: string; day: string; at: number };

/** This person's own recent work from the post list (not the activity log, which is the owner's): drafts by their
 * last save, published posts by their date. Newest first. */
export function ownActivity(rows: PostRow[], m: Me | null, n = 6): MyItem[] {
  const me = nameOf(m);
  // a publisher's drafts are all theirs (server lock); owner and admin receive everyone's, so the name picks theirs
  // (it can only hide one of their own after a rename, never show a colleague's). Published posts: by byline.
  const pub = m?.role === 'publisher';
  if (!me && !pub) return [];
  const out: MyItem[] = [];
  for (const r of rows) {
    const byMe = !!me && r.author === me;
    const title = r.title || r.slug;
    if (r.draftId && typeof r.updatedAt === 'number' && (pub || byMe)) out.push({ key: `draft:${r.draftId}`, kind: 'draft', title, slug: r.slug, day: dayOf(r.updatedAt), at: r.updatedAt });
    if (byMe && r.status !== 'draft' && r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date)) out.push({ key: `published:${r.slug}`, kind: 'published', title, slug: r.slug, day: r.date, at: Date.parse(`${r.date}T00:00:00Z`) });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, n);
}
