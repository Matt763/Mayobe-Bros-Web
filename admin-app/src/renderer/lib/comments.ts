// Comments from the website (Phase C): reading the server's answers defensively, the words for statuses and moderation reasons, the
// waiting count and the sentences of the Comments screen. Pure, so it is unit tested. Every text from the server passes plainText.
import type { CallResult, CommentCounts } from '../../shared/ipc';
import { generalMessage } from './forms';
import { plainText } from './format';
import { serverErrorText } from './serverErrors';

export type Fail = Extract<CallResult, { ok: false }>;
export type CommentView = 'pending' | 'needs_reply' | 'all';
export type CommentStatus = 'pending' | 'approved' | 'spam' | 'deleted';

export const VIEWS: readonly CommentView[] = ['pending', 'needs_reply', 'all'];
export const REPLY_MIN = 2;
export const REPLY_MAX = 1500;

export const COMMENT_TEXT = Object.freeze({
  title: 'Comments',
  subtitle: 'What readers wrote on the website. Approve, answer or remove it here.',
  tabs: { pending: 'Waiting for approval', needs_reply: 'Questions to answer', all: 'All' } as Record<CommentView, string>,
  empty: { pending: 'No comments are waiting for approval.', needs_reply: 'No questions are waiting for an answer.', all: 'There are no comments yet.' } as Record<CommentView, string>,
  off: 'Comments are not connected yet.',
  offHelp: 'The owner can connect them in Settings, under Connections.',
  unavailable: 'The comments server did not answer.',
  retry: 'Try again',
  more: 'Show more',
  loadingMore: 'Loading…',
  loading: 'Loading comments',
  approve: 'Approve',
  spam: 'Mark as spam',
  delete: 'Delete',
  reply: 'Reply',
  sendReply: 'Send reply',
  cancel: 'Cancel',
  replyLabel: 'Your reply, as the team',
  replySent: 'Reply sent.',
  needsReplyChip: 'Needs a reply',
  replyChip: 'Team reply',
  openPost: 'Open post',
  doneApprove: 'Approved.',
  doneSpam: 'Marked as spam.',
  doneDelete: 'Deleted.',
  gone: 'That comment is no longer there.',
  deletedByReader: 'The commenter deleted it.',
});

/** Why a comment is held, in plain words (the engage Worker's reasons; an unknown one is shown as it is, cleaned). */
const REASONS: Record<string, string> = {
  link: 'Has a link',
  links: 'Has a link',
  url: 'Has a link',
  email: 'Has an email address',
  phone: 'Has a phone number',
  profanity: 'Has strong language',
  abuse: 'Has strong language',
  swear: 'Has strong language',
  spam: 'Looks like spam',
  caps: 'All capital letters',
  repeat: 'Repeated text',
  repeated: 'Repeated text',
  duplicate: 'Same as an earlier comment',
  impersonation: 'Uses a team name',
  short: 'Very short',
  long: 'Very long',
  flood: 'Many comments quickly',
  new: 'First comment from this reader',
};

export function reasonText(r: string): string {
  const clean = plainText(r);
  return REASONS[clean.toLowerCase()] ?? (clean ? clean.charAt(0).toUpperCase() + clean.slice(1).replace(/[_-]+/g, ' ') : '');
}

export const STATUS_WORD: Record<CommentStatus, string> = { pending: 'Waiting', approved: 'Published', spam: 'Spam', deleted: 'Deleted' };

export interface CommentRow {
  id: number;
  slug: string;
  postTitle: string;
  postPath: string;
  status: CommentStatus;
  reasons: string[];
  at: number;
  excerpt: string;
  isReply: boolean;
  isQuestion: boolean;
  needsReply: boolean;
}
export interface CommentList {
  rows: CommentRow[];
  next: number | null;
  counts: { pending: number; needsReply: number };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const STATUSES: readonly string[] = ['pending', 'approved', 'spam', 'deleted'];
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** One row, rebuilt field by field; null when it is not a row. The post path is kept only when it is an address on the site's own post pages. */
export function asRow(v: unknown): CommentRow | null {
  if (!isObj(v) || !whole(v.id) || v.id < 1 || typeof v.slug !== 'string' || !SLUG.test(v.slug) || !STATUSES.includes(v.status as string) || !whole(v.at)) return null;
  const path = typeof v.postPath === 'string' && /^\/post\/[a-z0-9/-]*$/.test(v.postPath) && !v.postPath.includes('//') ? v.postPath : '';
  return {
    id: v.id,
    slug: v.slug,
    postTitle: plainText(typeof v.postTitle === 'string' ? v.postTitle : '').slice(0, 200),
    postPath: path,
    status: v.status as CommentStatus,
    reasons: (Array.isArray(v.reasons) ? v.reasons : []).filter((x): x is string => typeof x === 'string').slice(0, 8).map(reasonText).filter(Boolean),
    at: v.at,
    excerpt: plainText(typeof v.excerpt === 'string' ? v.excerpt : '').slice(0, 160),
    isReply: v.isReply === true,
    isQuestion: v.isQuestion === true,
    needsReply: v.needsReply === true,
  };
}

const countsOf = (c: unknown) => ({ pending: isObj(c) && whole(c.pending) ? c.pending : 0, needsReply: isObj(c) && whole(c.needsReply) ? c.needsReply : 0 });

/** The list answer, or null when it is not one. */
export function asList(data: unknown): CommentList | null {
  if (!isObj(data) || !Array.isArray(data.rows)) return null;
  const rows = data.rows.slice(0, 50).map(asRow).filter((r): r is CommentRow => r !== null);
  return { rows, next: whole(data.next) && data.next > 0 ? data.next : null, counts: countsOf(data.counts) };
}

/** What waits for a person in total: held comments plus published questions with no Team reply (the two never overlap). */
export const waiting = (c: Pick<CommentCounts, 'pending' | 'needsReply'>): number => c.pending + c.needsReply;

/** The counts the main process keeps, read defensively. */
export function asCounts(v: unknown): CommentCounts {
  if (!isObj(v)) return { state: 'none', pending: 0, needsReply: 0 };
  const state = v.state === 'ok' || v.state === 'not_connected' || v.state === 'unavailable' ? v.state : 'none';
  return { state, pending: whole(v.pending) ? v.pending : 0, needsReply: whole(v.needsReply) ? v.needsReply : 0 };
}

/** The line the bell, the Dashboard and the sidebar say. */
export function waitingLine(c: Pick<CommentCounts, 'pending' | 'needsReply'>): string {
  const parts: string[] = [];
  if (c.pending) parts.push(`${c.pending} ${c.pending === 1 ? 'comment is' : 'comments are'} waiting for approval`);
  if (c.needsReply) parts.push(`${c.needsReply} ${c.needsReply === 1 ? 'question needs' : 'questions need'} an answer`);
  return parts.join(', ');
}

/** The sentence for a refused call. `comments_off` is its own state of the screen, not an error. */
export function failureText(r: Fail): string {
  if (r.error === 'comments_unavailable') return COMMENT_TEXT.unavailable;
  if (r.error === 'not_found') return COMMENT_TEXT.gone;
  if (r.error === 'comment_deleted') return COMMENT_TEXT.deletedByReader;
  if (r.error === 'cannot_reply') return 'Only a published comment can get a reply.';
  return serverErrorText(r) ?? generalMessage(r);
}
export const isOff = (r: Fail): boolean => r.error === 'comments_off';

/** The reply as it would be sent: line breaks normalised, trimmed; null with the sentence for the field when it cannot be. */
export function checkReply(raw: string): { text: string } | { error: string } {
  const text = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}]/u.test(text.replace(/\n/g, ''))) return { error: 'The reply has characters that cannot be sent.' };
  const n = [...text].length;
  if (n < REPLY_MIN) return { error: 'The reply must be at least 2 characters.' };
  if (n > REPLY_MAX) return { error: `The reply must be at most ${REPLY_MAX.toLocaleString('en-US')} characters.` };
  return { text };
}

/** "3 min ago", "2 h ago", "5 days ago", else the date. `at` is seconds or milliseconds since 1970 (the engage Worker sends milliseconds). */
export function ago(at: number, now: number = Date.now()): string {
  const ms = at < 1e11 ? at * 1000 : at;
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 14) return `${Math.floor(s / 86400)} ${Math.floor(s / 86400) === 1 ? 'day' : 'days'} ago`;
  return new Date(ms).toISOString().slice(0, 10);
}

/** The text a screen reader hears when a row has gone after an action. */
export const doneText = (verb: 'approve' | 'spam' | 'delete' | 'reply'): string =>
  verb === 'approve' ? COMMENT_TEXT.doneApprove : verb === 'spam' ? COMMENT_TEXT.doneSpam : verb === 'delete' ? COMMENT_TEXT.doneDelete : COMMENT_TEXT.replySent;

/** Whether an action takes the row out of a tab: approving or removing leaves "Waiting"; replying leaves "Questions"; "All" keeps it. */
export function leavesView(view: CommentView, verb: 'approve' | 'spam' | 'delete' | 'reply'): boolean {
  if (view === 'all') return verb === 'delete';
  if (view === 'pending') return verb !== 'reply';
  return true; // needs_reply: a reply answers it, and approve/spam/delete end it
}
