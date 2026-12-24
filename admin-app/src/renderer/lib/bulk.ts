// Several posts at once from the posts list (owner and admin): unpublish or delete every selected post, ONE call after
// another, never two at a time (each is a commit on the website, and the server counts them against one budget: 30 in ten
// minutes for publish, unpublish and delete together, cms-worker/src/limits.js). The run stops at the first "too many
// requests" answer and when the server cannot be reached, and says how many were done; any other refusal of one post is
// kept for the summary and the run goes on. Pure (the call is handed in), so the unit tests run in Node.
import type { CallResult } from '../../shared/ipc';
import { removeProblem } from './publish';
import { rateLimitedText } from './serverErrors';

export type BulkKind = 'unpublish' | 'delete';
/** The server's budget for publish, unpublish and delete together (limits.js BUDGETS.publish): 30 in ten minutes. */
export const BULK_BUDGET = 30;

export interface BulkResult<T> {
  total: number;
  done: T[];
  /** Posts the server refused for a reason of their own (the run went on). */
  failed: { item: T; error: string }[];
  /** Why the run ended early: the budget is used up, the server could not be reached, or the screen was left. */
  stopped: 'rate_limited' | 'offline' | 'left' | null;
  /** Seconds the server asked to wait (with rate_limited). */
  retryAfter?: number;
  /** The last commit made (its build can be followed). */
  commit: string | null;
}

const STOPS = new Set(['network', 'timeout', 'no_server', 'site_changed', 'signed_out', 'session_expired']);
const OID_RE = /^[0-9a-f]{40}$/;

/** Runs `call` for each item in order, waiting for each answer before the next. `onProgress(at, total)`: `at` is the item
 * being worked on, counted from 1. `alive`: false once the screen is gone (nothing more is sent). */
export async function runBulk<T>(
  items: readonly T[],
  call: (item: T) => Promise<CallResult>,
  onProgress: (at: number, total: number) => void = () => {},
  alive: () => boolean = () => true,
): Promise<BulkResult<T>> {
  const out: BulkResult<T> = { total: items.length, done: [], failed: [], stopped: null, commit: null };
  for (let i = 0; i < items.length; i++) {
    if (!alive()) {
      out.stopped = 'left';
      break;
    }
    onProgress(i + 1, items.length);
    let r: CallResult;
    try {
      r = await call(items[i]);
    } catch {
      r = { ok: false, status: 0, error: 'bad_arguments' };
    }
    if (r.ok) {
      out.done.push(items[i]);
      const commit = (r.data as { commit?: unknown } | null)?.commit;
      if (typeof commit === 'string' && OID_RE.test(commit)) out.commit = commit;
      continue;
    }
    if (r.error === 'rate_limited' || r.status === 429) {
      out.stopped = 'rate_limited';
      if (typeof r.retryAfter === 'number' && Number.isFinite(r.retryAfter)) out.retryAfter = r.retryAfter;
      break;
    }
    if (STOPS.has(r.error)) {
      out.stopped = 'offline';
      break;
    }
    out.failed.push({ item: items[i], error: r.error });
  }
  return out;
}

const posts = (n: number): string => (n === 1 ? '1 post' : `${n.toLocaleString('en-US')} posts`);
const VERB: Record<BulkKind, string> = { unpublish: 'unpublished', delete: 'deleted' };

export const BULK_TEXT = Object.freeze({
  selected: (n: number) => `${n.toLocaleString('en-US')} selected`,
  unpublish: 'Unpublish',
  delete: 'Delete',
  clear: 'Clear',
  selectAll: 'Select every post shown',
  select: (title: string) => `Select ${title}`,
  progress: (at: number, total: number) => `${at.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`,
  working: (kind: BulkKind) => (kind === 'unpublish' ? 'Unpublishing' : 'Deleting'),
  unpublishTitle: (n: number) => `Unpublish ${posts(n)}?`,
  unpublishText: (n: number) => (n === 1 ? 'It goes back to a draft and leaves the site.' : 'They go back to drafts and leave the site. Each one is a change of its own on the website, made one after another.'),
  deleteTitle: (n: number) => `Delete ${posts(n)}?`,
  deleteText: (n: number) =>
    n === 1
      ? 'This removes the post file from the site. Its own pictures go too, unless another post or draft shows them.'
      : 'This removes the post files from the site, one after another. Their own pictures go too, unless another post or draft shows them. This cannot be undone.',
  /** Added to the question when more are selected than the server takes in ten minutes. */
  budget: (n: number) => (n > BULK_BUDGET ? ` The website takes ${BULK_BUDGET} of these in ten minutes: the run stops there and the rest stay selected.` : ''),
  building: 'The website is being updated. It takes a few minutes.',
});

/** What a run did, in plain sentences: how many were done, why it stopped, and what each refused post said. */
export function bulkSummary<T>(kind: BulkKind, r: BulkResult<T>, nameOf: (item: T) => string): { ok: boolean; lines: string[] } {
  const lines: string[] = [];
  const whole = r.done.length === r.total;
  lines.push(whole ? `${posts(r.total)} ${VERB[kind]}.` : `${r.done.length.toLocaleString('en-US')} of ${posts(r.total)} ${VERB[kind]}.`);
  const left = r.total - r.done.length - r.failed.length;
  if (r.stopped === 'rate_limited') lines.push(`${rateLimitedText(r.retryAfter)} The other ${left.toLocaleString('en-US')} ${left === 1 ? 'was' : 'were'} not changed.`);
  else if (r.stopped === 'offline') lines.push(`The server could not be reached. The other ${left.toLocaleString('en-US')} ${left === 1 ? 'was' : 'were'} not changed.`);
  for (const f of r.failed.slice(0, 5)) lines.push(`${nameOf(f.item)}: ${removeProblem(f.error)}`);
  if (r.failed.length > 5) lines.push(`${(r.failed.length - 5).toLocaleString('en-US')} more could not be ${VERB[kind]}.`);
  return { ok: whole, lines };
}

/** The selection after a run: what was done is no longer selected, what was not stays (it can be tried again). */
export function leftSelected(selected: ReadonlySet<string>, done: readonly string[]): Set<string> {
  const out = new Set(selected);
  for (const d of done) out.delete(d);
  return out;
}

/** The header box: on when every post that can be selected is, off when none is, in between otherwise. */
export function allState(can: readonly string[], selected: ReadonlySet<string>): 'all' | 'some' | 'none' {
  const n = can.filter((s) => selected.has(s)).length;
  return n === 0 ? 'none' : n === can.length ? 'all' : 'some';
}

/** Ticks or clears every post shown, leaving the rest of the selection as it is. */
export function toggleAll(can: readonly string[], selected: ReadonlySet<string>): Set<string> {
  const out = new Set(selected);
  if (allState(can, selected) === 'all') for (const s of can) out.delete(s);
  else for (const s of can) out.add(s);
  return out;
}
