// The window's size and place, remembered between runs in userData/window.json. Plain Node (no electron import), so
// the tests run without Electron. A window saved on a monitor that is gone comes back onto the primary display.
import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

export const MIN_W = 960;
export const MIN_H = 640;
const MAX_SIDE = 100_000;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Bounds extends Rect {
  maximized?: boolean;
}

const int = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

/** The saved bounds, or null when there are none or the file is not what this app writes. */
export function readBounds(file: string): Bounds | null {
  let v: unknown;
  try {
    v = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (!int(o.x, -MAX_SIDE, MAX_SIDE) || !int(o.y, -MAX_SIDE, MAX_SIDE) || !int(o.width, 1, MAX_SIDE) || !int(o.height, 1, MAX_SIDE)) return null;
  const b: Bounds = { x: o.x, y: o.y, width: o.width, height: o.height };
  if (o.maximized === true) b.maximized = true;
  return b;
}

/** Saves the bounds (written to a temporary file, then renamed). A failure is ignored: the next run starts at the
 * default size. */
export function writeBounds(file: string, b: Bounds): void {
  const out: Bounds = { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) };
  if (b.maximized) out.maximized = true;
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(out), { mode: 0o600, flag: 'wx' }); // a new file only, then renamed (Electron review M11)
    renameSync(tmp, file);
  } catch {
    try {
      unlinkSync(tmp);
    } catch {
      /* it was never written */
    }
    /* read-only folder or full disk: nothing to do */
  }
}

/** The strip of the window that must be on a display so it can be grabbed and moved: its top 40 px (the title bar),
 * across at least 100 px of width. */
export const GRAB_H = 40;
export const GRAB_W = 100;

/** Whether the window's title bar is on display `d` enough to grab: all of its 40 px height, 100 px or more of width. */
function grabbable(w: Rect, d: Rect): boolean {
  const across = Math.min(w.x + w.width, d.x + d.width) - Math.max(w.x, d.x);
  return across >= GRAB_W && w.y >= d.y && w.y + GRAB_H <= d.y + d.height;
}

/**
 * Bounds that fit the displays (`displays[0]` is the primary display's work area). Width and height are never below
 * 960 x 640 nor (above that) larger than the display; a window whose title bar is not on a display (top 40 px across
 * at least 100 px of width) is centred on the primary one.
 */
export function clampToDisplays(b: Bounds, displays: Rect[]): Bounds {
  const out: Bounds = { x: b.x, y: b.y, width: Math.max(MIN_W, b.width), height: Math.max(MIN_H, b.height) };
  if (b.maximized) out.maximized = true;
  if (!displays.length) return out;
  let home = displays.find((d) => grabbable(out, d));
  const d = home ?? displays[0];
  out.width = Math.max(MIN_W, Math.min(out.width, d.width));
  out.height = Math.max(MIN_H, Math.min(out.height, d.height));
  if (home && !grabbable(out, home)) home = undefined; // fitting the size moved the title bar off its display
  if (!home) {
    out.x = d.x + Math.round((d.width - out.width) / 2);
    out.y = d.y + Math.round((d.height - out.height) / 2);
  }
  return out;
}
