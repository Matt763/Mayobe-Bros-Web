// Publishing, as the app shows it: the wording, the four build steps and the time left, the server's answers read
// into types (cms-worker/src/publish.js and status.js), the conflict view's line diff and field table, and the local
// copies to clear after a publish. Pure (no bridge calls), so it is unit tested.
import type { CallResult } from '../../shared/ipc';
import { serverErrorText } from './serverErrors';
import { storageKey, NEW_DRAFT, readStored, type KeyValueStore } from './autosave';

type Fail = Extract<CallResult, { ok: false }>;

export const SITE_ORIGIN = 'https://mayobebros.com';
export const REASON_MIN = 10; // the server's REASON_MIN (cms-worker/src/publish.js)
export const POLL_MS = 5000;
export const GIVE_UP_MS = 15 * 60 * 1000;
/** Used for "about N minutes" when the server has no recent builds to go by: a typical build of the site. */
export const BUILD_GUESS_S = 120;

export const STEPS = Object.freeze(['Saving to GitHub...', 'Building...', 'Putting it live...', 'Live'] as const);

export const PUBLISH_TEXT = Object.freeze({
  publish: 'Publish',
  review: 'Send for review',
  update: 'Update',
  republish: 'Re-publish',
  reviewNote: 'The owner or an admin publishes it. Save your draft and tell them it is ready.',
  dialogTitle: (t: string) => `Publish “${t}”?`,
  noErrors: 'No errors. The post can be published.',
  fixErrors: 'Fix the errors before publishing.',
  warningsLead: 'The build would warn about these. Fix them, or say why the post goes out as it is.',
  reasonLabel: 'Reason for publishing with warnings',
  reasonHint: 'At least 10 characters. It is saved in the activity log.',
  reasonShort: 'Reason needs at least 10 characters.',
  saveFirst: 'Save did not finish. Publish needs the latest text saved.',
  nothing: 'Nothing to publish yet.',
  saving: 'Saving to GitHub...',
  cache: 'Readers who opened the page in the last 10 minutes may see the old version for a short while.',
  failed: 'The build failed. The site still shows the previous version.',
  failedStep: (s: string) => `Step that failed: ${s}`,
  // the repository has no website build at all (no .github/workflows/deploy.yml): the change is saved on GitHub but nothing publishes it
  noBuild: 'Saved on GitHub, but the website has no build set up yet, so this change is not on the site. The Administrator has to switch the website build on.',
  tooLong: 'Still building after 15 minutes. Check again later.',
  checkAgain: 'Check again',
  checkFailed: 'The build status could not be read. Trying again.',
  view: 'View on the site',
  viewAuthor: 'View your author page',
  viewSite: 'View the website',
  conflictTitle: 'The published post changed after this draft started',
  conflictText: 'Someone changed the live post. Compare the two versions, then choose which one goes out.',
  conflictGone: 'The published post was removed from the site after this draft started.',
  asNewButton: 'Publish as a new post',
  asNewTitle: (t: string) => `Publish “${t}” as a new post?`,
  asNewText: 'It goes back on the site at its old address, with the text of this draft.',
  useMine: 'Use my version',
  startAgainButton: 'Start again from the live version',
  startAgainTitle: 'Start again from the live version?',
  startAgain: 'Your changes in this draft will be replaced.',
  replaced: 'The draft now holds the live version.',
  unpublishTitle: (t: string) => `Unpublish “${t}”?`,
  unpublishText: 'It goes back to a draft and leaves the site.',
  unpublishChoose: 'What should visitors see at its address?',
  unpublishModes: {
    updating: { label: 'Back soon', hint: 'A calm notice: “This article is not available right now”. Use it while you fix or update the post.' },
    review: { label: 'Under review', hint: 'A notice that the article is being checked. Use it while a report or a comment about it is looked at.' },
    removed: { label: 'Gone', hint: 'No page at all. Search engines see the address as removed.' },
  },
  unpublishNote: 'Public note (optional)',
  unpublishNoteHint: 'One short sentence visitors can read on the notice. No links.',
  unpublishNoteLimit: 140,
  unpublishConfirm: 'Unpublish',
  deleteTitle: (t: string) => `Delete “${t}”?`,
  // deleteRoute removes the post file and only the pictures named after the post that no other post or draft shows
  // a website whose posts are plain files (Wildlife Universe): no notice page, no pictures of its own
  wildUnpublishText: 'It leaves the site and stays here as a draft. Publishing the draft puts it back at the same address.',
  wildDeleteText: 'This removes the post from the site. Its text is not kept as a draft.',
  deleteText: 'This removes the post file from the site. Its own pictures go too, unless another post or draft shows them.',
});

/** The reason's length as the server counts it: spaces collapsed, ends trimmed, characters (not UTF-16 units). */
export function reasonLength(s: string): number {
  return [...s.replace(/\s+/g, ' ').trim()].length;
}

export type Stage = 'queued' | 'building' | 'deploying' | 'live' | 'failed';
export type StepState = 'done' | 'now' | 'waiting' | 'failed';

/** The state of each of the four STEPS. 'saving' = the publish request is still on its way. `last`: the stage seen
 * before a failure (the failed step is the one after the last one done). */
export function stepStates(stage: Stage | 'saving', last: Stage | 'saving' = 'building'): StepState[] {
  switch (stage) {
    case 'saving': return ['now', 'waiting', 'waiting', 'waiting'];
    case 'queued':
    case 'building': return ['done', 'now', 'waiting', 'waiting'];
    case 'deploying': return ['done', 'done', 'now', 'waiting'];
    case 'live': return ['done', 'done', 'done', 'done'];
    case 'failed': return last === 'deploying' ? ['done', 'done', 'failed', 'waiting'] : ['done', 'failed', 'waiting', 'waiting'];
  }
}

export function stageLine(stage: Stage | 'saving'): string {
  if (stage === 'failed') return PUBLISH_TEXT.failed;
  const i = stepStates(stage).indexOf('now');
  return STEPS[i < 0 ? 3 : i];
}

/** "about N minutes": the server's estimate, or BUILD_GUESS_S less the time since the commit when it has none. */
export function etaText(etaSeconds: number | null, elapsedMs: number): string {
  const s = typeof etaSeconds === 'number' && Number.isFinite(etaSeconds) ? etaSeconds : BUILD_GUESS_S - elapsedMs / 1000;
  const m = Math.max(1, Math.ceil(s / 60));
  return `about ${m} ${m === 1 ? 'minute' : 'minutes'}`;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const STAGES = new Set<Stage>(['queued', 'building', 'deploying', 'live', 'failed']);
// the website being worked on (lib/stores.ts sets it when the site changes): an address the server answers is kept only when
// it is on that website
let liveOrigin = SITE_ORIGIN;
/** The address of the website the app is working on now (https://host, no path); anything else falls back to the first website. */
export function setLiveOrigin(origin: string | null | undefined): void {
  liveOrigin = typeof origin === 'string' && /^https:\/\/[a-z0-9.-]+$/.test(origin) ? origin : SITE_ORIGIN;
}
export const getLiveOrigin = () => liveOrigin;
const siteUrl = (v: unknown) => (typeof v === 'string' && v.startsWith(`${liveOrigin}/`) && !/\s/.test(v) ? v : undefined);

export interface Status {
  stage: Stage;
  etaSeconds: number | null;
  failedStep?: string;
  url?: string;
  /** The repository has no website build, so nothing will ever publish this commit. */
  noBuild?: boolean;
}

/** GET /v1/status/:oid */
export function asStatus(v: unknown): Status | null {
  if (!isObj(v) || !STAGES.has(v.stage as Stage)) return null;
  const out: Status = { stage: v.stage as Stage, etaSeconds: typeof v.etaSeconds === 'number' ? v.etaSeconds : null };
  if (typeof v.failedStep === 'string' && v.failedStep) out.failedStep = v.failedStep.slice(0, 200);
  const url = siteUrl(v.url);
  if (url) out.url = url;
  if (v.noBuild === true && out.stage === 'failed') out.noBuild = true;
  return out;
}

const OID_RE = /^[0-9a-f]{40}$/;

/** POST /v1/drafts/:id/publish, /unpublish, DELETE: {commit, url?}. A url off the site is dropped. */
export function asPublished(v: unknown): { commit: string; url: string | null } | null {
  if (!isObj(v) || typeof v.commit !== 'string' || !OID_RE.test(v.commit)) return null;
  return { commit: v.commit, url: siteUrl(v.url) ?? null };
}
export const isPublished = (v: unknown) => asPublished(v) !== null;

/** The site's address of a post (scripts/lib/render.mjs postUrl): /post/<category>/<label>/<slug>/. */
export function postUrl(category: string | null | undefined, label: string | null | undefined, slug: string): string | null {
  if (!category || !slug) return null;
  return `${SITE_ORIGIN}/post/${category}/${label ? `${label}/` : ''}${slug}/`;
}

// ---------- conflict ----------

export interface Version {
  data: Record<string, unknown>;
  body: string;
}
export interface Conflict {
  /** null: the live post was removed after the draft started. */
  live: (Version & { oid: string }) | null;
  draft: Version;
}

/** The 409 live_changed answer, or null for any other answer. */
export function asConflict(r: CallResult): Conflict | null {
  if (r.ok || r.status !== 409 || r.error !== 'live_changed') return null;
  const ver = (v: unknown): Version | null => (isObj(v) && isObj(v.data) && typeof v.body === 'string' ? { data: v.data, body: v.body } : null);
  const draft = ver(r.draft);
  if (!draft) return null;
  const l = ver(r.live);
  const oid = isObj(r.live) && typeof r.live.oid === 'string' && OID_RE.test(r.live.oid) ? r.live.oid : null;
  return { live: l && oid ? { ...l, oid } : null, draft };
}

export type DiffOp = { kind: 'same'; text: string; l: number; r: number } | { kind: 'del'; text: string; l: number } | { kind: 'add'; text: string; r: number };

const DIFF_CELLS = 4_000_000; // the most table cells the line diff fills; past that, the middle is shown as replaced

/** A line diff of a (the live text) and b (the draft): longest common subsequence after the same first and last lines
 * are taken off. Line numbers are 1-based in their own text. */
export function lineDiff(a: string, b: string): DiffOp[] {
  const A = a.split('\n');
  const B = b.split('\n');
  let p = 0;
  while (p < A.length && p < B.length && A[p] === B[p]) p++;
  let s = 0;
  while (s < A.length - p && s < B.length - p && A[A.length - 1 - s] === B[B.length - 1 - s]) s++;
  const out: DiffOp[] = [];
  for (let i = 0; i < p; i++) out.push({ kind: 'same', text: A[i], l: i + 1, r: i + 1 });
  const a0 = p;
  const b0 = p;
  const n = A.length - p - s;
  const m = B.length - p - s;
  if (n * m > DIFF_CELLS) {
    for (let i = 0; i < n; i++) out.push({ kind: 'del', text: A[a0 + i], l: a0 + i + 1 });
    for (let j = 0; j < m; j++) out.push({ kind: 'add', text: B[b0 + j], r: b0 + j + 1 });
  } else {
    // L[i][j]: the common length of A[a0+i..] and B[b0+j..]
    const W = m + 1;
    const L = new Uint32Array((n + 1) * W);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        L[i * W + j] = A[a0 + i] === B[b0 + j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[a0 + i] === B[b0 + j]) {
        out.push({ kind: 'same', text: A[a0 + i], l: a0 + i + 1, r: b0 + j + 1 });
        i++;
        j++;
      } else if (j >= m || (i < n && L[(i + 1) * W + j] >= L[i * W + j + 1])) {
        out.push({ kind: 'del', text: A[a0 + i], l: a0 + i + 1 });
        i++;
      } else {
        out.push({ kind: 'add', text: B[b0 + j], r: b0 + j + 1 });
        j++;
      }
    }
  }
  for (let k = 0; k < s; k++) {
    const li = A.length - s + k;
    const ri = B.length - s + k;
    out.push({ kind: 'same', text: A[li], l: li + 1, r: ri + 1 });
  }
  return out;
}

export type Cell = { n: number; text: string } | null;
export type Row = { kind: 'same' | 'change'; left: Cell; right: Cell } | { kind: 'skip'; count: number };

/** The diff as side-by-side rows (live left, draft right): removed and added lines of one change are paired; runs of
 * unchanged lines longer than 2 x context are folded into one 'skip' row. */
export function sideBySide(ops: DiffOp[], context = 3): Row[] {
  const rows: Row[] = [];
  for (let k = 0; k < ops.length; ) {
    const op = ops[k];
    if (op.kind === 'same') {
      rows.push({ kind: 'same', left: { n: op.l, text: op.text }, right: { n: op.r, text: op.text } });
      k++;
      continue;
    }
    const dels: DiffOp[] = [];
    const adds: DiffOp[] = [];
    while (k < ops.length && ops[k].kind !== 'same') {
      (ops[k].kind === 'del' ? dels : adds).push(ops[k]);
      k++;
    }
    for (let x = 0; x < Math.max(dels.length, adds.length); x++) {
      const d = dels[x] as { text: string; l: number } | undefined;
      const a = adds[x] as { text: string; r: number } | undefined;
      rows.push({ kind: 'change', left: d ? { n: d.l, text: d.text } : null, right: a ? { n: a.r, text: a.text } : null });
    }
  }
  // fold long unchanged runs, keeping `context` lines next to each change
  const out: Row[] = [];
  for (let k = 0; k < rows.length; ) {
    if (rows[k].kind !== 'same') {
      out.push(rows[k++]);
      continue;
    }
    let e = k;
    while (e < rows.length && rows[e].kind === 'same') e++;
    const keepHead = k === 0 ? 0 : context;
    const keepTail = e === rows.length ? 0 : context;
    if (e - k > keepHead + keepTail + 1) {
      out.push(...rows.slice(k, k + keepHead));
      out.push({ kind: 'skip', count: e - k - keepHead - keepTail });
      out.push(...rows.slice(e - keepTail, e));
    } else {
      out.push(...rows.slice(k, e));
    }
    k = e;
  }
  return out;
}

const FIELD_LABELS: Record<string, string> = {
  title: 'Title', author: 'Author', category: 'Category', label: 'Label', section: 'Section',
  excerpt: 'Excerpt', metaTitle: 'Search title', metaDescription: 'Search description', image: 'Cover picture', imageAlt: 'Cover alt text',
  imageCredit: 'Cover credit', imageSource: 'Cover source', imageFocus: 'Link preview focus', heroImage: 'Hero picture',
  heroImageAlt: 'Hero alt text', emailImage: 'Email picture', emailImageAlt: 'Email alt text', tags: 'Tags', featured: "Editor's pick",
  aliases: 'Old addresses', draft: 'Draft',
};
const ORDER = Object.keys(FIELD_LABELS);

const show = (v: unknown): string => {
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) return v.map((x) => String(x)).join(', ');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

export type FieldRow = { key: string; label: string; live: string; draft: string; changed: boolean };

/** Every front-matter field of either version, in the form's order (unknown keys last, by name). Not the dates: the
 * server sets both at publish, whichever version is chosen. */
export function fieldRows(live: Record<string, unknown>, draft: Record<string, unknown>): FieldRow[] {
  const keys = [...new Set([...Object.keys(live), ...Object.keys(draft)])].filter((k) => k !== 'date' && k !== 'updated');
  keys.sort((a, b) => {
    const ia = ORDER.indexOf(a);
    const ib = ORDER.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b);
  });
  return keys.map((key) => {
    const l = show(live[key]);
    const d = show(draft[key]);
    return { key, label: FIELD_LABELS[key] ?? key, live: l, draft: d, changed: l !== d };
  });
}

// ---------- after a publish ----------

/** Removes this draft's copy on this computer and the new-post copy when it was made with this draft's request key
 * (a copy left from before the draft existed would otherwise open as "This draft is no longer open."). */
export function clearLocalCopies(storage: KeyValueStore | null, draftId: string, clientKey: string | null | undefined): void {
  if (!storage) return;
  try {
    if (draftId) {
      storage.removeItem(storageKey(draftId));
      storage.removeItem(storageKey(earlierId(draftId)));
    }
    if (!clientKey) return;
    const raw = storage.getItem(storageKey(NEW_DRAFT));
    if (!raw) return;
    let key: unknown = null;
    try {
      key = (JSON.parse(raw) as { clientKey?: unknown })?.clientKey;
    } catch {
      return;
    }
    if (key === clientKey) storage.removeItem(storageKey(NEW_DRAFT));
  } catch {
    /* storage refused: nothing to clear */
  }
}

// ---------- the text kept when a post changed under the editor (409 draft_changed) ----------

export const EARLIER_TEXT = Object.freeze({
  kept: 'Your earlier text is kept on this computer.',
  putBack: 'Put my text back',
});
const earlierId = (draftId: string) => `mine-${draftId}`;

/** Keeps the person's unsaved text (as the autosave copy does, under its own key) before the draft is reloaded. */
export function keepEarlierText(storage: KeyValueStore | null, draftId: string, userId: number, rev: number, snap: { data: Record<string, unknown>; body: string; slug?: string }): boolean {
  try {
    if (!storage) return false;
    storage.setItem(storageKey(earlierId(draftId)), JSON.stringify({ v: 1, userId, rev, at: Date.now(), ...snap }));
    return true;
  } catch {
    return false;
  }
}

/** The kept text of this person for this draft, or null. */
export function readEarlierText(storage: KeyValueStore | null, draftId: string, userId: number) {
  const s = readStored(storage, earlierId(draftId));
  return s && s.userId === userId ? s : null;
}

export function dropEarlierText(storage: KeyValueStore | null, draftId: string): void {
  try {
    storage?.removeItem(storageKey(earlierId(draftId)));
  } catch {
    /* storage refused: nothing to drop */
  }
}

// ---------- refusals ----------

const listOf = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** A refused publish as the dialog shows it. */
export function publishProblem(r: Fail): { message: string; errors: string[]; warnings: string[] } {
  const errors = listOf(r.errors);
  const warnings = listOf(r.warnings);
  const say = (message: string) => ({ message, errors, warnings });
  switch (r.error) {
    case 'invalid': return say(PUBLISH_TEXT.fixErrors);
    case 'reason_needed': return say(PUBLISH_TEXT.reasonShort);
    case 'busy': return say('This post is being published already.');
    case 'already_published': return say('This draft was published already.');
    case 'not_open': return say('This draft is no longer open.');
    case 'try_again': return say('The site changed while publishing. Try again.');
    case 'picture_exists': return say(`The site now has a different picture named ${typeof r.name === 'string' ? r.name : 'like this one'}. Upload it under another name.`);
    case 'index_stale':
    case 'catalog_unavailable': return say('GitHub could not be reached. Try again.');
    case 'forbidden': return say('Only the owner and admins can publish.');
    case 'network':
    case 'timeout': return say('The server could not be reached. Try again.');
    default: return say(serverErrorText(r) ?? 'The post could not be published. Try again.');
  }
}

/** A refused unpublish or delete. */
export type UnpublishMode = 'updating' | 'review' | 'removed';

/** The body of an unpublish request: a note only goes with a notice page, and is sent trimmed on one line. */
export function unpublishBody(mode: UnpublishMode, note: string): { mode: UnpublishMode; note?: string } {
  const n = note.replace(/\s+/g, ' ').trim();
  return mode === 'removed' || !n ? { mode } : { mode, note: n };
}

/** The note's length as the server counts it (characters, spaces collapsed). */
export const noteLength = reasonLength;

export function removeProblem(error: string): string {
  switch (error) {
    case 'not_found': return 'The post is no longer on the site.';
    case 'not_live': return 'The post is already a draft.';
    case 'draft_differs': return 'This post has an open draft with other text. Publish or discard that draft first, or delete the post.';
    case 'read_only': return 'Results and past papers pages are made by the site.';
    case 'try_again': return 'The site changed meanwhile. Try again.';
    case 'catalog_unavailable': return 'GitHub could not be reached. Try again.';
    case 'forbidden': return 'Only the owner and admins can do this.';
    default: return 'That did not work. Try again.';
  }
}
