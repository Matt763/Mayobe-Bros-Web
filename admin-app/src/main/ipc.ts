// IPC between the renderer and main. Every handler first checks that the sender is the app's own top frame (the built
// renderer file, or the checked dev server address), then checks its arguments with zod. Only type imports from
// 'electron', so the tests run in plain Node.
import type { BrowserWindow, Dialog, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { open } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CHANNELS, type AppState, type CallResult, type PickResult } from '../shared/ipc';

export const MAX_PICK = 300 * 1024;

type FrameLike = { url: string; parent: unknown } | null | undefined;
type EventLike = { senderFrame?: FrameLike };

/** A check that an IPC event comes from the app's own top frame. */
export function senderCheck({ rendererFile, devUrl }: { rendererFile: string; devUrl: string | null }) {
  const ownFile = pathToFileURL(rendererFile).href;
  const devOrigin = devUrl ? new URL(devUrl).origin : null;
  return (event: EventLike): boolean => {
    const f = event?.senderFrame;
    if (!f || f.parent != null || typeof f.url !== 'string') return false;
    let u: URL;
    try {
      u = new URL(f.url);
    } catch {
      return false;
    }
    if (devOrigin) return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === devOrigin;
    return u.protocol === 'file:' && `${u.protocol}//${u.host}${u.pathname}` === ownFile;
  };
}

export interface IpcApi {
  call(name: never, params?: unknown, body?: unknown): Promise<CallResult>;
  login(email: unknown, password: unknown, totp?: unknown, recovery?: unknown): Promise<CallResult>;
  acceptInvite(email: unknown, code: unknown, password: unknown): Promise<CallResult>;
  unlock(password: unknown): Promise<CallResult>;
  changePassword(current: unknown, next: unknown, totp?: unknown, recovery?: unknown): Promise<CallResult>;
  state(): AppState;
}

type Handler = (event: IpcMainInvokeEvent | EventLike, ...args: unknown[]) => unknown;

export interface IpcDeps {
  ipcMain: { handle(channel: string, fn: Handler): void };
  api: IpcApi;
  pickImage: (event: IpcMainInvokeEvent | EventLike) => Promise<PickResult>;
  isTrusted: (event: EventLike) => boolean;
}

const s = (max: number) => z.string().max(max);
const opt = (max: number) => z.string().max(max).optional().nullable().transform((v) => v ?? undefined);
const ARGS = {
  call: z.tuple([s(64), z.unknown().optional(), z.unknown().optional()]),
  login: z.tuple([s(254), s(1024), opt(32), opt(32)]),
  accept: z.tuple([s(254), s(64), s(1024)]),
  unlock: z.tuple([s(1024)]),
  password: z.tuple([s(1024), s(1024), opt(32), opt(32)]),
  pickImage: z.tuple([]),
  state: z.tuple([]),
};

function args<T>(schema: z.ZodType<T>, a: unknown[]): T {
  const r = schema.safeParse(a);
  if (!r.success) throw new Error('bad_arguments');
  return r.data;
}

export function registerIpc({ ipcMain, api, pickImage, isTrusted }: IpcDeps): void {
  const guard = (fn: (event: IpcMainInvokeEvent | EventLike, a: unknown[]) => unknown): Handler => (event, ...a) => {
    if (!isTrusted(event as EventLike)) throw new Error('forbidden');
    return fn(event, a);
  };
  ipcMain.handle(CHANNELS.call, guard((_e, a) => {
    const [name, params, body] = args(ARGS.call, a);
    return api.call(name as never, params, body);
  }));
  ipcMain.handle(CHANNELS.login, guard((_e, a) => {
    const [email, pw, totp, recovery] = args(ARGS.login, a);
    return api.login(email, pw, totp, recovery);
  }));
  ipcMain.handle(CHANNELS.accept, guard((_e, a) => {
    const [email, code, pw] = args(ARGS.accept, a);
    return api.acceptInvite(email, code, pw);
  }));
  ipcMain.handle(CHANNELS.unlock, guard((_e, a) => {
    const [pw] = args(ARGS.unlock, a);
    return api.unlock(pw);
  }));
  ipcMain.handle(CHANNELS.password, guard((_e, a) => {
    const [cur, next, totp, recovery] = args(ARGS.password, a);
    return api.changePassword(cur, next, totp, recovery);
  }));
  ipcMain.handle(CHANNELS.state, guard((_e, a) => {
    args(ARGS.state, a);
    const { signedIn, locked, canRemember } = api.state();
    return { signedIn, locked, canRemember };
  }));
  ipcMain.handle(CHANNELS.pickImage, guard((e, a) => {
    args(ARGS.pickImage, a);
    return pickImage(e);
  }));
}

const isWebp = (b: Uint8Array) =>
  b.length >= 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP';

/** Asks for one .webp file and reads it (at most MAX_PICK bytes). Null when the reader cancels. */
export type DialogLike = { showOpenDialog: Dialog['showOpenDialog'] } | { showOpenDialog: (...a: never[]) => Promise<{ canceled: boolean; filePaths: string[] }> };

export async function pickWebp(dialog: DialogLike, win: BrowserWindow | undefined): Promise<PickResult> {
  const options = { title: 'Choose a picture', properties: ['openFile' as const], filters: [{ name: 'WebP pictures', extensions: ['webp'] }] };
  const show = dialog.showOpenDialog as (...a: unknown[]) => Promise<{ canceled: boolean; filePaths: string[] }>;
  const res = await (win ? show(win, options) : show(options));
  if (res.canceled || res.filePaths.length !== 1) return null;
  const path = res.filePaths[0];
  if (extname(path).toLowerCase() !== '.webp') return { error: 'not_webp' };
  const fh = await open(path, 'r');
  try {
    const st = await fh.stat();
    if (!st.isFile()) return { error: 'not_webp' };
    if (st.size > MAX_PICK) return { error: 'too_big' };
    const buf = Buffer.alloc(MAX_PICK + 1);
    let size = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, size, buf.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
      if (size > MAX_PICK) return { error: 'too_big' }; // grew while reading
    }
    const bytes = new Uint8Array(buf.subarray(0, size));
    if (!isWebp(bytes)) return { error: 'not_webp' };
    return { name: basename(path), bytes };
  } finally {
    await fh.close();
  }
}
