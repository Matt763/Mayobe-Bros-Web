// Settings, the pure parts (no DOM, so the unit tests run in Node): reading the server's answer, the sections and groups on the
// screen (AI tools, Email, Statistics, Readers, Kept on the server), the status words, the step-up clock and the sentence for each
// refusal. A key's value is never in any of these: the
// server sends only the name, whether it is set, where it comes from, the last 4 characters of a token, who changed it and when,
// and the parser here copies only those fields (a stray one is dropped).
import type { CallResult } from '../../shared/ipc';
import { VAULT_SECRETS, VAULT_PLAIN, plainChoices, type SecretName, type PlainName } from '../../shared/vault';
import { CAPS } from '../../shared/caps';
import { MESSAGES, generalMessage, waitText } from './forms';
import { OTP_TEXT } from './otp';
import { rateLimitedText } from './serverErrors';
import { plainText } from './format';

type Fail = Extract<CallResult, { ok: false }>;

export type Source = 'vault' | 'cloudflare' | 'none';

/** What the dialog is for, and what it is about. */
export type Action = 'change' | 'remove' | 'restore';
export type Target = { kind: 'secret'; name: SecretName } | { kind: 'plain'; name: PlainName };

export interface SecretRow {
  name: SecretName;
  set: boolean;
  source: Source;
  /** The last 4 characters of a single-line token; empty for a key file or anything else. */
  hint: string;
  updatedBy: string | null;
  updatedAt: number | null;
  canRestore: boolean;
  forced: boolean;
  /** The saved value cannot be opened (the server's own key changed): set it again. */
  unreadable: boolean;
}
export interface PlainRow {
  name: PlainName;
  set: boolean;
  source: Source;
  value: string;
  /** What the server uses when nothing is saved (the AI settings have one); empty for a setting without a default. */
  default: string;
  updatedBy: string | null;
  updatedAt: number | null;
}
export interface Connections {
  secrets: SecretRow[];
  settings: PlainRow[];
  kept: string[];
  /** Until when a fresh authenticator OTP lets this session change things (server time, milliseconds), or null. */
  stepUp: { until: number } | null;
  maxLen: Record<string, number>;
  /** False when the server could not read what is saved in the app: what the rows show then comes from the server's own settings. */
  vaultReadable: boolean;
}

export const CONN_TEXT = {
  loadFailed: 'The connections could not be read. Try again.',
  vaultUnreadable: 'The keys saved in the app could not be read just now. The rows show what the server has of its own, and it is using those. Try again in a minute.',
  refusedFinal: 'A key that the service refused is not saved. Change the value and try again.',
  clipboard: 'The key may still be in your clipboard. Copy something else to clear it.',
  generic: 'Something went wrong on the server. Try again.',
  testFailed: 'The key did not pass its test.',
  totpOff: 'Turn on the authenticator in Account & Security first.',
  ownerOnly: 'Only the owner can change connections.',
  keptOnServer: 'This one stays on the server and cannot be changed here.',
  unknownName: 'That is not one of the connections managed here.',
  noFailedTest: 'Test the key first. Saving without a passing test is offered only right after a test fails.',
  notSet: 'Nothing is saved in the app for this one.',
  noPrevious: 'There is no earlier value to put back.',
  previousUnreadable: 'The earlier value cannot be opened, so it cannot be put back.',
  changed: 'This changed while you were working. Look at it again.',
  valueRequired: 'Enter the value first.',
  valueSpaces: 'There is a space or a line break in it. Paste it again.',
  valueCharacters: 'It has characters that this kind of value never has. Paste it again.',
  valueShort: 'That is too short.',
  valueLong: 'That is too long.',
  notKeyFile: 'That is not a Google service account key file.',
  badSetting: 'That is not a valid value for this setting.',
  badModel: 'A model name has only small letters, digits, dots and hyphens.',
  aiLead: 'A saved key switches its tools on. Keys are made in the Claude Console, on the OpenAI platform and in Google AI Studio.',
  keptLead: 'These cannot be seen or changed from the app. Change them in Cloudflare, with the steps in the server’s README.',
  fileType: 'Choose a .json file.',
  fileSize: 'That file is too large to be a key file.',
  fileEmpty: 'That file is empty.',
  fileRead: 'The file could not be read.',
} as const;

/** One card of a section: what its rows are for, and which names belong together. */
export interface Group {
  id: string;
  title: string;
  text: string;
  secrets: SecretName[];
  settings: PlainName[];
  /** An AI service: the key that switches it on. Its card says On or Not set up, and shows Test next to the key. */
  provider?: SecretName;
  /** One more short line under the card's words. */
  tip?: string;
}
/** One section of Settings (a tab). The last one, "Kept on the server", has no groups: it is the read-only list. */
export interface Section {
  id: 'ai' | 'email' | 'stats' | 'readers' | 'kept';
  title: string;
  /** One line under the tabs; empty for most. */
  lead: string;
  groups: Group[];
}
export const SECTIONS: readonly Section[] = Object.freeze([
  {
    id: 'ai',
    title: 'AI tools',
    lead: CONN_TEXT.aiLead,
    groups: [
      { id: 'claude', title: 'Claude', text: 'Main writer', secrets: ['ANTHROPIC_API_KEY'], settings: ['AI_CLAUDE_MODEL'], provider: 'ANTHROPIC_API_KEY', tip: 'A Max, Ultra or Team plan includes API credits you can claim on claude.ai.' },
      { id: 'openai', title: 'OpenAI', text: 'Second writer, used when Claude cannot answer', secrets: ['OPENAI_API_KEY'], settings: ['AI_OPENAI_MODEL'], provider: 'OPENAI_API_KEY' },
      { id: 'gemini', title: 'Gemini', text: 'Pictures', secrets: ['GEMINI_API_KEY'], settings: ['AI_IMAGE_MODEL'], provider: 'GEMINI_API_KEY' },
      { id: 'access', title: 'Access', text: '', secrets: [], settings: ['AI_ACCESS'] },
    ],
  },
  {
    id: 'email',
    title: 'Email',
    lead: '',
    groups: [{ id: 'email', title: 'Email', text: 'Sign-in one-time passwords (OTPs), alerts and notices', secrets: ['RESEND_API_KEY'], settings: ['MAIL_FROM'] }],
  },
  {
    id: 'stats',
    title: 'Statistics',
    lead: '',
    groups: [
      { id: 'cloudflare', title: 'Cloudflare', text: 'Visit and page speed numbers for the Stats screens', secrets: ['CF_API_TOKEN'], settings: ['CF_ACCOUNT_ID', 'CWA_SITE_TAG'] },
      {
        id: 'google',
        title: 'Google Search Console',
        text: 'Search results data. Use the key file, or all three sign-in values',
        secrets: ['GOOGLE_SA_KEY', 'GOOGLE_GSC_CLIENT', 'GOOGLE_GSC_SECRET', 'GOOGLE_GSC_REFRESH'],
        settings: ['GSC_PROPERTY'],
      },
    ],
  },
  {
    id: 'readers',
    title: 'Readers',
    lead: '',
    groups: [
      { id: 'comments', title: 'Comments and reads server', text: 'Comment and read counts for the Stats screens', secrets: ['ENGAGE_ADMIN_TOKEN'], settings: [] },
      { id: 'redlist', title: 'IUCN Red List', text: 'Wildlife Universe: the Red List check in the editor', secrets: ['IUCN_API_TOKEN'], settings: [] },
    ],
  },
  { id: 'kept', title: 'Kept on the server', lead: CONN_TEXT.keptLead, groups: [] },
]);
export type SectionId = Section['id'];
/** Every card, in the order of the sections. */
export const GROUPS: readonly Group[] = Object.freeze(SECTIONS.flatMap((s) => s.groups));
export const sectionOf = (id: unknown): Section => SECTIONS.find((s) => s.id === id) ?? SECTIONS[0];

export const LABEL: Readonly<Record<SecretName | PlainName, string>> = Object.freeze({
  RESEND_API_KEY: 'Resend key',
  CF_API_TOKEN: 'Cloudflare token',
  ENGAGE_ADMIN_TOKEN: 'Comments server token',
  GOOGLE_SA_KEY: 'Google key file',
  GOOGLE_GSC_CLIENT: 'Google client',
  GOOGLE_GSC_SECRET: 'Google secret',
  GOOGLE_GSC_REFRESH: 'Google refresh token',
  ANTHROPIC_API_KEY: 'Claude key (Anthropic)',
  OPENAI_API_KEY: 'OpenAI key',
  GEMINI_API_KEY: 'Gemini key (Google)',
  IUCN_API_TOKEN: 'IUCN Red List key',
  CF_ACCOUNT_ID: 'Cloudflare account',
  CWA_SITE_TAG: 'Web Analytics site tag',
  GSC_PROPERTY: 'Search Console property',
  MAIL_FROM: 'Email sender',
  AI_CLAUDE_MODEL: 'Claude model',
  AI_OPENAI_MODEL: 'OpenAI model',
  AI_IMAGE_MODEL: 'Gemini picture model',
  AI_ACCESS: 'Who can use the AI tools',
});
/** The name inside a sentence ("Change who can use the AI tools"); the label itself for the others. */
export const labelIn = (n: SecretName | PlainName): string => (n === 'AI_ACCESS' ? 'who can use the AI tools' : LABEL[n]);

/** One short line under a name: what it is. */
export const HELP: Readonly<Record<SecretName | PlainName, string>> = Object.freeze({
  RESEND_API_KEY: 'Sends the emails. A key that may only send is enough.',
  CF_API_TOKEN: 'Needs the permission Account Analytics: Read.',
  ENGAGE_ADMIN_TOKEN: 'The admin token of the comments and reads server.',
  GOOGLE_SA_KEY: 'The key file of a Google service account.',
  GOOGLE_GSC_CLIENT: 'The client of the Google sign-in.',
  GOOGLE_GSC_SECRET: 'The secret of the Google sign-in.',
  GOOGLE_GSC_REFRESH: 'The refresh token of the Google sign-in.',
  ANTHROPIC_API_KEY: 'Made in the Claude Console.',
  OPENAI_API_KEY: 'Made on the OpenAI platform.',
  GEMINI_API_KEY: 'Made in Google AI Studio.',
  IUCN_API_TOKEN: 'The key of the IUCN Red List API.',
  CF_ACCOUNT_ID: 'The account the statistics are read from.',
  CWA_SITE_TAG: 'The site tag of Cloudflare Web Analytics.',
  GSC_PROPERTY: 'The site as Search Console names it.',
  MAIL_FROM: 'Who the emails come from, for example Name <address>.',
  AI_CLAUDE_MODEL: 'The model Claude writes with.',
  AI_OPENAI_MODEL: 'The model name as OpenAI writes it.',
  AI_IMAGE_MODEL: 'The model name as Google writes it.',
  AI_ACCESS: 'The server refuses everyone else.',
});

/** The plain name of each answer of a setting that is a choice. */
export const CHOICE_LABEL: Readonly<Record<string, string>> = Object.freeze({
  'claude-opus-5-6': 'Opus 5.6 (best writing)',
  'claude-sonnet-5-6': 'Sonnet 5.6 (faster, cheaper)',
  'claude-haiku-5-5': 'Haiku 5.5 (fastest, cheapest)',
  'claude-fable-5-2': 'Fable 5.2 (most capable, costs most)',
  owner: 'Only me',
  admins: 'Me and admins',
  team: 'Everyone who writes',
});
/** The answers of a setting that is a choice (value and plain name), or null for free text. */
export function choicesOf(name: PlainName): { value: string; label: string }[] | null {
  const c = plainChoices(name);
  return c ? c.map((value) => ({ value, label: CHOICE_LABEL[value] ?? value })) : null;
}
/** The value a plain setting is using: the saved one or the server's own, else its default; empty when there is none. */
export const inUse = (r: { set: boolean; value: string; default: string }): string => (r.set ? r.value : r.default);
/** A value as the screen writes it: the plain name of a choice, the value itself otherwise. */
export const valueText = (name: PlainName, value: string): string => (plainChoices(name) && CHOICE_LABEL[value]) || value;

export const KEPT_LABEL: Readonly<Record<string, string>> = Object.freeze({
  PEPPER: 'Sign-in secret',
  TOTP_KEY: 'Authenticator key',
  GH_APP_ID: 'GitHub App ID',
  GH_APP_KEY: 'GitHub App private key',
  GH_INSTALLATION_ID: 'GitHub App installation',
});

// --- reading the answer ---

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const source = (v: unknown): Source => (v === 'vault' || v === 'cloudflare' ? v : 'none');
const nameOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? plainText(v).slice(0, 80) || null : null);
const stamp = (v: unknown): number | null => (isNum(v) && v > 0 ? v : null);
const HINT = /^[\x21-\x7e]{1,4}$/;

function secretRow(name: SecretName, o: Record<string, unknown>): SecretRow {
  const src = source(o.source);
  const set = src !== 'none' && o.set === true;
  return {
    name,
    set,
    source: set ? src : 'none',
    hint: set && typeof o.hint === 'string' && HINT.test(o.hint) ? o.hint : '',
    updatedBy: nameOrNull(o.updatedBy),
    updatedAt: stamp(o.updatedAt),
    canRestore: o.canRestore === true,
    forced: o.forced === true,
    unreadable: o.unreadable === true,
  };
}
function plainRow(name: PlainName, o: Record<string, unknown>): PlainRow {
  const src = source(o.source);
  const set = src !== 'none' && o.set === true;
  return {
    name,
    set,
    source: set ? src : 'none',
    value: set && typeof o.value === 'string' ? plainText(o.value).slice(0, CAPS.plainValue) : '',
    default: typeof o.default === 'string' ? plainText(o.default).slice(0, CAPS.plainValue) : '',
    updatedBy: nameOrNull(o.updatedBy),
    updatedAt: stamp(o.updatedAt),
  };
}

function ordered<N extends string, R>(list: unknown, names: readonly N[], make: (n: N, o: Record<string, unknown>) => R): R[] | null {
  if (!Array.isArray(list)) return null;
  const seen = new Map<string, Record<string, unknown>>();
  for (const e of list) {
    if (!isObj(e) || typeof e.name !== 'string' || !(names as readonly string[]).includes(e.name)) continue; // a name this app does not know
    if (seen.has(e.name)) return null; // a repeat is a broken answer
    seen.set(e.name, e);
  }
  if (seen.size !== names.length) return null;
  return names.map((n) => make(n, seen.get(n)!));
}

/** The server's answer as the screen needs it, or null when it is not that (a missing name, a repeat, the wrong shape). */
export function asConnections(v: unknown): Connections | null {
  if (!isObj(v)) return null;
  const secrets = ordered(v.secrets, VAULT_SECRETS, secretRow);
  const settings = ordered(v.settings, VAULT_PLAIN, plainRow);
  if (!secrets || !settings) return null;
  const kept = Array.isArray(v.kept) ? v.kept.filter((k): k is string => typeof k === 'string' && /^[A-Z0-9_]{1,40}$/.test(k)) : [];
  const stepUp = isObj(v.stepUp) && isNum(v.stepUp.until) ? { until: v.stepUp.until } : null;
  const maxLen: Record<string, number> = {};
  if (isObj(v.maxLen)) for (const [k, n] of Object.entries(v.maxLen)) if (isNum(n) && n > 0 && n <= CAPS.secretValue) maxLen[k] = n;
  return { secrets, settings, kept, stepUp, maxLen, vaultReadable: v.vaultReadable !== false };
}

// --- what is shown ---

export type Tone = 'ok' | 'attention' | 'none';
/** The one status word of a key: Connected, Not set, or Needs attention (a saved value that cannot be opened, or one that was
 * saved without a passing test). Where the value comes from is `sourceText`, never part of the word. */
export function statusOf(r: { source: Source; set: boolean; unreadable?: boolean; forced?: boolean }): { text: string; tone: Tone } {
  if (r.unreadable || (r.set && r.forced)) return { text: 'Needs attention', tone: 'attention' };
  if (r.set) return { text: 'Connected', tone: 'ok' };
  return { text: 'Not set', tone: 'none' };
}

/** An AI service at a glance: On (its key is saved), Not set up, or Needs attention. Its tools work only when it is On. */
export function providerState(r: { source: Source; set: boolean; unreadable?: boolean; forced?: boolean }): { text: string; tone: Tone } {
  const st = statusOf(r);
  return { tone: st.tone, text: st.tone === 'ok' ? 'On' : st.tone === 'attention' ? st.text : 'Not set up' };
}

/** Where the value in use comes from, in words; empty when nothing is set. */
export function sourceText(r: { source: Source; set: boolean }): string {
  if (r.set && r.source === 'vault') return 'Set in the app';
  if (r.set && r.source === 'cloudflare') return 'Set on the server';
  return '';
}

export const hintText = (hint: string): string => (hint ? `Ends in ${hint}` : '');
/** The same for a plain setting, where a setting with a default that nobody changed says so. */
export const plainSource = (r: { source: Source; set: boolean; default: string }): string => sourceText(r) || (r.default ? 'Default' : '');

const whenText = (t: number) => new Date(t).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
/** "Changed by Name on Dec 9, 2026, 09:30"; empty for a value that comes from the server's own settings. */
export function changedText(r: { source: Source; updatedBy: string | null; updatedAt: number | null }): string {
  if (r.source !== 'vault' || r.updatedAt == null) return '';
  return r.updatedBy ? `Changed by ${r.updatedBy} on ${whenText(r.updatedAt)}` : `Changed on ${whenText(r.updatedAt)}`;
}

/** What is left of the step-up (a fresh authenticator OTP is good for 5 minutes), or null when it is over or there is none. */
export function stepUpLeft(s: { until: number } | null, now: number): { ms: number; text: string } | null {
  if (!s || !isNum(s.until)) return null;
  const ms = s.until - now;
  if (ms <= 0) return null;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return { ms, text: 'Less than a minute left.' };
  return { ms, text: minutes === 1 ? 'About 1 minute left.' : `About ${minutes} minutes left.` };
}

// --- refusals ---

export type Outcome =
  | { kind: 'step_up' }
  | { kind: 'failed_test'; message: string; part: string; canSaveAnyway: boolean }
  | { kind: 'error'; text: string; field?: boolean };

const VALUE_TEXT: Readonly<Record<string, string>> = Object.freeze({
  value_required: CONN_TEXT.valueRequired,
  bad_value: CONN_TEXT.valueRequired,
  value_spaces: CONN_TEXT.valueSpaces,
  value_characters: CONN_TEXT.valueCharacters,
  value_short: CONN_TEXT.valueShort,
  value_long: CONN_TEXT.valueLong,
  not_key_file: CONN_TEXT.notKeyFile,
  bad_setting: CONN_TEXT.badSetting,
});

const clean = (s: unknown): string => plainText(String(s ?? '')).slice(0, 300);

/** What a refused call means for the dialog: ask for the OTP again, show a failed test, or one plain sentence. Only fixed text
 * and the server's own plain message are used; the value that was sent is never part of any of them. */
export function outcomeOf(r: Fail): Outcome {
  if (r.status === 403 && r.error === 'step_up_required') return { kind: 'step_up' };
  if (r.status === 422 && r.error === 'test_failed') {
    const message = clean(r.message);
    return { kind: 'failed_test', message: message || CONN_TEXT.testFailed, part: clean(r.part).slice(0, 40), canSaveAnyway: r.canSaveAnyway === true };
  }
  if (r.status === 401 && r.error === 'totp_wrong') return { kind: 'error', text: OTP_TEXT.totpWrong };
  if (r.status === 401 && r.error === 'totp_used') return { kind: 'error', text: OTP_TEXT.totpUsed };
  if (r.status === 403 && r.error === 'account_locked') return { kind: 'error', text: OTP_TEXT.accountLocked };
  if (r.status === 409 && r.error === 'totp_off') return { kind: 'error', text: CONN_TEXT.totpOff };
  if (r.status === 429) return { kind: 'error', text: r.error === 'rate_limited' ? rateLimitedText(r.retryAfter) : waitText(r.retryAfter) };
  if (Object.prototype.hasOwnProperty.call(VALUE_TEXT, r.error)) return { kind: 'error', text: VALUE_TEXT[r.error], field: true };
  switch (r.error) {
    case 'kept_on_server': return { kind: 'error', text: CONN_TEXT.keptOnServer };
    case 'unknown_name': return { kind: 'error', text: CONN_TEXT.unknownName };
    case 'no_failed_test': return { kind: 'error', text: CONN_TEXT.noFailedTest };
    case 'not_set': return { kind: 'error', text: CONN_TEXT.notSet };
    case 'no_previous': return { kind: 'error', text: CONN_TEXT.noPrevious };
    case 'previous_unreadable': return { kind: 'error', text: CONN_TEXT.previousUnreadable };
    case 'changed': return { kind: 'error', text: CONN_TEXT.changed };
    case 'forbidden': return { kind: 'error', text: CONN_TEXT.ownerOnly };
    default: break;
  }
  if (r.status === 403) return { kind: 'error', text: CONN_TEXT.ownerOnly };
  const g = generalMessage(r);
  return { kind: 'error', text: g === MESSAGES.server ? CONN_TEXT.generic : g };
}

// --- a test's result ---

export type TestView = { kind: 'passed' | 'pending' | 'failed'; lines: string[] };
/** The server's test result as lines of text, or null when it is not one. */
export function describeTest(t: unknown): TestView | null {
  if (!isObj(t) || typeof t.passed !== 'boolean') return null;
  if (!t.passed) {
    const m = clean(t.message);
    return { kind: 'failed', lines: [m || CONN_TEXT.testFailed] };
  }
  if (typeof t.pending === 'string' && t.pending) return { kind: 'pending', lines: [clean(t.pending)] };
  const lines = Array.isArray(t.checked) ? t.checked.filter((x): x is string => typeof x === 'string').map(clean).filter(Boolean).slice(0, 6) : [];
  return { kind: 'passed', lines };
}

// --- the key file ---

/** A key file (Google) is a small .json file: refused by name, size or emptiness before it is read. */
export function fileProblem(f: { name: string; size: number }): string | null {
  if (!/\.json$/i.test(f.name)) return CONN_TEXT.fileType;
  if (!(f.size > 0)) return CONN_TEXT.fileEmpty;
  if (f.size > CAPS.secretValue) return CONN_TEXT.fileSize;
  return null;
}
