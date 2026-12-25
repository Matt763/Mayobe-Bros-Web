// IPC between the renderer and main. Every handler first checks that the sender is the app's own top frame (the built
// renderer file, or the checked dev server address), then checks its arguments with zod. Only type imports from
// 'electron', so the tests run in plain Node.
import { CAPS, PASSWORD_UNITS, cpLen } from '../shared/caps';
import type { BrowserWindow, Dialog, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { open, rename, unlink, type FileHandle } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { basename, dirname, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CHANNELS, MAX_REPORT, SHARE_WAYS, UPDATE_OPS, type ShareWay, type SiteOp, type AppState, type CallResult, type CommentCounts, type SubscriberCounts, type SubscriberOp, SUBSCRIBER_OPS, type PhotoPick, type SaveResult, type ThemePref, type UpdateOp, type UpdateState } from '../shared/ipc';
import { AI_CAPS, type AiOp, type AiStart } from '../shared/ai';
import { AI_TEXT_BODY, AI_IMAGE_BODY } from './routes';
import { MAX_PHOTO_PICK, PHOTO_EXT, isWebp, checkPhoto } from '../shared/photo';
export { MAX_PHOTO_PICK, MAX_PHOTO_SIDE, MAX_PHOTO_PIXELS, imageSize } from '../shared/photo';

export const MAX_SAVE_TEXT = 4096;
/** The most the renderer may put on the clipboard at once (an invitation key is 10 characters; a share pack text,
 * title + 93-character excerpt + tracked link, stays well under this). */
export const MAX_COPY_TEXT = 1000;
export const DEFAULT_TEXT_NAME = 'mayobe-backup-otps.txt';

type FrameLike = { url: string; parent: unknown } | null | undefined;
type EventLike = { senderFrame?: FrameLike };
/** A sync IPC event: the answer goes in returnValue (the asking page waits for it). */
type SyncEventLike = EventLike & { returnValue: unknown };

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
  call(name: never, params?: unknown, body?: unknown, turn?: number): Promise<CallResult>;
  login(email: unknown, password: unknown): Promise<CallResult>;
  acceptInvite(email: unknown, code: unknown, password: unknown): Promise<CallResult>;
  submitCodes(codes: unknown): Promise<CallResult>;
  resendCode(): Promise<CallResult>;
  cancelSignIn(): void;
  unlock(password: unknown, email?: unknown): Promise<CallResult>;
  changePassword(current: unknown, next: unknown, totp?: unknown, backup?: unknown): Promise<CallResult>;
  createPassword(identifier: unknown, temp: unknown, next: unknown): Promise<CallResult>;
  state(): AppState;
  passkey(op: unknown, arg?: unknown): Promise<CallResult>;
}

type Handler = (event: IpcMainInvokeEvent | EventLike, ...args: unknown[]) => unknown;

export interface IpcDeps {
  ipcMain: { handle(channel: string, fn: Handler): void; on(channel: string, fn: (event: SyncEventLike) => void): void };
  api: IpcApi;
  pickPhoto: (event: IpcMainInvokeEvent | EventLike) => Promise<PhotoPick>;
  saveText: (event: IpcMainInvokeEvent | EventLike, name: string, text: string) => Promise<SaveResult>;
  /** Puts text on the system clipboard (the sandboxed renderer has no clipboard access of its own). A secret (a temporary
   * password, an invitation key, the authenticator seed) is cleared again after 60 seconds if it is still there. */
  copyText: (text: string, secret: boolean) => void;
  /** Opens a private preview of NECTA Results in the browser (nectaPreview.ts). Answers whether it was opened. */
  openPreview?: (url: string) => Promise<boolean>;
  /** Opens WhatsApp, Telegram or the email app with the download link (shareLink.ts). Answers whether it was opened. */
  shareLink?: (way: ShareWay, link: string, expiresAt: number) => Promise<boolean>;
  /** Keeps the Light / Dark / System choice (userData/theme.json) and applies it to nativeTheme. */
  setThemePref: (pref: ThemePref) => void;
  /** Main's current choice (null when it has none yet), answered to the preload on every load of the page. */
  themeNow: () => ThemePref | null;
  /** The comment notifier's counts; `refresh` asks the server again first (after an action on the Comments screen). */
  commentCounts?: (refresh: boolean) => Promise<CommentCounts>;
  /** The subscriber notifier's numbers; 'refresh' asks the server again first, 'seen' says the list was looked at. */
  subscriberCounts?: (op?: SubscriberOp) => Promise<SubscriberCounts>;
  /** Video for a post (video.ts). Answers plain data; `take` answers the made files. */
  video?: (event: IpcMainInvokeEvent | EventLike, op: string, arg?: { height: 720 | 480; keepSound: boolean }) => Promise<unknown>;
  /** The editor's AI tools (ai.ts): the op, what to start (checked) and the turn of the screen that asks. */
  ai?: (op: AiOp, arg: AiStart | null, turn: number) => unknown;
  /** App updates (updater.ts): the op asked for; answers the whole state. */
  update?: (op: UpdateOp) => UpdateState | Promise<UpdateState>;
  /** The website the person works on: the op asked for; answers { site, sites }. `choose` THROWS for an id the server did not list. */
  site?: (op: SiteOp, id?: string) => unknown;
  isTrusted: (event: EventLike) => boolean;
}

const s = (max: number) => z.string().max(max);
// a password: at most CAPS.password code points (NFC), and never more UTF-16 units than that many code points can need
const pwd = z.string().max(PASSWORD_UNITS).refine((v) => cpLen(v) <= CAPS.password, 'password_too_long');
const opt = (max: number) => z.string().max(max).optional().nullable().transform((v) => v ?? undefined);
// What an AI job may be started with: a text tool with its own fields and nothing else (the route's own check, routes.ts), or a
// picture. `avoid` is not here: asking the second writer is main's decision, never the window's.
const aiStart = z.union([
  z.strictObject({ kind: z.literal('text'), tool: z.string().max(20), input: z.record(z.string().max(20), z.string().max(AI_CAPS.body)) })
    .refine((v) => AI_TEXT_BODY.safeParse({ tool: v.tool, input: v.input }).success, 'bad_tool'),
  AI_IMAGE_BODY.extend({ kind: z.literal('image') }),
]);
const turnArg = z.number().int().min(-1).max(Number.MAX_SAFE_INTEGER);
const ARGS = {
  ai: z.union([z.tuple([z.enum(['status', 'cancel', 'take', 'clear']), z.null(), turnArg]), z.tuple([z.literal('start'), aiStart, turnArg])]),
  // the 4th: the turn the page believes it is in (api.ts `turn`); a call for a website's own address without the right one is refused
  call: z.tuple([s(64), z.unknown().optional(), z.unknown().optional(), z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional()]),
  login: z.tuple([s(254), pwd]),
  accept: z.tuple([s(254), s(CAPS.invitationKey), pwd]),
  codes: z.tuple([z.strictObject({ emailOtp: s(CAPS.otp).optional(), totp: s(CAPS.otp).optional(), backup: s(CAPS.backupOtp).optional() })]),
  resend: z.tuple([]),
  cancelSignIn: z.tuple([]),
  unlock: z.union([z.tuple([pwd]), z.tuple([pwd, opt(254)])]),
  password: z.tuple([pwd, pwd, opt(CAPS.otp), opt(CAPS.backupOtp)]),
  createPassword: z.tuple([s(254), s(CAPS.tempPassword), pwd]),
  pickPhoto: z.tuple([]),
  saveText: z.tuple([s(100), z.string().refine((t) => Buffer.byteLength(t, 'utf8') <= MAX_SAVE_TEXT, 'too long')]),
  copyText: z.tuple([s(MAX_COPY_TEXT), z.boolean().optional()]),
  shareLink: z.tuple([z.enum(SHARE_WAYS), s(300), z.number().int().min(0).max(8.64e15)]),
  openPreview: z.tuple([s(500)]),
  copyReport: z.tuple([z.string().min(1).max(MAX_REPORT)]),
  setTheme: z.tuple([z.enum(['light', 'dark', 'system'])]),
  state: z.tuple([]),
  site: z.union([z.tuple([z.enum(['current', 'load'])]), z.tuple([z.literal('choose'), z.string().regex(/^[a-z0-9-]{1,40}$/)])]),
  commentCounts: z.union([z.tuple([]), z.tuple([z.boolean()])]),
  subscriberCounts: z.union([z.tuple([]), z.tuple([z.enum(SUBSCRIBER_OPS)])]),
  video: z.union([
    z.tuple([z.enum(['tools', 'pick', 'status', 'take', 'cancel', 'discard'])]),
    z.tuple([z.literal('start'), z.strictObject({ height: z.union([z.literal(720), z.literal(480)]), keepSound: z.boolean() })]),
  ]),
  update: z.tuple([z.enum(UPDATE_OPS)]),
  passkey: z.union([z.tuple([z.enum(['available', 'begin', 'poll', 'cancel'])]), z.tuple([z.literal('deviceOtp'), s(CAPS.otp).optional()])]),
};

function args<T>(schema: z.ZodType<T>, a: unknown[]): T {
  const r = schema.safeParse(a);
  if (!r.success) throw new Error('bad_arguments');
  return r.data;
}

export function registerIpc({ ipcMain, api, pickPhoto, saveText, copyText, shareLink, openPreview, setThemePref, themeNow, commentCounts, subscriberCounts, video, ai, update, site, isTrusted }: IpcDeps): void {
  const guard = (fn: (event: IpcMainInvokeEvent | EventLike, a: unknown[]) => unknown): Handler => (event, ...a) => {
    if (!isTrusted(event as EventLike)) throw new Error('forbidden');
    return fn(event, a);
  };
  ipcMain.handle(CHANNELS.call, guard((_e, a) => {
    const [name, params, body, turn] = args(ARGS.call, a);
    // a page that does not say its turn gets -1, which is never the turn: its calls for a website's own address are refused
    return api.call(name as never, params, body, turn ?? -1);
  }));
  ipcMain.handle(CHANNELS.video, guard((e, a) => {
    const [op, arg] = args(ARGS.video, a);
    return video ? video(e, op, arg as { height: 720 | 480; keepSound: boolean } | undefined) : { error: 'no_ffmpeg' };
  }));
  ipcMain.handle(CHANNELS.ai, guard((_e, a) => {
    const [op, arg, turn] = args(ARGS.ai, a);
    return ai ? ai(op, arg as AiStart | null, turn) : { state: 'idle' };
  }));
  ipcMain.handle(CHANNELS.update, guard((_e, a) => {
    const [op] = args(ARGS.update, a);
    return update ? update(op) : { current: '', lastChecked: null, state: 'idle' };
  }));
  ipcMain.handle(CHANNELS.passkey, guard((_e, a) => {
    const [op, arg] = args(ARGS.passkey, a);
    return api.passkey(op, arg);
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
  ipcMain.handle(CHANNELS.createPassword, guard((_e, a) => {
    const [who, temp, next] = args(ARGS.createPassword, a);
    return api.createPassword(who, temp, next);
  }));
  ipcMain.handle(CHANNELS.state, guard((_e, a) => {
    args(ARGS.state, a);
    const { signedIn, locked, canRemember } = api.state();
    return { signedIn, locked, canRemember };
  }));
  ipcMain.handle(CHANNELS.site, guard((_e, a) => {
    const [op, id] = args(ARGS.site, a) as [SiteOp, string?];
    if (!site) return { site: null, sites: [], turn: 0 };
    return site(op, id);
  }));
  ipcMain.handle(CHANNELS.subscriberCounts, guard(async (_e, a) => {
    const [op] = args(ARGS.subscriberCounts, a);
    return subscriberCounts ? subscriberCounts(op) : { state: 'none', fresh: 0, total: 0, arrived: 0, seq: 0 };
  }));
  ipcMain.handle(CHANNELS.commentCounts, guard(async (_e, a) => {
    const [refresh] = args(ARGS.commentCounts, a);
    return commentCounts ? commentCounts(refresh === true) : { state: 'none', pending: 0, needsReply: 0 };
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
    const [text, secret] = args(ARGS.copyText, a);
    copyText(text, secret === true);
    return undefined;
  }));
  ipcMain.handle(CHANNELS.shareLink, guard((_e, a) => {
    const [way, link, expiresAt] = args(ARGS.shareLink, a);
    return shareLink ? shareLink(way, link, expiresAt) : false;
  }));
  ipcMain.handle(CHANNELS.openPreview, guard((_e, a) => {
    const [url] = args(ARGS.openPreview, a);
    return openPreview ? openPreview(url) : false;
  }));
  ipcMain.handle(CHANNELS.copyReport, guard((_e, a) => {
    const [text] = args(ARGS.copyReport, a);
    copyText(text, false);
    return undefined;
  }));
  ipcMain.handle(CHANNELS.setTheme, guard((_e, a) => {
    const [pref] = args(ARGS.setTheme, a);
    setThemePref(pref);
    return undefined;
  }));
  // sync (the page must not start before it knows the choice); a stranger gets null, never an error (it would wait)
  ipcMain.on(CHANNELS.themeNow, (event) => {
    event.returnValue = isTrusted(event) ? themeNow() : null;
  });
}

export type DialogLike = { showOpenDialog: Dialog['showOpenDialog'] } | { showOpenDialog: (...a: never[]) => Promise<{ canceled: boolean; filePaths: string[] }> };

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
  if (!PHOTO_EXT[extname(path).toLowerCase()]) return { error: 'not_image' }; // nothing else is read
  const bytes = await readUpTo(path, MAX_PHOTO_PICK);
  if (bytes === 'not_file') return { error: 'not_image' };
  return checkPhoto(basename(path), bytes); // null (past the limit) is too_big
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
