// IPC between the renderer and main. Every handler first checks that the sender is the app's own top frame (the built
// renderer file, or the checked dev server address), then checks its arguments with zod. Only type imports from
// 'electron', so the tests run in plain Node.
import type { BrowserWindow, Dialog, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { open, rename, unlink, type FileHandle } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { basename, dirname, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CHANNELS, type AppState, type CallResult, type PickResult, type PhotoPick, type PhotoType, type SaveResult } from '../shared/ipc';

export const MAX_PICK = 300 * 1024;
export const MAX_PHOTO_PICK = 10 * 1024 * 1024;
/** A picked photo may be at most this many pixels a side and in all (a small file can claim a huge picture). */
export const MAX_PHOTO_SIDE = 8000;
export const MAX_PHOTO_PIXELS = 40_000_000;
export const MAX_SAVE_TEXT = 4096;
/** The most the renderer may put on the clipboard at once (an invite code is 10 characters). */
export const MAX_COPY_TEXT = 200;
export const DEFAULT_TEXT_NAME = 'mayobe-backup-otps.txt';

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
  login(email: unknown, password: unknown): Promise<CallResult>;
  acceptInvite(email: unknown, code: unknown, password: unknown): Promise<CallResult>;
  submitCodes(codes: unknown): Promise<CallResult>;
  resendCode(): Promise<CallResult>;
  cancelSignIn(): void;
  unlock(password: unknown, email?: unknown): Promise<CallResult>;
  changePassword(current: unknown, next: unknown, totp?: unknown, backup?: unknown): Promise<CallResult>;
  state(): AppState;
}

type Handler = (event: IpcMainInvokeEvent | EventLike, ...args: unknown[]) => unknown;

export interface IpcDeps {
  ipcMain: { handle(channel: string, fn: Handler): void };
  api: IpcApi;
  pickImage: (event: IpcMainInvokeEvent | EventLike) => Promise<PickResult>;
  pickPhoto: (event: IpcMainInvokeEvent | EventLike) => Promise<PhotoPick>;
  saveText: (event: IpcMainInvokeEvent | EventLike, name: string, text: string) => Promise<SaveResult>;
  /** Puts text on the system clipboard (the sandboxed renderer has no clipboard access of its own). */
  copyText: (text: string) => void;
  isTrusted: (event: EventLike) => boolean;
}

const s = (max: number) => z.string().max(max);
const opt = (max: number) => z.string().max(max).optional().nullable().transform((v) => v ?? undefined);
const ARGS = {
  call: z.tuple([s(64), z.unknown().optional(), z.unknown().optional()]),
  login: z.tuple([s(254), s(1024)]),
  accept: z.tuple([s(254), s(64), s(1024)]),
  codes: z.tuple([z.strictObject({ emailOtp: s(16).optional(), totp: s(16).optional(), backup: s(32).optional() })]),
  resend: z.tuple([]),
  cancelSignIn: z.tuple([]),
  unlock: z.union([z.tuple([s(1024)]), z.tuple([s(1024), opt(254)])]),
  password: z.tuple([s(1024), s(1024), opt(32), opt(32)]),
  pickImage: z.tuple([]),
  pickPhoto: z.tuple([]),
  saveText: z.tuple([s(100), z.string().refine((t) => Buffer.byteLength(t, 'utf8') <= MAX_SAVE_TEXT, 'too long')]),
  copyText: z.tuple([s(MAX_COPY_TEXT)]),
  state: z.tuple([]),
};

function args<T>(schema: z.ZodType<T>, a: unknown[]): T {
  const r = schema.safeParse(a);
  if (!r.success) throw new Error('bad_arguments');
  return r.data;
}

export function registerIpc({ ipcMain, api, pickImage, pickPhoto, saveText, copyText, isTrusted }: IpcDeps): void {
  const guard = (fn: (event: IpcMainInvokeEvent | EventLike, a: unknown[]) => unknown): Handler => (event, ...a) => {
    if (!isTrusted(event as EventLike)) throw new Error('forbidden');
    return fn(event, a);
  };
  ipcMain.handle(CHANNELS.call, guard((_e, a) => {
    const [name, params, body] = args(ARGS.call, a);
    return api.call(name as never, params, body);
  }));
  ipcMain.handle(CHANNELS.login, guard((_e, a) => {
    const [email, pw] = args(ARGS.login, a);
    return api.login(email, pw);
  }));
  ipcMain.handle(CHANNELS.accept, guard((_e, a) => {
    const [email, code, pw] = args(ARGS.accept, a);
    return api.acceptInvite(email, code, pw);
  }));
  ipcMain.handle(CHANNELS.codes, guard((_e, a) => {
    const [codes] = args(ARGS.codes, a);
    return api.submitCodes(codes);
  }));
  ipcMain.handle(CHANNELS.resend, guard((_e, a) => {
    args(ARGS.resend, a);
    return api.resendCode();
  }));
  ipcMain.handle(CHANNELS.cancelSignIn, guard((_e, a) => {
    args(ARGS.cancelSignIn, a);
    api.cancelSignIn();
    return undefined;
  }));
  ipcMain.handle(CHANNELS.unlock, guard((_e, a) => {
    const [pw, email] = args(ARGS.unlock, a);
    return api.unlock(pw, email);
  }));
  ipcMain.handle(CHANNELS.password, guard((_e, a) => {
    const [cur, next, totp, backup] = args(ARGS.password, a);
    return api.changePassword(cur, next, totp, backup);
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
  ipcMain.handle(CHANNELS.pickPhoto, guard((e, a) => {
    args(ARGS.pickPhoto, a);
    return pickPhoto(e);
  }));
  ipcMain.handle(CHANNELS.saveText, guard((e, a) => {
    const [name, text] = args(ARGS.saveText, a);
    return saveText(e, name, text);
  }));
  ipcMain.handle(CHANNELS.copyText, guard((_e, a) => {
    const [text] = args(ARGS.copyText, a);
    copyText(text);
    return undefined;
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

type OpenDialogLike = { showOpenDialog: (...a: never[]) => Promise<{ canceled: boolean; filePaths: string[] }> } | { showOpenDialog: Dialog['showOpenDialog'] };
type SaveDialogLike = { showSaveDialog: (...a: never[]) => Promise<{ canceled: boolean; filePath?: string }> } | { showSaveDialog: Dialog['showSaveDialog'] };

/** Reads a regular file of at most `max` bytes; null when it is bigger (also when it grows while being read). */
async function readUpTo(path: string, max: number): Promise<Uint8Array | null | 'not_file'> {
  const fh = await open(path, 'r');
  try {
    const st = await fh.stat();
    if (!st.isFile()) return 'not_file';
    if (st.size > max) return null;
    const buf = Buffer.alloc(st.size + 1);
    let size = 0;
    for (;;) {
      if (size >= buf.length) return null; // grew past what stat said
      const { bytesRead } = await fh.read(buf, size, buf.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    return size > max ? null : new Uint8Array(buf.subarray(0, size));
  } finally {
    await fh.close();
  }
}

const PHOTO_EXT: Record<string, PhotoType> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

function sniff(b: Uint8Array): PhotoType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return 'image/png';
  if (isWebp(b)) return 'image/webp';
  return null;
}

/** Asks for one JPEG, PNG or WebP (at most MAX_PHOTO_PICK bytes) for the author photo. The contents must match the
 * extension. Null when the reader cancels. */
export async function pickPhotoFile(dialog: OpenDialogLike, win: BrowserWindow | undefined): Promise<PhotoPick> {
  const options = {
    title: 'Choose a photo',
    properties: ['openFile' as const],
    filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
  };
  const show = dialog.showOpenDialog as (...a: unknown[]) => Promise<{ canceled: boolean; filePaths: string[] }>;
  const res = await (win ? show(win, options) : show(options));
  if (res.canceled || res.filePaths.length !== 1) return null;
  const path = res.filePaths[0];
  const want = PHOTO_EXT[extname(path).toLowerCase()];
  if (!want) return { error: 'not_image' };
  const bytes = await readUpTo(path, MAX_PHOTO_PICK);
  if (bytes === 'not_file') return { error: 'not_image' };
  if (bytes === null) return { error: 'too_big' };
  if (sniff(bytes) !== want) return { error: 'not_image' };
  const size = imageSize(bytes, want);
  if (!size || size.width < 1 || size.height < 1) return { error: 'not_image' };
  if (size.width > MAX_PHOTO_SIDE || size.height > MAX_PHOTO_SIDE || size.width * size.height > MAX_PHOTO_PIXELS) return { error: 'too_large_px' };
  return { name: basename(path), type: want, bytes };
}

const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const u32le = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const tag = (b: Uint8Array, i: number) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);

/** The picture's size read from its header only (nothing is decoded), or null when the header cannot be read. */
export function imageSize(b: Uint8Array, type: PhotoType): { width: number; height: number } | null {
  if (type === 'image/png') {
    // signature, then the first chunk must be IHDR: length 13, width and height big-endian
    if (b.length < 24 || u32be(b, 8) !== 13 || tag(b, 12) !== 'IHDR') return null;
    return { width: u32be(b, 16), height: u32be(b, 20) };
  }
  if (type === 'image/jpeg') {
    // walk the marker segments up to a start-of-frame (SOF0 baseline, SOF1 extended, SOF2 progressive, and the
    // other SOFn); each step moves forward by a checked length, so a broken file ends the walk, never loops
    let i = 2;
    while (i + 4 <= b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) { i += 1; continue; } // fill byte
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; } // markers without a length
      if (m === 0xd9 || m === 0xda) return null; // end of image or scan data before any frame header
      const len = u16be(b, i + 2);
      if (len < 2) return null;
      const isSof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
      if (isSof) {
        if (len < 7 || i + 9 > b.length) return null;
        return { width: u16be(b, i + 7), height: u16be(b, i + 5) };
      }
      i += 2 + len;
    }
    return null;
  }
  // WebP: RIFF....WEBP then the first chunk
  if (b.length < 25 || tag(b, 0) !== 'RIFF' || tag(b, 8) !== 'WEBP') return null;
  const chunk = tag(b, 12);
  const d = 20; // chunk data
  if (chunk === 'VP8X') return b.length < d + 10 ? null : { width: u24le(b, d + 4) + 1, height: u24le(b, d + 7) + 1 };
  if (chunk === 'VP8L') {
    if (b[d] !== 0x2f) return null;
    const bits = u32le(b, d + 1);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8 ') {
    if (b.length < d + 10 || b[d + 3] !== 0x9d || b[d + 4] !== 0x01 || b[d + 5] !== 0x2a) return null;
    return { width: u16le(b, d + 6) & 0x3fff, height: u16le(b, d + 8) & 0x3fff };
  }
  return null;
}

/** A plain .txt file name from what the renderer suggested (never a path). */
export function textFileName(suggested: string): string {
  const base = basename(String(suggested).replace(/\\/g, '/')).replace(/[\u0000-\u001f<>:"|?*]/g, '').trim();
  if (!base || base === '.' || base === '..') return DEFAULT_TEXT_NAME;
  return extname(base).toLowerCase() === '.txt' ? base : `${base}.txt`;
}

/** Asks where to save `text` and writes it readable by this user only. The text goes first into a new temporary file
 * in the chosen folder (created exclusively, 0600, a random name), which then replaces the target by a rename: an
 * existing file is never cut short before the new codes are safely on disk, a link at the target is replaced (never
 * written through), and a failed write leaves the target as it was and no temporary file behind. `write` is for tests. */
export async function saveTextFile(
  dialog: SaveDialogLike,
  win: BrowserWindow | undefined,
  suggested: string,
  text: string,
  { write = (fh: FileHandle, t: string) => fh.writeFile(t, { encoding: 'utf8' }) }: { write?: (fh: FileHandle, t: string) => Promise<void> } = {},
): Promise<SaveResult> {
  const options = { title: 'Save as text file', defaultPath: textFileName(suggested), filters: [{ name: 'Text files', extensions: ['txt'] }] };
  const show = dialog.showSaveDialog as (...a: unknown[]) => Promise<{ canceled: boolean; filePath?: string }>;
  const res = await (win ? show(win, options) : show(options));
  if (res.canceled || !res.filePath) return { saved: false };
  const target = res.filePath;
  const tmp = join(dirname(target), `.${basename(target)}.${randomBytes(8).toString('hex')}.tmp`);
  const fh = await open(tmp, 'wx', 0o600); // O_CREAT | O_EXCL: never an existing file or link
  let done = false;
  try {
    try {
      if (process.platform !== 'win32') await fh.chmod(0o600); // whatever the umask
      await write(fh, text);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, target);
    done = true;
  } finally {
    if (!done) await unlink(tmp).catch(() => {});
  }
  return { saved: true };
}
