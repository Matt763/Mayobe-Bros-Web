// Subscribers of a website's newsletter: the pure parts of the Subscribers screen (screens/Subscribers.svelte). The owner
// (the CEO) is the only one who sees it; the server refuses every other role and every website the person does not work on.
// Addresses exist only in the list the server sends for this screen: they are never kept on this computer, never put in a
// notice and never logged. No DOM and no bridge here, so all of it is tested by test/subscribers.test.ts.

export type SubStatus = 'active' | 'pending' | 'unsubscribed';
export type SubSource = 'site' | 'manual' | 'import';
export type SubView = SubStatus;
export type Subscriber = { id: number; email: string; status: SubStatus; source: SubSource; at: number; confirmedAt: number | null; unsubscribedAt: number | null };
export type SubCounts = { active: number; pending: number; unsubscribed: number };
export type People = { rows: Subscriber[]; next: number | null; counts: SubCounts };
export type Outcome = 'added' | 'confirmed' | 'already' | 'invalid' | 'unsubscribed' | 'suppressed' | 'resubscribed';
export type AddResult = { email: string; outcome: Outcome; mail: 'sent' | 'skipped' | 'none' };
export type Added = { results: AddResult[] };
export type Tally = { added: number; already: number; unsubscribed: number; invalid: number; suppressed: number; mailed: number; notMailed: number };

/** The most addresses one import takes. */
export const IMPORT_MAX = 5000;
/** Addresses in one request: with the "you are subscribed" message (each is a send) and without. The server's own limits. */
export const CHUNK_MAIL = 5;
export const CHUNK = 50;

export const VIEWS: { id: SubView; label: string }[] = [
  { id: 'active', label: 'Subscribed' },
  { id: 'pending', label: 'Waiting to confirm' },
  { id: 'unsubscribed', label: 'Unsubscribed' },
];

export const SUB_TEXT = {
  title: 'Subscribers',
  add: 'Add subscribers',
  one: 'One address',
  many: 'A list',
  emailLabel: 'Email',
  listLabel: 'Addresses',
  listHint: 'Paste them in any form, or choose a file.',
  choose: 'Choose a file',
  consent: 'Add only people who asked for your updates.',
  welcomeOne: 'They get one message saying they are subscribed, with an unsubscribe link.',
  welcomeMany: 'Send each one the message that says they are subscribed',
  subscribe: 'Subscribe',
  subscribeAll: 'Subscribe all',
  done: 'Done',
  again: 'Subscribe again',
  wasUnsubscribed: 'This address unsubscribed before.',
  search: 'Find an address',
  export: 'Save the list',
  unsubscribe: 'Unsubscribe',
  remove: 'Remove',
  removeAsk: 'Remove this subscriber?',
  removeBody: 'The address is erased from the list. This cannot be undone.',
  empty: 'No subscribers yet',
  emptyLine: 'People who sign up on the website appear here. You can also add them yourself.',
  emptyPending: 'Nobody is waiting to confirm.',
  emptyGone: 'Nobody has unsubscribed.',
  emptyFound: 'No address matches.',
  off: 'Subscribers are not connected for this website yet.',
  offLine: 'The website\'s newsletter server has no address or key in the app\'s server settings.',
  unavailable: 'The subscribers could not be loaded.',
  retry: 'Try again',
  more: 'Show more',
  isNew: 'New',
  byHand: 'Added by hand',
  nothingFound: 'No address was found in that text.',
  tooMany: 'Only the first 5,000 addresses are taken.',
  noEmail: 'Enter an email address.',
  badEmail: 'Email looks incorrect.',
  unsubscribed: 'Unsubscribed',
  removed: 'Removed',
  saved: 'The list was saved.',
} as const;

export const OUTCOME_TEXT: Record<Outcome, string> = {
  added: 'Subscribed',
  confirmed: 'Subscribed (was waiting to confirm)',
  already: 'Already subscribed',
  invalid: 'Not an email address',
  unsubscribed: 'Unsubscribed before: left out',
  suppressed: 'Cannot receive mail: left out',
  resubscribed: 'Subscribed again',
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HIDDEN_RE = /[\p{Cc}\p{Cf}]/u;

/** One address as typed: the same rule as the website's own form (one @, a dot after it, at most 254 characters, nothing invisible). */
export function emailOk(v: string): boolean {
  return v.length <= 254 && !HIDDEN_RE.test(v) && EMAIL_RE.test(v);
}

const cut = (s: string, n = 80): string => ([...s].length > n ? `${[...s].slice(0, n - 1).join('')}…` : s);

/** The addresses in a pasted text or a file (a list, a CSV, "Name <address>" lines: any of them). Words without an @ are not
 * addresses and are passed over (names, a header line). `invalid`: what has an @ but is not an address (at most 50 are
 * kept, each cut to 80 characters). `repeats`: addresses given more than once (case ignored; the first spelling is kept).
 * `over`: addresses beyond IMPORT_MAX, which are left out. */
export function readAddresses(text: string): { emails: string[]; invalid: string[]; repeats: number; over: number } {
  const emails: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  let repeats = 0;
  let over = 0;
  for (const raw of String(text ?? '').split(/[\s,;|<>()"'[\]]+/)) {
    if (!raw.includes('@')) continue;
    const token = raw.replace(/^mailto:/i, '').replace(/[.:]+$/, '');
    if (!emailOk(token)) {
      if (invalid.length < 50) invalid.push(cut(raw.replace(/^mailto:/i, '')));
      continue;
    }
    const key = token.toLowerCase();
    if (seen.has(key)) {
      repeats += 1;
      continue;
    }
    seen.add(key);
    if (emails.length >= IMPORT_MAX) over += 1;
    else emails.push(token);
  }
  return { emails, invalid, repeats, over };
}

const whole = (v: unknown, min = 0): v is number => Number.isSafeInteger(v) && (v as number) >= min;
const STATUSES: SubStatus[] = ['active', 'pending', 'unsubscribed'];
const SOURCES: SubSource[] = ['site', 'manual', 'import'];
const OUTCOMES = Object.keys(OUTCOME_TEXT) as Outcome[];

/** The server's list, read defensively: a row that is not as agreed is dropped, a count that is not a count is 0. Null when
 * the answer is not a list at all. */
export function asPeople(data: unknown): People | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (!Array.isArray(d.rows)) return null;
  const rows: Subscriber[] = [];
  for (const r of d.rows.slice(0, 100)) {
    const x = r as Record<string, unknown> | null;
    if (!x || !whole(x.id, 1) || typeof x.email !== 'string' || !emailOk(x.email) || !STATUSES.includes(x.status as SubStatus) || !whole(x.at)) continue;
    rows.push({
      id: x.id,
      email: x.email,
      status: x.status as SubStatus,
      source: SOURCES.includes(x.source as SubSource) ? (x.source as SubSource) : 'site',
      at: x.at,
      confirmedAt: whole(x.confirmedAt) ? x.confirmedAt : null,
      unsubscribedAt: whole(x.unsubscribedAt) ? x.unsubscribedAt : null,
    });
  }
  const c = (d.counts ?? {}) as Record<string, unknown>;
  const n = (v: unknown) => (whole(v) ? v : 0);
  return { rows, next: whole(d.next, 1) ? d.next : null, counts: { active: n(c.active), pending: n(c.pending), unsubscribed: n(c.unsubscribed) } };
}

/** What the server said about each address of an "add". Null when it is not that answer. */
export function asAdded(data: unknown): Added | null {
  if (!data || typeof data !== 'object') return null;
  const list = (data as Record<string, unknown>).results;
  if (!Array.isArray(list)) return null;
  const results: AddResult[] = [];
  for (const r of list.slice(0, CHUNK)) {
    const x = r as Record<string, unknown> | null;
    if (!x || typeof x.email !== 'string' || !OUTCOMES.includes(x.outcome as Outcome)) continue;
    results.push({ email: cut(x.email, 254), outcome: x.outcome as Outcome, mail: x.mail === 'sent' || x.mail === 'skipped' ? x.mail : 'none' });
  }
  return { results };
}

/** The outcomes counted. "added" is everyone who is subscribed now and was not before (new, confirmed by hand, subscribed again). */
export function tally(results: readonly AddResult[]): Tally {
  const t: Tally = { added: 0, already: 0, unsubscribed: 0, invalid: 0, suppressed: 0, mailed: 0, notMailed: 0 };
  for (const r of results) {
    if (r.outcome === 'added' || r.outcome === 'confirmed' || r.outcome === 'resubscribed') t.added += 1;
    else t[r.outcome] += 1;
    if (r.mail === 'sent') t.mailed += 1;
    else if (r.mail === 'skipped') t.notMailed += 1;
  }
  return t;
}

const people = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'person' : 'people'}`;
const num = (n: number) => n.toLocaleString('en-US');

/** What an add or an import did, one short sentence per thing that happened. */
export function summaryOf(t: Tally): string[] {
  const out: string[] = [];
  if (t.added) out.push(`${people(t.added)} subscribed.`);
  else if (t.already && !t.unsubscribed && !t.invalid && !t.suppressed) return [`Nobody new: ${num(t.already)} ${t.already === 1 ? 'was' : 'were'} already subscribed.`];
  else if (!t.already && !t.unsubscribed && !t.invalid && !t.suppressed) return ['Nothing was added.'];
  else out.push('Nobody new.');
  if (t.added && (t.mailed || t.notMailed)) {
    if (!t.notMailed) out.push(t.mailed === 1 ? 'The message was sent.' : t.mailed === 2 ? 'Both got the message.' : `All ${num(t.mailed)} got the message.`);
    else out.push(`${num(t.mailed)} got the message. ${num(t.notMailed)} did not: today's sending limit was reached.`);
  }
  if (t.already) out.push(`${num(t.already)} ${t.already === 1 ? 'was' : 'were'} already subscribed.`);
  if (t.unsubscribed) out.push(`${num(t.unsubscribed)} had unsubscribed and ${t.unsubscribed === 1 ? 'was' : 'were'} left out.`);
  if (t.suppressed) out.push(`${num(t.suppressed)} cannot receive mail and ${t.suppressed === 1 ? 'was' : 'were'} left out.`);
  if (t.invalid) out.push(`${num(t.invalid)} ${t.invalid === 1 ? 'is not an email address' : 'are not email addresses'}.`);
  return out;
}

const day = (ms: number | null) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
/** A cell a spreadsheet would run as a formula gets an apostrophe in front (the same rule as the site's own export). */
const cell = (v: string) => {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const SOURCE_WORD: Record<SubSource, string> = { site: 'website form', manual: 'by hand', import: 'by hand' };
const STATUS_WORD: Record<SubStatus, string> = { active: 'subscribed', pending: 'waiting to confirm', unsubscribed: 'unsubscribed' };

/** The list as a CSV file (the owner's own copy). Lines end with CRLF, as spreadsheets expect. */
export function csvOf(rows: readonly Subscriber[]): string {
  const lines = ['email,status,added,joined,unsubscribed'];
  for (const r of rows) lines.push([cell(r.email), STATUS_WORD[r.status], SOURCE_WORD[r.source], day(r.confirmedAt ?? r.at), day(r.unsubscribedAt)].join(','));
  return `${lines.join('\r\n')}\r\n`;
}

const MILESTONES = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000];

/** The milestone a total has just passed (the highest when several), or null. */
export function milestoneOf(before: number, after: number): number | null {
  let hit: number | null = null;
  for (const m of MILESTONES) if (before < m && after >= m) hit = m;
  return hit;
}

/** The words of the moment a new subscriber arrives: how many came, and the total (or the milestone it passed). */
export function momentWords(arrived: number, total: number, before: number = total - arrived): { title: string; line: string } {
  const title = arrived === 1 ? 'New subscriber' : `${num(arrived)} new subscribers`;
  const m = milestoneOf(before, total);
  if (total === 1) return { title, line: 'Your first subscriber.' };
  if (m) return { title, line: `You have reached ${num(m)} subscribers.` };
  return { title, line: `${people(total)} now receive your updates.` };
}

/** A list cut into the requests it is sent in. */
export function chunksOf(emails: readonly string[], welcome: boolean): string[][] {
  const size = welcome ? CHUNK_MAIL : CHUNK;
  const out: string[][] = [];
  for (let i = 0; i < emails.length; i += size) out.push(emails.slice(i, i + size));
  return out;
}

/** When a subscriber joined, as short words ("today", "3 days ago", "2 Dec 2026"). */
export function joined(ms: number, now: number = Date.now()): string {
  const d = Math.floor((now - ms) / 86_400_000);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 7) return `${d} days ago`;
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
