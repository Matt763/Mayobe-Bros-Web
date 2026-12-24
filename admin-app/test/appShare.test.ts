import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asShare, timeLeft, countsText, shareMessage, SHARE_TEXT } from '../src/renderer/lib/appShare';
import { navFor, BUILT } from '../src/renderer/shell/nav';
import { mayOpen, type Page } from '../src/renderer/lib/pages';
import { actionLabel } from '../src/renderer/lib/team';
import { featureOfPath } from '../src/main/sitePaths';
import { ROUTES } from '../src/main/routes';
import type { Me } from '../src/renderer/lib/forms';

const setup = { password: true, totp: true, totpRequired: true, recoveryAcked: true, profile: true };
const person = (role: string): Me => ({ id: 1, email: 'a@x.co', name: 'A', role, setup, profile: null });
const counts = { windows: 2, linux: 1, total: 3 };
const none = { windows: 0, linux: 0, total: 0 };
const open = { active: true, url: 'https://mayobebros.com/get-app/abcdefghjk', expiresAt: 2_000_000_000_000, by: 'Ana', link: counts, all: counts };

describe('Share app: who sees it', () => {
  it('the owner and an administrator, never a publisher', () => {
    expect(mayOpen(person('owner'), 'share')).toBe(true);
    expect(mayOpen(person('admin'), 'share')).toBe(true);
    expect(mayOpen(person('publisher'), 'share')).toBe(false);
    expect(BUILT.has('share' as Page)).toBe(true);
    const labels = (role: string) => navFor(person(role)).flatMap((s) => s.items.map((i) => i.label));
    expect(labels('admin')).toContain('Share app');
    expect(labels('publisher')).not.toContain('Share app');
  });
  it('belongs to the app, not to one website', () => {
    for (const name of ['share.get', 'share.start', 'share.stop'] as const) {
      expect(ROUTES[name].path).toBe('/v1/app-share');
      expect(featureOfPath(ROUTES[name].path)).toBeNull();
    }
  });
});

describe('Share app: the server’s answer', () => {
  it('reads an open and a closed page, and refuses anything else', () => {
    expect(asShare(open)).toEqual(open);
    const off = { active: false, url: null, expiresAt: null, by: null, link: none, all: counts };
    expect(asShare(off)).toEqual(off);
    expect(asShare({ ...open, url: 'javascript:alert(1)' })).toBeNull();
    expect(asShare({ ...open, link: { windows: -1, linux: 0, total: 0 } })).toBeNull();
    expect(asShare({ ...open, url: null })).toBeNull(); // open without a link is no answer
    expect(asShare(null)).toBeNull();
    expect(asShare({})).toBeNull();
  });
  it('says how long is left', () => {
    const at = 1_000_000_000_000;
    expect(timeLeft(at + 24 * 3600_000, at)).toBe('24 h');
    expect(timeLeft(at + 23 * 3600_000 + 59 * 60_000, at)).toBe('23 h 59 min');
    expect(timeLeft(at + 5 * 60_000, at)).toBe('5 min');
    expect(timeLeft(at + 20_000, at)).toBe('less than a minute');
    expect(timeLeft(at - 1, at)).toBe('less than a minute');
  });
  it('says the downloads in plain words', () => {
    expect(countsText(none)).toBe('No downloads yet');
    expect(countsText({ windows: 1, linux: 0, total: 1 })).toBe('1 download: 1 Windows, 0 Linux');
    expect(countsText(counts)).toBe('3 downloads: 2 Windows, 1 Linux');
  });
  it('words for refusals, none of them begging or shouting', () => {
    const fail = (status: number, error: string) => ({ ok: false as const, status, error });
    expect(shareMessage(fail(404, 'not_found'))).toBe(SHARE_TEXT.notYet);
    expect(shareMessage(fail(403, 'forbidden'))).toBe(SHARE_TEXT.forbidden);
    expect(shareMessage(fail(429, 'rate_limited'))).toBe(SHARE_TEXT.slow);
    expect(shareMessage(fail(0, 'network'))).toBe(SHARE_TEXT.failed);
    expect(Object.values(SHARE_TEXT).join(' ')).not.toMatch(/\bcode\b|sorry|please|!/i);
  });
  it('the activity log names both actions', () => {
    expect(actionLabel('app.share_started')).toBe('Opened the app’s download page');
    expect(actionLabel('app.share_stopped')).toBe('Closed the app’s download page');
  });
});

describe('the page’s own code', () => {
  it('no screen or screen module loads zod: it tries eval, which the app’s content rules refuse and log', () => {
    const root = fileURLToPath(new URL('../src/renderer', import.meta.url));
    const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p) : /\.(svelte|ts)$/.test(n) ? [p] : [];
    });
    expect(files(root).filter((f) => /from 'zod'/.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
});
