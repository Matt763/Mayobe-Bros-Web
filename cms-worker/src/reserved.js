// Names Windows cannot use for a file or folder (CON, PRN, AUX, NUL, COM0-9, LPT0-9), whatever the case and whatever
// extension follows ("con.md", "CON.webp"): a post file, picture or author page with such a name would break every
// Windows checkout of the repository. Trailing dots and spaces are not possible in the names this Worker accepts (the
// slug and picture rules allow only lower-case letters, digits and single hyphens), but they are stripped here too.
const DEVICE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

// True when the part of `name` before its first dot (trailing dots and spaces removed) is a device name.
export function isWindowsReserved(name) {
  if (typeof name !== 'string') return false;
  const base = name.trim().replace(/[. ]+$/, '').split('.')[0].replace(/[ ]+$/, '');
  return DEVICE.test(base);
}

// True when the last path segment of `path` is such a name (a file name, or a folder as the last segment).
export const pathReserved = (path) => typeof path === 'string' && path.split('/').some((seg) => isWindowsReserved(seg));
