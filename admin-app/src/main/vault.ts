// The remembered session token, encrypted with Electron's safeStorage into userData/session.bin (mode 0600).
// When the OS has no real keyring (Linux 'basic_text') or encryption is unavailable, nothing is written: the token
// then lives in main's memory only (api.ts) and is gone when the app quits.
// Only type imports from 'electron', so the tests run in plain Node.
import type { SafeStorage } from 'electron';
import { readFile, writeFile, rename, rm, chmod } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

export type SafeStorageLike = Pick<SafeStorage, 'isAsyncEncryptionAvailable' | 'getSelectedStorageBackend' | 'encryptStringAsync' | 'decryptStringAsync'>;

export interface Vault {
  /** Checks once (after app 'ready') whether the token may be remembered. */
  init(): Promise<void>;
  save(token: string): Promise<void>;
  load(): Promise<string | null>;
  clear(): Promise<void>;
  canRemember(): boolean;
}

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // the server's session token (32 bytes, base64url)
const FILE_MAX = 4096;
const WEAK_BACKENDS = new Set(['basic_text', 'unknown']);

export function createVault({ safeStorage, file, platform }: { safeStorage: SafeStorageLike; file: string; platform: NodeJS.Platform }): Vault {
  let usable = false;

  const remove = () => rm(file, { force: true }).catch(() => {});

  const vault: Vault = {
    async init() {
      let ok = false;
      try {
        ok = await safeStorage.isAsyncEncryptionAvailable();
        if (ok && platform === 'linux' && WEAK_BACKENDS.has(safeStorage.getSelectedStorageBackend())) ok = false;
      } catch {
        ok = false;
      }
      usable = ok;
      if (!usable) await remove(); // never leave an old file behind that could not be protected now
    },

    canRemember: () => usable,

    async save(token) {
      if (!TOKEN_RE.test(token)) throw new Error('bad_token');
      if (!usable) return;
      const enc = await safeStorage.encryptStringAsync(token);
      // a new file with a random name that must not exist ('wx', mode 0600), then renamed over the real one: a link or file
      // placed at a fixed name in the folder is never followed (Electron review M11)
      const tmp = `${file}.${randomBytes(8).toString('hex')}.tmp`;
      try {
        await writeFile(tmp, enc, { mode: 0o600, flag: 'wx' });
        await chmod(tmp, 0o600).catch(() => {});
        await rename(tmp, file);
      } catch (e) {
        await rm(tmp, { force: true }).catch(() => {});
        throw e;
      }
    },

    async load() {
      if (!usable) return null;
      let buf: Buffer;
      try {
        buf = await readFile(file);
      } catch {
        return null; // no file: signed out
      }
      try {
        if (buf.length === 0 || buf.length > FILE_MAX) throw new Error('corrupt');
        const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(buf);
        if (!TOKEN_RE.test(result)) throw new Error('corrupt');
        if (shouldReEncrypt) await vault.save(result).catch(() => {});
        return result;
      } catch {
        await remove();
        return null;
      }
    },

    async clear() {
      await remove();
    },
  };
  return vault;
}
