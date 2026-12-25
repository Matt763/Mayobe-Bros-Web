// Pure rules and wording for the Team, Activity and Account screens (no DOM, so the unit tests run in Node).
import type { CallResult } from '../../shared/ipc';
import { MESSAGES, generalMessage } from './forms';
import { siteKey } from './sites';

type Fail = Extract<CallResult, { ok: false }>;

export type Member = {
  id: number;
  email: string;
  /** The name they sign in with (null for an account made before usernames: it signs in with its email). */
  username?: string | null;
  name: string;
  role: 'owner' | 'admin' | 'publisher' | string;
  active: boolean;
  setupDone: boolean;
  lastSeen: number | null;
  /** Computers signed in on and not removed. */
  deviceCount?: number;
  /** The account is locked (wrong tries by others, or 100 wrong OTPs in a row): only the owner can clear it. */
  locked?: boolean;
  /** The websites the person works on: 'all' or a list of site ids (a server from before this has none: every website). */
  sites?: 'all' | string[];
};
export type AuditItem = {
  id: number;
  at: number;
  actorId: number | null;
  actorName: string | null;
  action: string;
  target: string | null;
  detail: Record<string, unknown>;
};
export type Session = { id: string; device: string; created_at: number; seen_at: number; expires_at?: number; current?: boolean };
export type Device = { id: number; name: string; firstAt: number; lastAt: number; current: boolean };

/** The sentences of these screens. Some are longer than the sign-in screens' 80 characters (the brief's own lines). */
export const TEAM_TEXT = {
  codeOnce: 'Send this invitation key privately. It works for 7 days.',
  verifyAddress: 'The email OTP goes to this address when they sign in on a new device.',
  copied: 'Copied. Clipboard clears in 60 seconds.',
  notCopied: 'The key could not be copied. Select it and copy it by hand.',
  userExists: 'That email already has an account.',
  catalog: 'The site\'s author list cannot be read. Try again.',
  inactive: 'Switch the account on first.',
  gone: 'That was already removed or ended.',
  forbidden: 'Only the owner can change that.',
  emailRequired: 'Email is required.',
  nameRequired: 'Name needs 2 to 60 characters.',
  invited: 'Invite made.',
  roleSaved: 'Role saved. Their sessions ended.',
  profileConflict: 'Their name or author address is already used by an author of that website. They change it in Author profile first.',
  switchedOff: 'Account switched off. Their sessions ended.',
  switchedOn: 'Account switched on.',
  resetDone: 'Account reset. Give them the temporary password.',
  resetNoTemp: 'The password was reset but could not be shown. Reset it again.',
  tempOnce: 'Send this temporary password privately. It works once, for 24 hours.',
  notEmailed: 'The email did not go out. Give it to them yourself.',
  usernameRequired: 'Username is required.',
  usernameBad: 'Username needs 3 to 30 letters, digits, dots, underscores or hyphens.',
  sessionsEnded: 'Every session ended.',
  deviceRemoved: 'Computer removed.',
  sessionEnded: 'Session ended.',
  passwordChanged: 'Password changed. Your other sessions ended.',
  wrongPasswordOrCode: 'Password or authenticator OTP is wrong.',
  unlocked: 'Account unlocked. They can sign in again.',
  unlocking: 'Unlocking…',
  filtersNote: 'Filters apply to the entries loaded so far.',
  noEntries: 'No entries match.',
  loadFailed: 'The list could not be loaded.',
} as const;

const ACTIONS: Record<string, string> = {
  'auth.login': 'Signed in',
  'auth.logout': 'Signed out',
  'auth.login_failed': 'Sign-in refused',
  'auth.locked': 'Sign-in locked for a while',
  'auth.otp_locked': 'Account locked after many wrong OTPs',
  'auth.unlock_failed': 'Wrong password on the lock screen',
  'auth.unlock_ended': 'Signed out after wrong passwords on the lock screen',
  'auth.password_changed': 'Changed their password',
  'invite.accepted': 'Accepted an invite',
  'app.share_started': 'Opened the app’s download page',
  'app.share_stopped': 'Closed the app’s download page',
  'team.invite': 'Invited a person',
  'team.role': 'Changed a role',
  'team.sites': 'Changed a person’s websites',
  'team.active': 'Switched an account on or off',
  'team.reset': 'Reset an account',
  'team.sessions_end': 'Ended every session of a person',
  'team.lock_cleared': 'Unlocked an account',
  'device.new': 'Signed in on a new computer',
  'device.remove': 'Removed a computer',
  'totp.on': 'Turned on the authenticator',
  'recovery.made': 'Made backup OTPs',
  'recovery.acked': 'Saved backup OTPs',
  'recovery.regenerate': 'Made new backup OTPs',
  'notice.authenticator': 'Told of a new authenticator',
  'notice.backup_used': 'Told a backup OTP was used',
  'notice.backup_renewed': 'Told of new backup OTPs',
  'notice.otp_locked': 'Told the account was locked',
  'notice.password': 'Told the password changed',
  'profile.saved': 'Saved their author profile',
  'photo.saved': 'Saved their author photo',
  'mail.fail': 'An email could not be sent',
  'draft.create': 'Started a draft',
  'draft.restore': 'Restored an earlier draft version',
  'media.add': 'Added a picture to a draft',
  'media.delete': 'Removed a picture from a draft',
  'post.published': 'Published a post',
  'post.unpublished': 'Unpublished a post',
  'post.deleted': 'Deleted a post',
  'comment.approved': 'Approved a comment',
  'comment.spam': 'Marked a comment as spam',
  'comment.deleted': 'Deleted a comment',
  'comment.replied': 'Replied to a comment',
  'subscriber.added': 'Added subscribers',
  'subscriber.unsubscribed': 'Unsubscribed a person',
  'subscriber.removed': 'Removed a subscriber',
  'necta.checked': 'Checked NECTA for new results',
  'necta.quiet_check': 'Switched the quiet check of NECTA on or off',
  'necta.ignored': 'Ignored new NECTA results',
  'necta.restored': 'Brought back ignored NECTA results',
  'necta.label_added': 'Added a label for new NECTA results',
  'necta.started': 'Started preparing NECTA results',
  'necta.paused': 'Paused the work on NECTA results',
  'necta.resumed': 'Went on with the work on NECTA results',
  'necta.cancelled': 'Cancelled the work on NECTA results',
  'necta.number_confirmed': 'Confirmed the number of schools',
  'necta.another_cover': 'Asked for another cover of NECTA results',
  'necta.preview_opened': 'Opened the live preview of NECTA results',
  'necta.published': 'Published NECTA results',
  'necta.taken_off': 'Took NECTA results off the site',
  'necta.post_published': 'Put the post of NECTA results on the site',
  'necta.post_taken_off': 'Made the post of NECTA results a draft',
  'account.username': 'Changed their sign-in name',
  'account.email_change_started': 'Asked to change their email',
  'account.email_change_taken': 'Asked to change their email to an address already in use',
  'account.email': 'Changed their email',
  'account.authenticator_reset_started': 'Started a new authenticator',
  'account.sessions_end_others': 'Signed out their other sessions',
  'account.step_up': 'Confirmed with the authenticator to change account details',
  'team.identity': 'Edited the details of a person',
  'team.identity_refused': 'An edit of a person was refused',
  'team.authenticator_reset': 'Reset the authenticator of a person',
  'team.delete': 'Deleted an account',
  'team.email': 'Changed the email of a person after they confirmed it',
  'account.notice_skipped': 'A notice email was not sent (the hourly or daily limit)',
  'vault.step_up': 'Confirmed with the authenticator to change connections',
  'vault.put': 'Changed a connection key',
  'vault.delete': 'Removed a connection key',
  'vault.restore': 'Put back an earlier connection key',
  'vault.plain.put': 'Changed a connection setting',
  'vault.plain.delete': 'Removed a connection setting',
};

/** The action in plain words; an action this app does not know is shown as the server wrote it. */
export const actionLabel = (a: string): string => (Object.hasOwn(ACTIONS, a) ? ACTIONS[a] : a);

/** `person`: '' for everyone, an actor id as text, or 'none' for entries without a signed-in person. */
export type AuditFilter = { person: string; action: string };

export function filterAudit(items: AuditItem[], f: AuditFilter): AuditItem[] {
  return items.filter((i) => {
    if (f.person === 'none' ? i.actorId != null : f.person && String(i.actorId) !== f.person) return false;
    return !f.action || i.action === f.action;
  });
}

type Option = { value: string; label: string };

/** The people and actions found in the loaded entries, for the two filters. */
export function auditFacets(items: AuditItem[]): { people: Option[]; actions: Option[] } {
  const people = new Map<string, string>();
  let none = false;
  const actions = new Set<string>();
  for (const i of items) {
    if (i.actorId == null) none = true;
    else people.set(String(i.actorId), i.actorName ?? `Person ${i.actorId}`);
    actions.add(i.action);
  }
  const byLabel = (a: Option, b: Option) => a.label.localeCompare(b.label);
  return {
    people: [...[...people].map(([value, label]) => ({ value, label })).sort(byLabel), ...(none ? [{ value: 'none', label: 'No one signed in' }] : [])],
    actions: [...actions].sort().map((value) => ({ value, label: actionLabel(value) })),
  };
}

// ---------- the activity log and several websites ----------
// The log is the owner's, for the whole account: it holds what happened on every website. An entry about a website's
// content must never read as if it happened on the website being worked on, so each such entry knows its website.

/** What a website's own entries start with: posts, drafts and their pictures, pages, comments, subscribers, the website's settings and
 * pictures (and the author page, which is on the first website). Every other entry is about an account, the team or a
 * connection, and is about no website. */
const OF_A_SITE = /^(?:post|draft|media|page|comment|subscriber|site|necta)\.|^profile\.(?:published|linked)$/;
const SITE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** The website an entry is about, named as lib/sites.ts siteKey names it: '' for the first website, the id of another one,
 * and null for an entry about no website. The server writes another website's entries with `site` in the detail and the
 * website in front of the target ("wildlife:post:<slug>"); the first website's are written as they always were. */
export function auditSite(i: Pick<AuditItem, 'action' | 'target' | 'detail'>): string | null {
  if (!OF_A_SITE.test(i.action)) return null;
  const said = typeof i.detail?.site === 'string' && SITE_NAME.test(i.detail.site) ? i.detail.site : null;
  const front = /^([a-z0-9-]{1,40}):(?:(?:post|draft|page|comment|subscriber):|subscribers$)/.exec(i.target ?? '')?.[1] ?? null;
  const named = said ?? (front && SITE_NAME.test(front) ? front : null);
  return siteKey(named);
}

/** For the Dashboard of one website (`site`: its siteKey): its own entries and the ones about no website, in their order.
 * Another website's entries are left out: they are on that website's Dashboard, and all of them are on Activity. */
export function auditForSite(items: AuditItem[], site: string): AuditItem[] {
  return items.filter((i) => {
    const s = auditSite(i);
    return s === null || s === site;
  });
}

/** The name of an entry's website, for the Activity list. '' when the entry is about no website, and when this person has
 * one website only (nothing to tell apart). A website no longer in the list is named by its id. */
export function auditSiteName(i: Pick<AuditItem, 'action' | 'target' | 'detail'>, sites: ReadonlyArray<{ id: string; name: string }>): string {
  if (sites.length < 2) return '';
  const s = auditSite(i);
  if (s === null) return '';
  return sites.find((x) => siteKey(x.id) === s)?.name ?? s;
}

/** "user:5" as the person's name when the team list knows them; anything else as it is. */
export function targetName(target: string | null, team: Member[]): string {
  if (!target) return '';
  const m = /^user:(\d+)$/.exec(target);
  const who = m ? team.find((u) => u.id === Number(m[1])) : undefined;
  return who ? who.name : target;
}

/** A detail object as one line of plain text (shown as text, never as HTML). The server's mail error `code` reads
 * "error" and an older "..._code" reason reads "..._otp", so the Activity list never shows the word. */
export function detailText(d: Record<string, unknown>): string {
  return Object.entries(d ?? {})
    .filter(([, v]) => v !== null && v !== undefined && v !== '') // an empty value says nothing ("slug: , fromLive: null")
    .map(([k, v]) => {
      const key = k === 'code' ? 'error' : k;
      let val = typeof v === 'boolean' ? (v ? 'yes' : 'no') : v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v);
      if (k === 'reason') val = val.replace(/_code$/, '_otp');
      return `${key}: ${val}`;
    })
    .join(', ');
}

/** The day only ("Dec 9, 2026"), for a narrow table cell; the full time goes in its tooltip. null is "Never". */
export function day(t: number | null | undefined): string {
  if (t == null) return 'Never';
  return new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** A time as the reader's local date and time; null is "Never". */
export function when(t: number | null | undefined): string {
  if (t == null) return 'Never';
  return new Date(t).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** The username of a new invitation: 3 to 30 letters, digits, dots, underscores or hyphens (never an @); the server saves it in lower case. */
export function usernameProblem(v: string): string | null {
  const u = v.trim();
  if (!u) return TEAM_TEXT.usernameRequired;
  return /^[A-Za-z0-9._-]{3,30}$/.test(u) ? null : TEAM_TEXT.usernameBad;
}

/** The CEO's reset answer: the temporary password (`temp`, shown once) and whether the email went out. An answer without `temp`
 * (the old `code`) is refused, and a missing `emailed` is never taken for a sent email. */
export function resetResult(v: unknown): { temp: string; emailed: boolean } | null {
  const o = v as { temp?: unknown; emailed?: unknown } | null;
  if (!o || typeof o.temp !== 'string' || !o.temp) return null;
  return { temp: o.temp, emailed: o.emailed === true };
}

/** A shown secret leaves the screen after this long (and at once when the app locks or the page changes). */
export const SHOWN_MS = 60_000;

export const emailedLine = (name: string): string => `Emailed to ${name}.`;

export function inviteMessage(r: Fail): { fields: Record<string, string> } | { form: string } {
  if (r.status === 409 && r.error === 'user_exists') return { fields: { email: TEAM_TEXT.userExists } };
  if (r.status === 409 && r.error === 'username_taken') return { fields: { username: MESSAGES.usernameTaken } };
  if (r.status === 422 && r.fields) return { fields: r.fields };
  if (r.error === 'catalog_unavailable') return { form: TEAM_TEXT.catalog };
  return { form: generalMessage(r) };
}

export function teamMessage(r: Fail): string {
  if (r.status === 409 && r.error === 'inactive') return TEAM_TEXT.inactive;
  if (r.status === 404) return TEAM_TEXT.gone;
  if (r.status === 403 && r.error === 'forbidden') return TEAM_TEXT.forbidden;
  if (r.status === 409 && r.error === 'profile_conflict') return TEAM_TEXT.profileConflict;
  return generalMessage(r);
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function asTeam(v: unknown): Member[] | null {
  if (!Array.isArray(v)) return null;
  const ok = v.every((m) => m && isNum(m.id) && typeof m.email === 'string' && typeof m.name === 'string' && typeof m.role === 'string');
  return ok ? (v as Member[]) : null;
}

export function asAudit(v: unknown): { items: AuditItem[]; next: number | null } | null {
  const o = v as { items?: unknown; next?: unknown } | null;
  if (!o || !Array.isArray(o.items) || !(o.next === null || isNum(o.next))) return null;
  if (!o.items.every((i) => i && isNum(i.id) && isNum(i.at) && typeof i.action === 'string')) return null;
  return { items: o.items as AuditItem[], next: o.next as number | null };
}

export function asList<T>(v: unknown, key: 'sessions' | 'devices'): T[] | null {
  const o = v as Record<string, unknown> | null;
  return o && Array.isArray(o[key]) ? (o[key] as T[]) : null;
}

export { MESSAGES };
