// toWebp (src/renderer/lib/picture.ts) on a real canvas: Electron's own Chromium, the same createImageBitmap,
// OffscreenCanvas and WebP encoder the app's renderer uses (Vitest runs in Node, which has none of them; nothing is
// mocked here). The module is bundled as it is in the app, loaded into a bare sandboxed window, and fed pictures made
// in the page (no binary fixtures). Each result is read back by the CMS server's own header reader (webp.js), so what
// passes here is what the server accepts. Needs no dev server.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import { webpInfo } from '../site/cms-worker/src/webp.js';

const SRC = fileURLToPath(new URL('../src/renderer/lib/picture.ts', import.meta.url));
const extra = process.env.E2E_NO_SANDBOX === '1' ? ['--no-sandbox'] : [];

let app: ElectronApplication;
let win: Page;

test.beforeAll(async () => {
  const bundle = await rolldown({ input: SRC, logLevel: 'silent' });
  const { output } = await bundle.generate({ format: 'iife', name: 'Picture' });
  const dir = mkdtempSync(join(process.env.E2E_DIR || tmpdir(), 'picture-'));
  const main = join(dir, 'main.cjs');
  writeFileSync(main, `const { app, BrowserWindow } = require('electron');
app.whenReady().then(() => {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  w.loadURL('data:text/html,<!doctype html><meta charset=utf-8><title>picture harness</title>');
});
app.on('window-all-closed', () => app.quit());
`);
  app = await electron.launch({ args: [...extra, `--user-data-dir=${join(dir, 'user')}`, main] });
  win = await app.firstWindow();
  await win.waitForLoadState();
  await win.addScriptTag({ content: output[0].code });
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
});

type Out = { ok: true; width: number; height: number; quality: number; size: number; type: string; b64: string } | { ok: false; error: string };

/** Makes a picture in the page (kind: 'photo' = smooth shapes, 'noise' = random pixels), encodes it as `type`, then runs toWebp. */
function convert(w: number, h: number, kind: 'photo' | 'noise', type: string): Promise<Out> {
  return win.evaluate(async ({ w, h, kind, type }) => {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d')!;
    if (kind === 'noise') {
      const img = g.createImageData(w, h);
      const a = img.data;
      let s = 12345;
      for (let i = 0; i < a.length; i += 4) {
        s = (s * 1103515245 + 12345) >>> 0;
        a[i] = s & 255;
        a[i + 1] = (s >>> 8) & 255;
        a[i + 2] = (s >>> 16) & 255;
        a[i + 3] = 255;
      }
      g.putImageData(img, 0, 0);
    } else {
      const grad = g.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#0b1a3a');
      grad.addColorStop(1, '#f2b134');
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
      for (let i = 0; i < 40; i++) {
        g.fillStyle = `hsl(${(i * 37) % 360} 70% 55%)`;
        g.beginPath();
        g.arc((i * 211) % w, (i * 137) % h, 40 + (i % 7) * 30, 0, Math.PI * 2);
        g.fill();
      }
    }
    const src = await c.convertToBlob({ type, quality: 0.92 });
    try {
      const r = await (window as any).Picture.toWebp(src, { maxSide: 1400, maxBytes: 250_000 });
      const bytes = new Uint8Array(await r.blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { ok: true as const, width: r.width, height: r.height, quality: r.quality, size: r.blob.size, type: r.blob.type, b64: btoa(bin) };
    } catch (e) {
      return { ok: false as const, error: (e as Error).message };
    }
  }, { w, h, kind, type });
}

function serverReads(b64: string) {
  return webpInfo(new Uint8Array(Buffer.from(b64, 'base64')));
}

test('a 3000 x 2000 JPEG becomes a 1400 x 933 WebP under 250 KB', async () => {
  const r = await convert(3000, 2000, 'photo', 'image/jpeg');
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect([r.width, r.height]).toEqual([1400, 933]);
  expect(r.type).toBe('image/webp');
  expect(r.size).toBeLessThanOrEqual(250_000);
  expect(r.quality).toBe(0.86);
  expect(serverReads(r.b64)).toEqual({ width: 1400, height: 933 });
});

test('a 400 px wide picture is refused as picture_too_small', async () => {
  const r = await convert(400, 300, 'photo', 'image/png');
  expect(r).toEqual({ ok: false, error: 'picture_too_small' });
});

test('a tall 800 x 2000 picture would end 560 px wide: refused as picture_too_small', async () => {
  const r = await convert(800, 2000, 'photo', 'image/jpeg');
  expect(r).toEqual({ ok: false, error: 'picture_too_small' });
});

test('a noisy 1400 px picture still ends under 250 KB', async () => {
  test.setTimeout(120_000);
  const r = await convert(1400, 1400, 'noise', 'image/png');
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.type).toBe('image/webp');
  expect(r.size).toBeLessThanOrEqual(250_000);
  expect(Math.max(r.width, r.height)).toBeLessThanOrEqual(1400);
  expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(600);
  const info = serverReads(r.b64);
  expect(info).toEqual({ width: r.width, height: r.height });
  console.log(`noisy picture: ${r.width} x ${r.height}, ${Math.round(r.size / 1024)} KB at quality ${r.quality}`);
});

test('bytes that are not a picture are refused as picture_unreadable', async () => {
  const r = await win.evaluate(async () => {
    try {
      await (window as any).Picture.toWebp(new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' }));
      return 'converted';
    } catch (e) {
      return (e as Error).message;
    }
  });
  expect(r).toBe('picture_unreadable');
});
