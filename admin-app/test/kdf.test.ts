import { describe, it, expect } from 'vitest';
import { deriveKey, checkKdf, SERVER_KDF } from '../src/main/kdf';

const KDF = { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 } as const;
const SALT = 'c2FsdHNhbHRzYWx0c2FsdA'; // "saltsaltsaltsalt", 16 bytes

describe('deriveKey', () => {
  it('is stable, 43 base64url characters, and a different salt differs', async () => {
    const a = await deriveKey('correct horse battery', SALT, KDF);
    const b = await deriveKey('correct horse battery', SALT, KDF);
    expect(a).toBe(b);
    expect(a).toHaveLength(43);
    expect(a).toMatch(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/); // the server's isKey()
    const c = await deriveKey('correct horse battery', 'cGVwcGVycGVwcGVycGVwcA', KDF);
    expect(c).not.toBe(a);
  });

  it('uses the agreed server KDF', () => {
    expect(SERVER_KDF).toEqual(KDF);
  });

  it('refuses weak, huge or odd parameters and bad salts', async () => {
    expect(() => checkKdf({ ...KDF, m: 32768 })).toThrow();
    expect(() => checkKdf({ ...KDF, t: 2 })).toThrow();
    expect(() => checkKdf({ ...KDF, m: 262144 * 2 })).toThrow();
    expect(() => checkKdf({ ...KDF, t: 11 })).toThrow();
    expect(() => checkKdf({ ...KDF, p: 9 })).toThrow();
    expect(() => checkKdf({ ...KDF, p: 1 })).toThrow();
    expect(() => checkKdf({ ...KDF, p: 3 })).toThrow();
    expect(() => checkKdf({ ...KDF, len: 64 })).toThrow();
    expect(() => checkKdf({ ...KDF, alg: 'argon2i' })).toThrow();
    expect(() => checkKdf(null)).toThrow();
    expect(checkKdf(KDF)).toEqual(KDF);
    await expect(deriveKey('correct horse battery', 'short', KDF)).rejects.toThrow();
    await expect(deriveKey('correct horse battery', 'c2FsdHNhbHRz+WFsdA==', KDF)).rejects.toThrow();
    await expect(deriveKey('', SALT, KDF)).rejects.toThrow();
  });
});
