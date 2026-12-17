import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync, statSync, writeFileSync, existsSync, readdirSync, symlinkSync, lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { deviceIdStore, deviceName } from '../src/main/device';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'device-'));
});

describe('deviceId', () => {
  it.skipIf(process.platform === 'win32')('is made once: 43 characters base64url, file mode 0600, the same after a restart', async () => {
    const file = join(dir, 'device.json');
    const id = await deviceIdStore(file)();
    expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ id });
    // a new process (a new store on the same file) reads the same id
    expect(await deviceIdStore(file)()).toBe(id);
    // one store answers the same id every time without making a new one
    const store = deviceIdStore(file);
    expect(await store()).toBe(id);
    expect(await store()).toBe(id);
    // no temporary file is left behind
    expect(readdirSync(dir)).toEqual(['device.json']);
  });

  it('two calls at once make one id', async () => {
    const store = deviceIdStore(join(dir, 'device.json'));
    const [a, b] = await Promise.all([store(), store()]);
    expect(a).toBe(b);
  });

  it.skipIf(process.platform === 'win32')('a corrupt or wrong file is replaced by a new id (mode 0600)', async () => {
    const file = join(dir, 'device.json');
    for (const bad of ['not json', '{"id":"short"}', '{"id":42}', '[]', '', JSON.stringify({ id: 'a'.repeat(42) + '+' })]) {
      writeFileSync(file, bad, { mode: 0o644 });
      const id = await deviceIdStore(file)();
      expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ id });
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  it.skipIf(process.platform === 'win32')('a link, a big file or a folder in its place is never followed, read or changed', async () => {
    const file = join(dir, 'device.json');
    const target = join(dir, 'elsewhere.json');
    const good = JSON.stringify({ id: 'B'.repeat(43) });
    writeFileSync(target, good, { mode: 0o644 });
    symlinkSync(target, file);
    const id = await deviceIdStore(file)();
    expect(id).not.toBe('B'.repeat(43));
    expect(lstatSync(file).isSymbolicLink()).toBe(false);
    expect(readFileSync(target, 'utf8')).toBe(good);
    expect(statSync(target).mode & 0o777).toBe(0o644);

    writeFileSync(file, JSON.stringify({ id: 'C'.repeat(43), pad: 'x'.repeat(2000) }));
    expect(await deviceIdStore(file)()).not.toBe('C'.repeat(43));

    const folder = join(dir, 'sub');
    mkdirSync(join(folder, 'device.json'), { recursive: true });
    await expect(deviceIdStore(join(folder, 'device.json'))()).rejects.toThrow();
    expect(readdirSync(folder)).toEqual(['device.json']);
  });

  it.skipIf(process.platform === 'win32')('an existing file with wider rights is narrowed to 0600', async () => {
    const file = join(dir, 'device.json');
    writeFileSync(file, JSON.stringify({ id: 'D'.repeat(43) }), { mode: 0o644 });
    expect(await deviceIdStore(file)()).toBe('D'.repeat(43));
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('a different computer (folder) gets a different id', async () => {
    const other = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'device-'));
    expect(await deviceIdStore(join(dir, 'device.json'))()).not.toBe(await deviceIdStore(join(other, 'device.json'))());
    expect(existsSync(join(other, 'device.json'))).toBe(true);
  });
});

describe('deviceName', () => {
  it('is the host name on one line, at most 80 characters', () => {
    expect(deviceName('mclean-laptop')).toBe('mclean-laptop');
    expect(deviceName('  a\u0000b\nc\u202Ed\u200B ')).toBe('a b cd');
    expect(deviceName('x'.repeat(200))).toHaveLength(80);
    expect(deviceName('')).toBe('');
  });
});
