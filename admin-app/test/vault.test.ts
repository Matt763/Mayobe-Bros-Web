import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, existsSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createVault, type SafeStorageLike } from '../src/main/vault';

const TOKEN = 'A'.repeat(42) + 'Q';

// A stand-in for Electron's safeStorage: "encrypts" by reversing and tagging, so the file never holds the plain token.
function fakeStorage(backend = 'gnome_libsecret', available = true): SafeStorageLike {
  return {
    isAsyncEncryptionAvailable: async () => available,
    getSelectedStorageBackend: () => backend as ReturnType<SafeStorageLike['getSelectedStorageBackend']>,
    encryptStringAsync: async (s: string) => Buffer.from('enc:' + [...s].reverse().join('')),
    decryptStringAsync: async (b: Buffer) => {
      const t = b.toString();
      if (!t.startsWith('enc:')) throw new Error('cannot decrypt');
      return { result: [...t.slice(4)].reverse().join(''), shouldReEncrypt: false };
    },
  };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'vault-'));
});

describe('vault', () => {
  it('saves encrypted (mode 0600), loads it back, and clear() deletes the file', async () => {
    const file = join(dir, 'session.bin');
    const v = createVault({ safeStorage: fakeStorage(), file, platform: 'linux' });
    await v.init();
    expect(v.canRemember()).toBe(true);
    await v.save(TOKEN);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).not.toContain(TOKEN);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await v.load()).toBe(TOKEN);
    await v.clear();
    expect(existsSync(file)).toBe(false);
    expect(await v.load()).toBeNull();
  });

  it('cannot remember with the basic_text backend on Linux, and save then writes nothing', async () => {
    const file = join(dir, 'session.bin');
    const v = createVault({ safeStorage: fakeStorage('basic_text'), file, platform: 'linux' });
    await v.init();
    expect(v.canRemember()).toBe(false);
    await v.save(TOKEN);
    expect(existsSync(file)).toBe(false);
    expect(await v.load()).toBeNull();
  });

  it('cannot remember when encryption is unavailable, or before init', async () => {
    const file = join(dir, 'session.bin');
    const v = createVault({ safeStorage: fakeStorage('gnome_libsecret', false), file, platform: 'win32' });
    expect(v.canRemember()).toBe(false);
    await v.init();
    expect(v.canRemember()).toBe(false);
    await v.save(TOKEN);
    expect(existsSync(file)).toBe(false);
  });

  it('treats a corrupt file as signed out and deletes it', async () => {
    const file = join(dir, 'session.bin');
    writeFileSync(file, 'garbage');
    const v = createVault({ safeStorage: fakeStorage(), file, platform: 'linux' });
    await v.init();
    expect(await v.load()).toBeNull();
    expect(existsSync(file)).toBe(false);
    writeFileSync(file, 'enc:nekot-a-ton'); // decrypts, but is not a token
    expect(await v.load()).toBeNull();
    expect(existsSync(file)).toBe(false);
  });

  it('refuses to save something that is not a token', async () => {
    const v = createVault({ safeStorage: fakeStorage(), file: join(dir, 's.bin'), platform: 'linux' });
    await v.init();
    await expect(v.save('not a token')).rejects.toThrow();
  });
});
