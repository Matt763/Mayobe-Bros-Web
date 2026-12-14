#!/usr/bin/env node
// Renders every CMS email (cms-worker/src/mail.js) to HTML, plain text and PNG screenshots, light and dark, at 600 and
// 320 px, so a person can look at them before anything is sent. Output: $HOME/.cache/mayobe-email-preview/cms/ (never
// the repo): <name>.html, <name>.txt, <name>-<width>-<light|dark>.png. Also prints the size of each email and, when
// sharp is installed in ~/design-tools, the contrast measured on the rendered pixels of the OTP block.
//
// Usage: node scripts/tools/cms-email-preview.mjs [--no-shots] [--widths 600,320]
// The logo address (https://mayobebros.com/assets/email/logo.png) is rewritten to this repo's file for the screenshots
// only; the .html written to the cache is the real output. Chromium is driven over the DevTools protocol like
// scripts/tools/email-preview.mjs does (dark mode is the real prefers-color-scheme feature).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findChrome } from '../lib/share.mjs';
import { contrast, PAIRS } from '../../cms-worker/src/mail-tokens.js';
import * as M from '../../cms-worker/src/mail.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(os.homedir(), '.cache', 'mayobe-email-preview', 'cms');
const args = process.argv.slice(2);
const noShots = args.includes('--no-shots');
const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] || '' : '');
const WIDTHS = (opt('--widths') || '600,320').split(',').map(Number).filter((w) => w >= 200 && w <= 2000);
const LOGO = 'https://mayobebros.com/assets/email/logo.png';
if (OUT.startsWith(ROOT + path.sep)) throw new Error('preview output must not be inside the repo');
let sharp = null;
try { sharp = createRequire(path.join(os.homedir(), 'design-tools', 'x.js'))('sharp'); } catch { /* no pixel contrast */ }

const AT = Date.UTC(2026, 11, 9, 14, 5);
const SAMPLES = [
  ['otp-login', M.codeEmail({ code: 'K7P3M', device: 'Office laptop (Windows)', at: AT, purpose: 'login' })],
  ['otp-accept', M.codeEmail({ code: '9XW4H', device: 'Home PC', at: AT, purpose: 'accept' })],
  ['alert-new-device', M.alertEmail({ name: 'Peter Pub', device: 'Peter laptop', at: AT })],
  ['notice-password', M.noticeEmail({ kind: 'password', name: 'Peter Pub', at: AT })],
  ['notice-authenticator', M.noticeEmail({ kind: 'authenticator', name: 'Owen Owner', owner: true, at: AT })],
  ['notice-backup-renewed', M.noticeEmail({ kind: 'backup_renewed', name: 'Peter Pub', at: AT })],
  ['notice-backup-used', M.noticeEmail({ kind: 'backup_used', name: 'Peter Pub', left: 7, at: AT })],
  ['notice-lock', M.noticeEmail({ kind: 'lock', name: 'Peter Pub', minutes: 15, at: AT })],
  ['notice-lock-otp', M.noticeEmail({ kind: 'lock_otp', name: 'Peter Pub', minutes: 15, at: AT })],
  ['notice-otp-locked', M.noticeEmail({ kind: 'otp_locked', name: 'Peter Pub', at: AT })],
  ['alert-long-names', M.alertEmail({ name: 'Wilhelmina Mwakalinga-Kitwana the Third', device: 'A very long device name for a laptop ok', at: AT })],
];

async function startChrome(bin) {
  const profile = fs.mkdtempSync(path.join(os.homedir(), '.cache', 'mb-email-chrome-'));
  const proc = spawn(bin, ['--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('Chromium did not start')), 20000);
    proc.stderr.on('data', (c) => { buf += c; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(t); resolve(m[1]); } });
    proc.on('exit', (code) => { clearTimeout(t); reject(new Error(`Chromium exited (${code})`)); });
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map(), waiters = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
    else if (m.method) for (const w of waiters.slice()) if (w.method === m.method && w.sessionId === m.sessionId) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
  const once = (method, sessionId) => new Promise((res) => waiters.push({ method, sessionId, res }));
  const close = () => { try { ws.close(); } catch { /* closing anyway */ } proc.kill(); fs.rmSync(profile, { recursive: true, force: true }); };
  return { send, once, close };
}

async function shoot(cdp, file, png, width, dark) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => cdp.send(m, p, sessionId);
  await s('Page.enable');
  await s('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 500 });
  await s('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
  const loaded = cdp.once('Page.loadEventFired', sessionId);
  await s('Page.navigate', { url: pathToFileURL(file).href });
  await loaded;
  const { result } = await s('Runtime.evaluate', { expression: 'JSON.stringify({h: Math.ceil(document.documentElement.scrollHeight), w: document.documentElement.scrollWidth, otp: (() => { const e = document.querySelector(".mb-otp"); if (!e) return null; const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()})', returnByValue: true });
  const m = JSON.parse(result.value);
  const height = Math.max(400, Math.min(m.h || 800, 8000));
  await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
  const { data } = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(png, Buffer.from(data, 'base64'));
  await cdp.send('Target.closeTarget', { targetId });
  return { overflow: m.w > width ? m.w : 0, otp: m.otp };
}

// Contrast on the rendered pixels of the OTP block: background = the most common colour, text = the pixel furthest from it.
const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const lum = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
async function otpContrast(png, box) {
  const [x, y, w, h] = box.map((n, i) => Math.max(0, Math.floor(i < 2 ? n + 6 : n - 12)));
  const { data, info } = await sharp(png).extract({ left: x, top: y, width: w, height: h }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const count = new Map();
  for (let i = 0; i < data.length; i += info.channels) { const k = `${data[i]},${data[i + 1]},${data[i + 2]}`; count.set(k, (count.get(k) || 0) + 1); }
  const bg = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number);
  const bl = lum(...bg);
  let far = bl;
  for (let i = 0; i < data.length; i += info.channels) { const l = lum(data[i], data[i + 1], data[i + 2]); if (Math.abs(l - bl) > Math.abs(far - bl)) far = l; }
  return (Math.max(bl, far) + 0.05) / (Math.min(bl, far) + 0.05);
}

fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (/\.(png|html|txt)$/.test(f)) fs.rmSync(path.join(OUT, f));
let failed = 0;
for (const [fg, bg, label] of PAIRS) if (contrast(fg, bg) < 4.5) { failed++; console.log(`FAIL ${label}`); }
console.log(failed ? `${failed} token pair(s) FAIL` : `all ${PAIRS.length} token pairs pass (>= 4.5)`);

const bin = noShots ? '' : findChrome();
if (!noShots && !bin) console.warn('No Chromium found (set CHROME_BIN): writing HTML and text only.');
const cdp = bin ? await startChrome(bin) : null;
const shotDir = fs.mkdtempSync(path.join(os.homedir(), '.cache', 'mb-email-render-'));
try {
  for (const [name, out] of SAMPLES) {
    fs.writeFileSync(path.join(OUT, `${name}.html`), out.html);
    fs.writeFileSync(path.join(OUT, `${name}.txt`), `Subject: ${out.subject}\n\n${out.text}`);
    const size = Buffer.byteLength(out.html);
    const notes = [];
    if (cdp) {
      const render = path.join(shotDir, `${name}.html`);
      fs.writeFileSync(render, out.html.replace(LOGO, pathToFileURL(path.join(ROOT, 'assets/email/logo.png')).href));
      for (const width of WIDTHS) for (const dark of [false, true]) {
        const png = path.join(OUT, `${name}-${width}-${dark ? 'dark' : 'light'}.png`);
        const r = await shoot(cdp, render, png, width, dark);
        if (r.overflow) { notes.push(`OVERFLOW ${width}px -> ${r.overflow}px`); failed++; }
        if (r.otp && sharp) { const c = await otpContrast(png, r.otp); notes.push(`OTP ${width}${dark ? 'd' : 'l'} ${c.toFixed(1)}:1${c < 4.5 ? ' FAIL' : ''}`); if (c < 4.5) failed++; }
      }
    }
    console.log(`${name.padEnd(24)} ${String(size).padStart(6)} bytes ${size < 40000 ? '' : 'OVER 40,000 '}${notes.join('  ')}`);
    console.log(`  subject: ${out.subject}`);
  }
} finally {
  cdp?.close();
  fs.rmSync(shotDir, { recursive: true, force: true });
}
console.log(`\nWritten to ${OUT}`);
if (failed) process.exitCode = 1;
