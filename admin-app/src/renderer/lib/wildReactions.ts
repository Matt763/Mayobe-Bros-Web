// What readers left on the posts of a website of the "wildlife" kind: comments and the four reactions, per post (the server
// side is site/cms-worker/src/wildlife-reactions.js). This file reads the answer for the Audience screen. Pure.
import type { Fail } from './cms';

export const REACTION_KINDS = ['like', 'amazed', 'sad', 'angry'] as const;
export type ReactionKind = (typeof REACTION_KINDS)[number];
export type Figures = Record<ReactionKind | 'comments', number>;
export interface ReactionRow extends Figures { slug: string; title: string; url: string | null }
export interface Reactions { totals: Figures; posts: ReactionRow[] }

export const REACTION_TEXT = Object.freeze({
  title: 'Reader reactions',
  source: 'Counted by the website’s own comments server',
  names: { like: 'Like', amazed: 'Amazed', sad: 'Sad', angry: 'Angry', comments: 'Comments' } as Record<ReactionKind | 'comments', string>,
  post: 'Post',
  none: 'No reactions or comments yet.',
  failed: 'The reactions could not be read.',
  retry: 'Try again',
});

const isObj = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);
const whole = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function figures(o: Record<string, unknown>): Figures | null {
  const { comments, like, amazed, sad, angry } = o;
  return whole(comments) && whole(like) && whole(amazed) && whole(sad) && whole(angry) ? { comments, like, amazed, sad, angry } : null;
}

/** The answer, or null when it is not the agreed one. The posts stay in the order given (most reactions first). */
export function asReactions(data: unknown): Reactions | null {
  if (!isObj(data) || !isObj(data.totals) || !Array.isArray(data.posts)) return null;
  const totals = figures(data.totals);
  if (!totals) return null;
  const posts: ReactionRow[] = [];
  for (const r of data.posts) {
    if (!isObj(r) || typeof r.slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(r.slug)) return null;
    const f = figures(r);
    if (!f) return null;
    const title = typeof r.title === 'string' ? r.title.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, 200).trim() : '';
    posts.push({ slug: r.slug, title: title || r.slug, url: typeof r.url === 'string' && /^https:\/\/[^\s"'<>]{1,400}$/.test(r.url) ? r.url : null, ...f });
  }
  return { totals, posts };
}

/** A website with no comments server set up: there is nothing to show, and nothing to say. */
export const reactionsOff = (r: Fail): boolean => r.error === 'comments_off' || r.error === 'not_for_this_site';
