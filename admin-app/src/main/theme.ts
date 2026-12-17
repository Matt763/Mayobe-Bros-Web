// Light / Dark / System, as main keeps it (userData/theme.json, written through the renderer's setThemePref call), so
// the window's own colour and the splash (prefers-color-scheme follows nativeTheme.themeSource) already match the
// person's choice on the very first frame. Main holds the CURRENT choice in memory (the file's at launch, then every
// setThemePref) and is the one source of truth: the preload asks it synchronously on every load of the page (a reload
// included) and the renderer starts from that answer (theme/apply.ts), so a reload can never bring back an older
// choice. Plain Node: no 'electron' import, so the tests run without it.
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import type { ThemePref } from '../shared/ipc';

export type { ThemePref };

export const isThemePref = (v: unknown): v is ThemePref => v === 'light' || v === 'dark' || v === 'system';

/** The window's colour before the page paints: the splash's own (brand/splash.css, the window shows it first). */
export function windowBackground(dark: boolean): string {
  return dark ? '#070d2b' : '#f4f7fc';
}

/** The saved choice, or null when there is none: a missing, unreadable, oversized or unknown file. */
export function readThemeChoice(path: string): ThemePref | null {
  try {
    if (statSync(path).size > 1024) return null;
    const v = (JSON.parse(readFileSync(path, 'utf8')) as { pref?: unknown } | null)?.pref;
    return isThemePref(v) ? v : null;
  } catch {
    return null;
  }
}

/** The saved choice; System when there is none. */
export function readThemeFile(path: string): ThemePref {
  return readThemeChoice(path) ?? 'system';
}

/** The renderer's address query: only `splash=off` (MB_SPLASH=off, the e2e tests). The theme is never put in the
 * address: an address stays the same across a reload, the choice does not (the preload asks main instead). */
export function rendererQuery(o: { splashOff: boolean }): Record<string, string> {
  return o.splashOff ? { splash: 'off' } : {};
}

/** Saves one of the three choices as {"pref": ...}: written to a new temporary file, then renamed over the old one, so
 * a crash never leaves half a file. Anything else is refused and nothing is written. */
export function writeThemeFile(path: string, pref: string): boolean {
  if (!isThemePref(pref)) return false;
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ pref }), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
    return true;
  } catch {
    try {
      unlinkSync(tmp);
    } catch {
      /* never created */
    }
    return false;
  }
}

/** Saves the choice for the next launch; a failed write is tried once more and then reported (`log`), because the
 * file is what the next launch starts from. True when it was written. */
export function saveThemeChoice(path: string, pref: ThemePref, log: (msg: string) => void, write = writeThemeFile): boolean {
  if (write(path, pref) || write(path, pref)) return true;
  log(`theme: could not save the choice "${pref}" to ${path}; the next launch may start from the old one`);
  return false;
}
