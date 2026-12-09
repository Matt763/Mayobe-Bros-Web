import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readBounds, writeBounds, clampToDisplays, MIN_W, MIN_H, type Rect } from '../src/main/windowState';

const primary: Rect = { x: 0, y: 0, width: 1920, height: 1040 };
const second: Rect = { x: 1920, y: 0, width: 1280, height: 1000 };
const made: string[] = [];
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), 'mb-ws-'));
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

describe('readBounds / writeBounds', () => {
  it('a missing file gives null', () => {
    expect(readBounds(join(dir(), 'window.json'))).toBeNull();
  });
  it('a broken or odd file gives null', () => {
    const d = dir();
    for (const body of ['{not json', '[]', 'null', '{"x":1}', '{"x":"1","y":0,"width":900,"height":700}', '{"x":0,"y":0,"width":1e9,"height":700}', '{"x":0.5,"y":0,"width":1000,"height":700}']) {
      const f = join(d, 'window.json');
      writeFileSync(f, body);
      expect(readBounds(f), body).toBeNull();
    }
  });
  it('round-trips the bounds and the maximised flag', () => {
    const f = join(dir(), 'window.json');
    writeBounds(f, { x: 40, y: 30, width: 1300, height: 860, maximized: true });
    expect(readBounds(f)).toEqual({ x: 40, y: 30, width: 1300, height: 860, maximized: true });
    expect(JSON.parse(readFileSync(f, 'utf8')).width).toBe(1300);
  });
  it('a failed write never throws', () => {
    expect(() => writeBounds(join(dir(), 'no', 'such', 'dir', 'window.json'), { x: 0, y: 0, width: 1000, height: 700 })).not.toThrow();
  });
});

describe('clampToDisplays', () => {
  it('a window on a display stays where it was', () => {
    expect(clampToDisplays({ x: 100, y: 50, width: 1280, height: 820 }, [primary, second])).toEqual({ x: 100, y: 50, width: 1280, height: 820 });
    expect(clampToDisplays({ x: 2000, y: 20, width: 1000, height: 700 }, [primary, second])).toEqual({ x: 2000, y: 20, width: 1000, height: 700 });
  });
  it('a window entirely off every display is moved onto the primary display, centred', () => {
    expect(clampToDisplays({ x: 5000, y: 4000, width: 1280, height: 820 }, [primary, second])).toEqual({ x: 320, y: 110, width: 1280, height: 820 });
  });
  it('a window overlapping a display by 1 px (a sliver at the edge) is moved onto the primary display', () => {
    // saved on a second monitor that is gone: only its left pixel column is still on the 1920 px primary
    expect(clampToDisplays({ x: 1919, y: 100, width: 1280, height: 820 }, [primary])).toEqual({ x: 320, y: 110, width: 1280, height: 820 });
    // 90 px of title bar on screen is not enough to grab it
    expect(clampToDisplays({ x: 1830, y: 100, width: 1280, height: 820 }, [primary]).x).toBe(320);
  });
  it('a window whose title bar is above the top of every display is moved onto the primary display', () => {
    expect(clampToDisplays({ x: 100, y: -700, width: 1280, height: 820 }, [primary])).toEqual({ x: 320, y: 110, width: 1280, height: 820 });
    expect(clampToDisplays({ x: 100, y: -10, width: 1280, height: 820 }, [primary]).y).toBe(110);
  });
  it('a title bar with 100 px or more on a display stays where it is', () => {
    expect(clampToDisplays({ x: 1820, y: 0, width: 1000, height: 700 }, [primary])).toEqual({ x: 1820, y: 0, width: 1000, height: 700 });
  });
  it('a window from an unplugged monitor at a negative position comes back', () => {
    const b = clampToDisplays({ x: -3000, y: -200, width: 1200, height: 800 }, [primary]);
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.y).toBeGreaterThanOrEqual(0);
  });
  it('width and height never below 960 x 640', () => {
    expect([MIN_W, MIN_H]).toEqual([960, 640]);
    const b = clampToDisplays({ x: 10, y: 10, width: 300, height: 200 }, [primary]);
    expect([b.width, b.height]).toEqual([960, 640]);
  });
  it('a window larger than the display is fitted to it (but not below the minimum)', () => {
    const b = clampToDisplays({ x: 0, y: 0, width: 4000, height: 3000 }, [primary]);
    expect([b.width, b.height]).toEqual([1920, 1040]);
    const tiny = clampToDisplays({ x: 0, y: 0, width: 4000, height: 3000 }, [{ x: 0, y: 0, width: 800, height: 600 }]);
    expect([tiny.width, tiny.height]).toEqual([960, 640]);
  });
  it('the maximised flag is kept', () => {
    expect(clampToDisplays({ x: 0, y: 0, width: 1000, height: 700, maximized: true }, [primary]).maximized).toBe(true);
  });
  it('no display known: position kept, sizes at least the minimum', () => {
    expect(clampToDisplays({ x: 5, y: 5, width: 100, height: 100 }, [])).toEqual({ x: 5, y: 5, width: 960, height: 640 });
  });
});
