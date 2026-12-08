// This computer's device id: 32 random bytes, base64url (43 characters), made on first use and kept in
// userData/device.json (mode 0600, written through a temporary file and a rename). The server keeps only its SHA-256
// and emails an alert when a new one signs in. A missing, unreadable or malformed file gets a new id (which the server
// then sees as a new device). Main sends it with sign-in and invite acceptance; the renderer never sees it.
import { randomBytes } from 'node:crypto';
import { readFile, writeFile, rename, chmod, rm } from 'node:fs/promises';

const ID_RE = /^[A-Za-z0-9_-]{43}$/;
const FILE_MAX = 1024;
const NAME_MAX = 80;

async function read(file: string): Promise<string | null> {
  try {
    const buf = await readFile(file);
    if (buf.length > FILE_MAX) return null;
    const v: unknown = JSON.parse(buf.toString('utf8'));
    const id = v && typeof v === 'object' && !Array.isArray(v) ? (v as { id?: unknown }).id : undefined;
    return typeof id === 'string' && ID_RE.test(id) ? id : null;
  } catch {
    return null;
  }
}

async function write(file: string, id: string): Promise<void> {
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify({ id }), { mode: 0o600 });
    await chmod(tmp, 0o600).catch(() => {});
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

/** The id kept in `file`, made once. Calls at the same time share one answer. */
export function deviceIdStore(file: string): () => Promise<string> {
  let pending: Promise<string> | null = null;
  return () => {
    pending ??= (async () => {
      const found = await read(file);
      if (found) {
        await chmod(file, 0o600).catch(() => {});
        return found;
      }
      const id = randomBytes(32).toString('base64url');
      await write(file, id);
      return id;
    })().catch((e) => {
      pending = null; // a failed write is tried again next time
      throw e;
    });
    return pending;
  };
}

/** The computer's name as the server will show it: one line, no invisible or direction controls, at most 80. */
export function deviceName(host: string): string {
  return String(host)
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX) // the server counts UTF-16 units (80 at most)
    .replace(/[\uD800-\uDBFF]$/, '') // never half an emoji at the cut
    .trim();
}
