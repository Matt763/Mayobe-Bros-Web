// The typed view of the preload's window.cms bridge (src/preload/index.ts).
import { writable } from 'svelte/store';
import type { AppState, CallResult, OtpInput, PhotoPick, SaveResult, ThemePref, UpdateState } from '../../shared/ipc';

export type Fail = Extract<CallResult, { ok: false }>;


export interface CmsBridge {
  /** `turn` is added here (below) and never by a screen: the turn of the website the page is showing. */
  call(name: string, params?: unknown, body?: unknown): Promise<CallResult>;
  deriveAndLogin(email: string, password: string): Promise<CallResult>;
  acceptInvite(email: string, code: string, password: string): Promise<CallResult>;
  submitCodes(otp: OtpInput): Promise<CallResult>;
  resendCode(): Promise<CallResult>;
  cancelSignIn(): Promise<void>;
  unlock(password: string, email?: string): Promise<CallResult>;
  changePassword(current: string, next: string, totp?: string, backup?: string): Promise<CallResult>;
  createPassword(identifier: string, temp: string, next: string): Promise<CallResult>;
  state(): Promise<AppState>;
  passkey(op: 'available' | 'begin' | 'poll' | 'cancel' | 'deviceOtp', arg?: string): Promise<CallResult>;
  on(event: 'app:signed-out' | 'app:account-off' | 'app:device-removed' | 'app:session-daily' | 'app:session-unlock' | 'app:locked' | 'app:comments-changed' | 'app:open-comments' | 'app:open-necta' | 'app:update-state' | 'app:ai-state', cb: () => void): () => void;
  /** The waiting-comment counts main keeps; `refresh` asks the server first. */
  commentCounts(refresh?: boolean): Promise<import('../../shared/ipc').CommentCounts>;
  subscriberCounts(op?: import('../../shared/ipc').SubscriberOp): Promise<import('../../shared/ipc').SubscriberCounts>;
  pickPhoto(): Promise<PhotoPick>;
  /** Video made in main with ffmpeg (src/main/video.ts). */
  video(op: 'tools' | 'pick' | 'status' | 'take' | 'cancel' | 'discard'): Promise<unknown>;
  video(op: 'start', arg: { height: 720 | 480; keepSound: boolean }): Promise<unknown>;
  /** The editor's AI tools, one job in main (src/main/ai.ts). The turn is added here, as for call(): a screen's own bridge
   * (siteCms) asks about the job of ITS website only. */
  ai(op: 'status' | 'cancel' | 'clear'): Promise<import('../../shared/ai').AiState>;
  ai(op: 'start', arg: import('../../shared/ai').AiStart): Promise<import('../../shared/ai').AiState>;
  ai(op: 'take'): Promise<import('../../shared/ai').AiTaken>;
  /** App updates (main/updater.ts). Every method answers the whole state; the event 'app:update-state' says it moved. */
  update: { state(): Promise<UpdateState>; check(): Promise<UpdateState>; download(): Promise<UpdateState>; install(): Promise<UpdateState>; later(): Promise<UpdateState> };
  /** The website the person works on (main holds the choice; lib/sites.ts checks the answers). */
  site: { current(): Promise<unknown>; load(): Promise<unknown>; choose(id: string): Promise<unknown> };
  saveText(suggestedName: string, text: string): Promise<SaveResult>;
  copyText(text: string, secret?: boolean): Promise<void>;
  /** Share app: opens WhatsApp, Telegram or the email app with the download link. Answers whether it opened. */
  shareLink(way: import('../../shared/ipc').ShareWay, link: string, expiresAt: number): Promise<boolean>;
  /** NECTA Results: opens a private preview in the browser (main checks the address). Answers whether it opened. */
  openPreview(url: string): Promise<boolean>;
  /** NECTA Results: the report for Claude onto the clipboard. */
  copyReport(text: string): Promise<void>;
  /** Main keeps the choice too, so the window and the splash wear it on the next launch's first frame. */
  setThemePref(pref: ThemePref): Promise<void>;
}

/** Whether the CMS server answered: 'unknown' until the first call, 'live' once any call got an answer (even a refusal),
 * 'offline' when the last call could not reach it. The top bar shows it (Live dot, Offline banner). */
export type Connection = 'unknown' | 'live' | 'offline';
export const connection = writable<Connection>('unknown');
const UNREACHABLE = new Set(['network', 'timeout', 'no_server']);

function note(r: CallResult): CallResult {
  if (r.ok || r.status > 0) connection.set('live');
  else if (UNREACHABLE.has(r.error)) connection.set('offline');
  return r;
}

type RawBridge = Omit<CmsBridge, 'call' | 'ai'> & {
  call(name: string, params?: unknown, body?: unknown, turn?: number): Promise<CallResult>;
  ai(op: string, arg?: unknown, turn?: number): Promise<unknown>;
};
const bridge = (window as unknown as { cms: RawBridge }).cms;

// Two websites, never mixed. Main gives a number with the website the page is shown (the "turn", lib/sites.ts SiteState) and
// every call carries it back. Main refuses a call for a website's own address that was made for another turn, and does not
// hand over an answer that arrives after the website changed (src/main/api.ts). So a screen of one website that is still
// running when the person changes to another can neither read nor write the other's posts, drafts, comments or figures.
// -1: not known (before the list of websites, and after a sign-out); nothing is sent then and main refuses such a call.
let turnNow = -1;
/** Set in ONE place: stores.ts, whenever the page is shown a website. */
export function setSiteTurn(turn: number): void {
  turnNow = Number.isSafeInteger(turn) && turn >= 0 ? turn : -1;
}
/** The answer main gives instead of another website's data (and for a call made for another turn). */
export const SITE_CHANGED = 'site_changed';

/** The bridge, with every server call's answer noted in `connection` and the turn added to every call. This one follows the
 * page: it is for what outlives a change of website (the shell, the sign-in, the shared post list). */
const aiWith = (turn: () => number) => ((op: string, arg?: unknown) => bridge.ai(op, arg, turn())) as CmsBridge['ai'];
export const cms: CmsBridge = { ...bridge, call: (name, params, body) => bridge.call(name, params, body, turnNow < 0 ? undefined : turnNow).then(note), ai: aiWith(() => turnNow) };

/** The bridge for ONE screen of a website (and for one run of a long job): every call it makes, now or LATER, carries the turn
 * of the website that was shown when it was made. A screen takes it once, as it is made (`const cms = siteCms()`); screens of
 * a website are made again whenever the website changes (Shell's key). So whatever of an old screen is still running after
 * the person changed website (an upload, a queued save, a timer) is refused by main: it cannot ask the other website for
 * anything, and it cannot write to it. test/siteBound.test.ts keeps every screen of a website on this one. */
export function siteCms(): CmsBridge {
  const mine = turnNow;
  return { ...cms, call: (name, params, body) => bridge.call(name, params, body, mine < 0 ? undefined : mine).then(note), ai: aiWith(() => mine) };
}

/** Calls the bridge; an argument the main process refuses (it throws) becomes an ordinary failed answer. */
export async function safe(p: () => Promise<CallResult>): Promise<CallResult> {
  try {
    return await p();
  } catch {
    return { ok: false, status: 0, error: 'bad_arguments' };
  }
}
