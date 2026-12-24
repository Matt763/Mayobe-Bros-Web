// Light / Dark / System is kept by main too (userData/theme.json), so the window and the splash wear the right mode
// on the very first frame, before the renderer has read its own copy.
import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readThemeFile, readThemeChoice, rendererQuery, saveThemeChoice, writeThemeFile, windowBackground, isThemePref } from '../src/main/theme';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mb-theme-'));
  file = join(dir, 'theme.json');
});

describe('readThemeFile', () => {
  it('is System for a missing file, garbage, or a value it does not know', () => {
    expect(readThemeFile(file)).toBe('system');
    writeFileSync(file, 'not json {');
    expect(readThemeFile(file)).toBe('system');
    writeFileSync(file, '{"pref":"purple"}');
    expect(readThemeFile(file)).toBe('system');
    writeFileSync(file, '"dark"');
    expect(readThemeFile(file)).toBe('system');
    writeFileSync(file, '{"pref":["dark"]}');
    expect(readThemeFile(file)).toBe('system');
    writeFileSync(file, 'null');
    expect(readThemeFile(file)).toBe('system');
  });
  it('is System when the path is a folder', () => {
    mkdirSync(join(dir, 'folder.json'));
    expect(readThemeFile(join(dir, 'folder.json'))).toBe('system');
  });
  it('reads the three choices', () => {
    for (const p of ['light', 'dark', 'system'] as const) {
      writeFileSync(file, JSON.stringify({ pref: p }));
      expect(readThemeFile(file)).toBe(p);
    }
  });
});

describe('writeThemeFile', () => {
  it('writes {"pref": ...} for the three choices and reads back the same', () => {
    for (const p of ['dark', 'light', 'system'] as const) {
      expect(writeThemeFile(file, p)).toBe(true);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pref: p });
      expect(readThemeFile(file)).toBe(p);
    }
    // written by a rename: no temporary file is left behind
    expect(readdirSync(dir)).toEqual(['theme.json']);
  });
  it('refuses anything else and writes nothing', () => {
    for (const bad of ['purple', 'Dark', '', ' light', 'system\n', '__proto__']) {
      expect(writeThemeFile(file, bad)).toBe(false);
      expect(existsSync(file)).toBe(false);
    }
    expect(writeThemeFile(file, 'dark')).toBe(true);
    expect(writeThemeFile(file, 'purple')).toBe(false);
    expect(readThemeFile(file)).toBe('dark');
  });
  it('answers false when the folder is not there (and throws nothing)', () => {
    expect(writeThemeFile(join(dir, 'missing', 'theme.json'), 'dark')).toBe(false);
  });
});

describe('the first paint', () => {
  it('uses the splash colours for the window background', () => {
    expect(windowBackground(false)).toBe('#f6f3ed');
    expect(windowBackground(true)).toBe('#11100e');
  });
  it('knows exactly the three choices', () => {
    expect(['light', 'dark', 'system'].every(isThemePref)).toBe(true);
    expect([undefined, null, 1, 'purple', 'LIGHT', {}].some(isThemePref)).toBe(false);
  });
});

describe('readThemeChoice and the renderer query', () => {
  it('is null (no choice saved) for a missing, broken or unknown file, and the choice otherwise', () => {
    expect(readThemeChoice(file)).toBeNull();
    writeFileSync(file, '{"pref":"purple"}');
    expect(readThemeChoice(file)).toBeNull();
    writeFileSync(file, 'not json {');
    expect(readThemeChoice(file)).toBeNull();
    writeFileSync(file, '{"pref":"light"}');
    expect(readThemeChoice(file)).toBe('light');
  });
  it('puts only splash=off (the tests) in the address, never the theme', () => {
    expect(rendererQuery({ splashOff: false })).toEqual({});
    expect(rendererQuery({ splashOff: true })).toEqual({ splash: 'off' });
  });
  it('saveThemeChoice: tries a failed write once more, then reports it', () => {
    const log: string[] = [];
    let n = 0;
    expect(saveThemeChoice(file, 'dark', (m) => log.push(m), () => ++n === 2)).toBe(true);
    expect([n, log.length]).toEqual([2, 0]);
    n = 0;
    expect(saveThemeChoice(file, 'light', (m) => log.push(m), () => (++n, false))).toBe(false);
    expect(n).toBe(2);
    expect(log).toHaveLength(1);
    expect(log[0]).toContain('light');
    expect(saveThemeChoice(file, 'system', (m) => log.push(m))).toBe(true);
    expect(readThemeChoice(file)).toBe('system');
  });
});
