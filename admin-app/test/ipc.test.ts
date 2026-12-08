import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { registerIpc, senderCheck, pickWebp, MAX_PICK } from '../src/main/ipc';
import { CHANNELS } from '../src/shared/ipc';

const RENDERER = join(tmpdir(), 'out', 'renderer', 'index.html');

function frame(url: string, parent: unknown = null) {
  return { url, parent };
}

describe('senderCheck', () => {
  const built = senderCheck({ rendererFile: RENDERER, devUrl: null });
  const dev = senderCheck({ rendererFile: RENDERER, devUrl: 'http://localhost:5173/' });
  const own = pathToFileURL(RENDERER).href;
  it('accepts only the app’s own top frame', () => {
    expect(built({ senderFrame: frame(own) })).toBe(true);
    expect(built({ senderFrame: frame(own + '#/team') })).toBe(true);
    expect(dev({ senderFrame: frame('http://localhost:5173/') })).toBe(true);
  });
  it('rejects foreign frames, sub frames and missing frames', () => {
    expect(built({ senderFrame: frame('https://evil.example/') })).toBe(false);
    expect(built({ senderFrame: frame(pathToFileURL('/tmp/other.html').href) })).toBe(false);
    expect(built({ senderFrame: frame(own, frame(own)) })).toBe(false);
    expect(built({ senderFrame: null })).toBe(false);
    expect(built({})).toBe(false);
    expect(dev({ senderFrame: frame('http://localhost:5174/') })).toBe(false);
    expect(dev({ senderFrame: frame(own) })).toBe(false);
  });
});

describe('registerIpc', () => {
  type H = (e: any, ...a: unknown[]) => unknown;
  const handlers = new Map<string, H>();
  const ipcMain = { handle: (ch: string, fn: H) => void handlers.set(ch, fn) };
  const api = {
    call: vi.fn(async () => ({ ok: true as const, data: 1 })),
    login: vi.fn(async () => ({ ok: true as const, data: {} })),
    acceptInvite: vi.fn(async () => ({ ok: true as const, data: {} })),
    unlock: vi.fn(async () => ({ ok: true as const, data: null })),
    changePassword: vi.fn(async () => ({ ok: true as const, data: null })),
    state: vi.fn(() => ({ signedIn: false, locked: false, canRemember: true })),
  };
  const pickImage = vi.fn(async () => null);
  const own = { senderFrame: frame('app://own') };
  const foreign = { senderFrame: frame('https://evil.example/') };

  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    registerIpc({ ipcMain, api, pickImage, isTrusted: (e) => (e as typeof own).senderFrame?.url === 'app://own' });
  });

  it('registers exactly the agreed channels, all with the fixed prefix', () => {
    expect([...handlers.keys()].sort()).toEqual(Object.values(CHANNELS).sort());
    for (const ch of handlers.keys()) expect(ch.startsWith('cms:')).toBe(true);
  });

  it('a foreign frame is rejected and nothing runs', async () => {
    for (const [ch, fn] of handlers) {
      await expect(Promise.resolve().then(() => fn(foreign, 'me.get')), ch).rejects.toThrow();
    }
    expect(api.call).not.toHaveBeenCalled();
    expect(api.login).not.toHaveBeenCalled();
    expect(api.state).not.toHaveBeenCalled();
    expect(pickImage).not.toHaveBeenCalled();
  });

  it('passes checked arguments on', async () => {
    await handlers.get(CHANNELS.call)!(own, 'team.patch', { userId: '3' }, { role: 'admin' });
    expect(api.call).toHaveBeenCalledWith('team.patch', { userId: '3' }, { role: 'admin' });
    await handlers.get(CHANNELS.login)!(own, 'a@b.co', 'pw', '123456', undefined);
    expect(api.login).toHaveBeenCalledWith('a@b.co', 'pw', '123456', undefined);
    await handlers.get(CHANNELS.password)!(own, 'old password', 'new password!!', undefined, 'ABCD-EFGH');
    expect(api.changePassword).toHaveBeenCalledWith('old password', 'new password!!', undefined, 'ABCD-EFGH');
  });

  it('state answers only the three flags', async () => {
    expect(await handlers.get(CHANNELS.state)!(own)).toEqual({ signedIn: false, locked: false, canRemember: true });
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.state)!(own, 'extra'))).rejects.toThrow();
  });

  it('refuses arguments of the wrong type', async () => {
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.call)!(own, 42))).rejects.toThrow();
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.login)!(own, 'a@b.co', { toString: 1 }))).rejects.toThrow();
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.unlock)!(own, 'x'.repeat(5000)))).rejects.toThrow();
    expect(api.call).not.toHaveBeenCalled();
    expect(api.login).not.toHaveBeenCalled();
    expect(api.unlock).not.toHaveBeenCalled();
  });
});

describe('pickWebp', () => {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'pick-'));
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(20)]);
  const dialog = (paths: string[], canceled = false) => ({ showOpenDialog: vi.fn(async () => ({ canceled, filePaths: paths })) });

  it('reads a small WebP and offers only .webp files', async () => {
    const f = join(dir, 'cover.webp');
    writeFileSync(f, webp);
    const d = dialog([f]);
    const r = await pickWebp(d, undefined);
    expect(r).toEqual({ name: 'cover.webp', bytes: new Uint8Array(webp) });
    expect(r && 'bytes' in r && r.bytes).toBeInstanceOf(Uint8Array);
    const opts = (d.showOpenDialog.mock.calls[0] as unknown[]).at(-1) as { filters: { extensions: string[] }[] };
    expect(opts.filters).toEqual([{ name: 'WebP pictures', extensions: ['webp'] }]);
  });
  it('returns null when cancelled', async () => {
    expect(await pickWebp(dialog([], true), undefined)).toBeNull();
  });
  it('refuses big files and files that are not WebP', async () => {
    const big = join(dir, 'big.webp');
    writeFileSync(big, Buffer.concat([webp, Buffer.alloc(MAX_PICK)]));
    expect(await pickWebp(dialog([big]), undefined)).toEqual({ error: 'too_big' });
    const png = join(dir, 'fake.webp');
    writeFileSync(png, Buffer.from('\x89PNG\r\n\x1a\n0000000000000000'));
    expect(await pickWebp(dialog([png]), undefined)).toEqual({ error: 'not_webp' });
    const other = join(dir, 'a.png');
    writeFileSync(other, webp);
    expect(await pickWebp(dialog([other]), undefined)).toEqual({ error: 'not_webp' });
  });
});
