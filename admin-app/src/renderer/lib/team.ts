// Pure rules and wording for the Team, Activity and Account screens (no DOM, so the unit tests run in Node).
import type { CallResult } from '../../shared/ipc';
import { MESSAGES, generalMessage } from './forms';

type Fail = Extract<CallResult, { ok: false }>;

export type Member = {
  id: number;
  email: string;
  name: string;
  role: 'owner' | 'admin' | 'publisher' | string;
  active: boolean;
  setupDone: boolean;
  lastSeen: number | null;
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
  codeOnce: 'Send this code privately. It works for 7 days.',
  verifyAddress: 'Verify this address in Cloudflare (Email Routing > Destination addresses) before they sign in.',
  copied: 'Copied.',
  notCopied: 'The code could not be copied. Select it and copy it by hand.',
  userExists: 'That email already has an account.',
  catalog: 'The site\'s author list cannot be read. Try again.',
  inactive: 'Switch the account on first.',
  gone: 'That was already removed or ended.',
  forbidden: 'Only the owner can change that.',
  emailRequired: 'Email is required.',
  nameRequired: 'Name needs 2 to 60 characters.',
  invited: 'Invite made.',
  roleSaved: 'Role saved. Their sessions ended.',
  switchedOff: 'Account switched off. Their sessions ended.',
  switchedOn: 'Account switched on.',
  resetDone: 'Account reset. Give them the new code.',
  sessionsEnded: 'Every session ended.',
  deviceRemoved: 'Computer removed.',
  sessionEnded: 'Session ended.',
  passwordChanged: 'Password changed. Your other sessions ended.',
  wrongPasswordOrCode: 'Password or code is wrong.',
  filtersNote: 'Filters apply to the entries loaded so far.',
  noEntries: 'No entries match.',
  loadFailed: 'The list could not be loaded.',
} as const;

const ACTIONS: Record<string, string> = {
  'auth.login': 'Signed in',
  'auth.logout': 'Signed out',
  'auth.login_failed': 'Sign-in refused',
  'auth.locked': 'Sign-in locked for a while',
  'auth.password_changed': 'Changed their password',
  'invite.accepted': 'Accepted an invite',
  'team.invite': 'Invited a person',
  'team.role': 'Changed a role',
  'team.active': 'Switched an account on or off',
  'team.reset': 'Reset an account',
  'team.sessions_end': 'Ended every session of a person',
  'device.new': 'Signed in on a new computer',
  'device.remove': 'Removed a computer',
  'totp.on': 'Turned on phone codes',
  'recovery.made': 'Made recovery codes',
  'recovery.acked': 'Saved recovery codes',
  'recovery.regenerate': 'Made new recovery codes',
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

/** "user:5" as the person's name when the team list knows them; anything else as it is. */
export function targetName(target: string | null, team: Member[]): string {
  if (!target) return '';
  const m = /^user:(\d+)$/.exec(target);
  const who = m ? team.find((u) => u.id === Number(m[1])) : undefined;
  return who ? who.name : target;
}

/** A detail object as one line of plain text (shown as text, never as HTML). */
export function detailText(d: Record<string, unknown>): string {
  return Object.entries(d ?? {})
    .map(([k, v]) => `${k}: ${typeof v === 'boolean' ? (v ? 'yes' : 'no') : v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(', ');
}

/** A time as the reader's local date and time; null is "Never". */
export function when(t: number | null | undefined): string {
  if (t == null) return 'Never';
  return new Date(t).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function inviteMessage(r: Fail): { fields: Record<string, string> } | { form: string } {
  if (r.status === 409 && r.error === 'user_exists') return { fields: { email: TEAM_TEXT.userExists } };
  if (r.status === 422 && r.fields) return { fields: r.fields };
  if (r.error === 'catalog_unavailable') return { form: TEAM_TEXT.catalog };
  return { form: generalMessage(r) };
}

export function teamMessage(r: Fail): string {
  if (r.status === 409 && r.error === 'inactive') return TEAM_TEXT.inactive;
  if (r.status === 404) return TEAM_TEXT.gone;
  if (r.status === 403 && r.error === 'forbidden') return TEAM_TEXT.forbidden;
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
