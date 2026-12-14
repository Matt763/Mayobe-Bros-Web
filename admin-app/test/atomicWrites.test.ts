// Temporary files are created exclusively ('wx'), with a random name, mode 0600, then renamed (Electron review M11, pinned
// in review round 1: a mutation that dropped the exclusive flag survived because the random name already hid it).
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const seen = vi.hoisted(() => ({ promises: [] as unknown[][], sync: [] as unknown[][] }));
vi.mock('node:fs/promises', async (orig) => {
  const m = await orig<typeof import('node:fs/promises')>();
  return { ...m, writeFile: vi.fn((...a: unknown[]) => { seen.promises.push(a); return (m.writeFile as (...x: unknown[]) => Promise<void>)(...a); }) };
});
vi.mock('node:fs', async (orig) => {
  const m = await orig<typeof import('node:fs')>();
  return { ...m, writeFileSync: vi.fn((...a: unknown[]) => { seen.sync.push(a); return (m.writeFileSync as (...x: unknown[]) => void)(...a); }) };
});

import { createVault } from '../src/main/vault';
import { writeBounds } from '../src/main/windowState';

const tmp = () => mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'aw-'));

describe('atomic writes', () => {
  it('the vault writes its temporary file with flag wx, mode 0600 and a random name', async () => {
    const dir = tmp();
    const safeStorage = {
      isAsyncEncryptionAvailable: async () => true,
      getSelectedStorageBackend: () => 'gnome_libsecret',
      encryptStringAsync: async (s: string) => Buffer.from(`enc:${s}`),
      decryptStringAsync: async (b: Buffer) => ({ result: b.toString().slice(4), shouldReEncrypt: false }),
    };
    const file = join(dir, 'session.bin');
    const v = createVault({ safeStorage: safeStorage as never, file, platform: 'linux' });
    await v.init();
    await v.save('T'.repeat(42) + 'A');
    const call = seen.promises.at(-1)!;
    expect(String(call[0])).toMatch(/session\.bin\.[0-9a-f]{16}\.tmp$/);
    expect(call[2]).toMatchObject({ flag: 'wx', mode: 0o600 });
  });
  it('the window-state file does the same', () => {
    const dir = tmp();
    writeBounds(join(dir, 'window.json'), { x: 1, y: 2, width: 1280, height: 800 });
    const call = seen.sync.at(-1)!;
    expect(String(call[0])).toMatch(/window\.json\.[0-9a-f]{12}\.tmp$/);
    expect(call[2]).toMatchObject({ flag: 'wx', mode: 0o600 });
  });
});
