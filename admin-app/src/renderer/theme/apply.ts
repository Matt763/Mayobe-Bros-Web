// Writes the theme to <html>: data-role, data-mode and one --t-<token> custom property per token (theme.css reads
// only those). The role comes from the server's `me.role`; Light / Dark / System is this computer's choice.
import { writable } from 'svelte/store';
import { ROLE_THEMES, BRAND, TONES, type Role, type Mode, type Pref, type Theme } from './tokens';
import type { CmsBridge } from '../lib/cms';

export const THEME_KEY = 'mb-admin-theme';

const kebab = (k: string) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export function effectiveMode(pref: Pref, systemDark: boolean): Mode {
  return pref === 'system' ? (systemDark ? 'dark' : 'light') : pref;
}

/** The role whose colours the app wears. The brand theme (null) before sign-in, while locked, until setup is done,
 * and for a role this app does not know (spec 5.1: sign-in, unlock and setup wear the brand). */
export function themeRoleFor(me: { role: string } | null, locked: boolean, setUp: boolean): Role | null {
  if (!me || locked || !setUp) return null;
  return me.role === 'owner' || me.role === 'admin' || me.role === 'publisher' ? me.role : null;
}

export function themeFor(role: Role | null, mode: Mode): Theme {
  return role ? ROLE_THEMES[role][mode] : BRAND[mode];
}

/** `null` = before sign-in (the brand theme). */
export function applyTheme(role: Role | null, mode: Mode): void {
  const root = document.documentElement;
  const t = themeFor(role, mode);
  for (const [k, v] of Object.entries(t)) {
    if (k === 'mesh') (v as string[]).forEach((c, i) => root.style.setProperty(`--t-mesh-${i + 1}`, c));
    else root.style.setProperty(`--t-${kebab(k)}`, v as string);
  }
  for (const [k, v] of Object.entries(TONES[mode])) root.style.setProperty(`--t-tone-${k}`, v);
  root.dataset.role = role ?? 'brand';
  root.dataset.mode = mode;
  root.classList.toggle('dark', mode === 'dark'); // older code (preview) still reads the class
  root.style.colorScheme = mode;
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

const isPref = (v: unknown): v is Pref => v === 'light' || v === 'dark' || v === 'system';

/** Where the choice starts. Main's copy (userData/theme.json), given in the address as `?theme=`, wins: it is what
 * painted the window and the splash, so the app never switches mode after the first frame, and main needs no answer.
 * Without it (no file yet, as on the first launch after this update, or a file main could not read) this computer's
 * copy (`stored`, localStorage) is used and main is told once. Pure. */
export function startPref(search: string, stored: string | null): { pref: Pref; mainHas: Pref | null } {
  let fromMain: string | null = null;
  try {
    fromMain = new URLSearchParams(search).get('theme');
  } catch {
    /* no address to read */
  }
  if (isPref(fromMain)) return { pref: fromMain, mainHas: fromMain };
  return { pref: isPref(stored) ? stored : 'system', mainHas: null };
}

function startOf(): { pref: Pref; mainHas: Pref | null } {
  let search = '';
  let stored: string | null = null;
  try {
    search = globalThis.location?.search ?? '';
  } catch {
    /* no window (the tests) */
  }
  try {
    stored = storage()?.getItem(THEME_KEY) ?? null;
  } catch {
    /* storage off */
  }
  return startPref(search, stored);
}

/** Tells main the choice (fire and forget), so the window and the splash wear it on the next launch's first frame.
 * Read from the global bridge here (not lib/cms.ts) so this module still loads where there is no window (the tests). */
function tellMain(p: Pref): void {
  try {
    const bridge = (globalThis as { cms?: Partial<Pick<CmsBridge, 'setThemePref'>> }).cms;
    bridge?.setThemePref?.(p)?.catch(() => {});
  } catch {
    /* no bridge, or main refused: the renderer's own copy still holds the choice */
  }
}

const start = startOf();
/** What main last heard (or started from): it is told only when the choice differs, not on every launch. */
let mainHas: Pref | null = start.mainHas;

/** Light / Dark / System (default), kept on this computer under `mb-admin-theme` and by main (for the first paint). */
export const themePref = writable<Pref>(start.pref);
themePref.subscribe((p) => {
  try {
    storage()?.setItem(THEME_KEY, p);
  } catch {
    /* storage full or off: the choice lasts this session */
  }
  if (p !== mainHas) {
    mainHas = p;
    tellMain(p);
  }
});
