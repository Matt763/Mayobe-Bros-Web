// This computer's device id: 32 random bytes, base64url (43 characters), made on first use and kept in
// userData/device.json (mode 0600). The server keeps only its SHA-256 and emails an alert when a new one signs in.
// The file is checked with lstat and opened without following links: a link, anything but a regular file, a file over
// 1 KB or malformed contents get a new id (which the server then sees as a new device), and the thing in the way is
// replaced by a rename, never followed, read or changed. A new id is written to a fresh temporary file (created
// exclusively, 'wx', mode 0600, random name) and renamed into place. A folder in the way is an error (never removed).
// Main sends the id with sign-in and invite acceptance; the renderer never sees it.
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, rename, rm } from 'node:fs/promises';

const ID_RE = /^[A-Za-z0-9_-]{43}$/;
const FILE_MAX = 1024;
const NAME_MAX = 80;
const NOFOLLOW = constants.O_NOFOLLOW ?? 0; // not on Windows: the lstat check above stands alone there

/** The id in `file`, or null when the file is missing, not a plain file, too big or malformed. A kept file with wider
 * rights is narrowed to 0600 through the handle that was checked (never by path, so never through a link). */
async function read(file: string): Promise<string | null> {
  try {
    const st = await lstat(file);
    if (!st.isFile() || st.size > FILE_MAX) return null;
  } catch {
    return null;
  }
  let fh;
  try {
    fh = await open(file, constants.O_RDONLY | NOFOLLOW);
  } catch {
    return null; // swapped for a link after the lstat, or gone
  }
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size > FILE_MAX) return null;
    const buf = Buffer.alloc(FILE_MAX + 1);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    if (bytesRead > FILE_MAX) return null;
    const v: unknown = JSON.parse(buf.subarray(0, bytesRead).toString('utf8'));
    const id = v && typeof v === 'object' && !Array.isArray(v) ? (v as { id?: unknown }).id : undefined;
    if (typeof id !== 'string' || !ID_RE.test(id)) return null;
    if (process.platform !== 'win32' && (st.mode & 0o777) !== 0o600) await fh.chmod(0o600).catch(() => {});
    return id;
  } catch {
    return null;
  } finally {
    await fh.close();
  }
}

async function write(file: string, id: string): Promise<void> {
  const tmp = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  const fh = await open(tmp, 'wx', 0o600); // a new file only: never an existing one or a link
  try {
    try {
      if (process.platform !== 'win32') await fh.chmod(0o600); // the umask cannot widen it, but be sure
      await fh.writeFile(JSON.stringify({ id }), 'utf8');
    } finally {
      await fh.close();
    }
    await rename(tmp, file); // replaces a link or a bad file in the way, never what it points to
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
      if (found) return found;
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
