// The typed view of the preload's window.cms bridge (src/preload/index.ts).
import { writable } from 'svelte/store';
import type { AppState, CallResult, CodeInput, PhotoPick, PickResult, SaveResult } from '../../shared/ipc';

export type Fail = Extract<CallResult, { ok: false }>;

/** How the code step opens (screens/CodeStep.svelte). */
export type CodeStart =
  | { mode: 'codes'; need: { totp: boolean; email: boolean }; resendIn: number }
  | { mode: 'fallback' }
  | { mode: 'wait'; retryAfter: number };

export interface CmsBridge {
  call(name: string, params?: unknown, body?: unknown): Promise<CallResult>;
  deriveAndLogin(email: string, password: string): Promise<CallResult>;
  acceptInvite(email: string, code: string, password: string): Promise<CallResult>;
  submitCodes(codes: CodeInput): Promise<CallResult>;
  resendCode(): Promise<CallResult>;
  cancelSignIn(): Promise<void>;
  unlock(password: string): Promise<CallResult>;
  changePassword(current: string, next: string, totp?: string, recovery?: string): Promise<CallResult>;
  state(): Promise<AppState>;
  on(event: 'app:signed-out' | 'app:account-off' | 'app:device-removed' | 'app:locked', cb: () => void): () => void;
  pickImage(): Promise<PickResult>;
  pickPhoto(): Promise<PhotoPick>;
  saveText(suggestedName: string, text: string): Promise<SaveResult>;
  copyText(text: string): Promise<void>;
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

const bridge = (window as unknown as { cms: CmsBridge }).cms;
/** The bridge, with every server call's answer noted in `connection`. */
export const cms: CmsBridge = { ...bridge, call: (name, params, body) => bridge.call(name, params, body).then(note) };

/** Calls the bridge; an argument the main process refuses (it throws) becomes an ordinary failed answer. */
export async function safe(p: () => Promise<CallResult>): Promise<CallResult> {
  try {
    return await p();
  } catch {
    return { ok: false, status: 0, error: 'bad_arguments' };
  }
}
