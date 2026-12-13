// Light / Dark / System, as main keeps it (userData/theme.json, written through the renderer's setThemePref call), so
// the window's own colour and the splash (prefers-color-scheme follows nativeTheme.themeSource) already match the
// person's choice on the very first frame. The renderer keeps its own copy too (theme/apply.ts); main gives it this
// file's choice in the address (?theme=) and the renderer starts from it, so the two never disagree after the first
// frame (the file is what painted it). Plain Node: no 'electron' import, so the tests run without it.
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

/** The renderer's address query: `splash=off` (MB_SPLASH=off, the e2e tests) and `theme=<choice>` when the file holds
 * one (none: the renderer keeps its own copy and tells main). */
export function rendererQuery(o: { splashOff: boolean; theme: ThemePref | null }): Record<string, string> {
  const q: Record<string, string> = {};
  if (o.splashOff) q.splash = 'off';
  if (o.theme && isThemePref(o.theme)) q.theme = o.theme;
  return q;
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
