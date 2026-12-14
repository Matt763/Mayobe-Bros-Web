// Names Windows will not use for a file (CON, PRN, AUX, NUL, COM1 to COM9, LPT1 to LPT9), with or without an extension and
// with trailing dots or spaces. A post called "con" would create content/posts/con.md and break every Windows checkout of
// the site's repository, so the app refuses them as slugs and picture names (Electron review 2026-12-14, I3).
const RESERVED = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i;

export function isReservedName(name: string): boolean {
  const stem = String(name ?? '')
    .trim()
    .replace(/[. ]+$/, '')
    .split('.')[0]
    .replace(/ +$/, '');
  return RESERVED.test(stem);
}

/** The plain sentence shown beside a refused slug. */
export const RESERVED_SLUG_MESSAGE = 'Slug cannot be a name Windows keeps for itself, such as con, nul or com1.';
