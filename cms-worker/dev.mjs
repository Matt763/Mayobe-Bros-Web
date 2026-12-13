#!/usr/bin/env node
// Local DEV server for the CMS Worker (never deployed). Serves the Worker's own code on 127.0.0.1 only, with:
//   - D1: Node's SQLite in a file, ~/.cache/mayobe-cms-dev/cms.sqlite, every migration applied once, in order;
//   - R2: in memory (draft pictures are gone when the server stops);
//   - GitHub: FakeGitHub, loaded from the local repository's files. Commits made in dev change only that fake,
//     never the real repository; nothing is sent to GitHub or to the live site.
//   - Email: a fake Email Service binding. Every message is appended to ~/.cache/mayobe-cms-dev/outbox.jsonl (mode 600,
//     one JSON line {to, subject, text, at}) and an email OTP is printed: "[mail] to=<address> code=<code>".
//     MAYOBE_CMS_DEV_MAIL_FAIL=1 makes every send throw E_RECIPIENT_NOT_ALLOWED (to try mail_unavailable).
// Secrets (PEPPER, TOTP_KEY) are made once and kept in ~/.cache/mayobe-cms-dev/secrets.json (mode 600), never printed.
//   node cms-worker/dev.mjs [--port 8790] [--repo <path>] [--reset]
// --reset deletes the dev files first (users, drafts, sessions, secrets); it refuses a folder holding anything else.
// MAYOBE_CMS_DEV_DIR overrides the folder. Needs Node 22.5 or newer (node:sqlite).
// Dev-only controls of the fake GitHub, for the app's end-to-end tests (answered here, before the Worker; the Worker
// itself has no such routes, and they answer only callers on this machine):
//   POST /__dev/github/move-head {files: {path: text | null}}  another push: a new head with these files changed
//   POST /__dev/github/run {sha, state: queued|in_progress|success|failure}  a deploy run for that commit
//   POST /__dev/github/live {sha}  the live site's /build.json now reports that commit
//   GET  /__dev/github/commits  the commits made through the Worker, with the text of each text file
//   POST /__dev/github/fail-file {path: "content/posts/<slug>.md" | null}  reading that one post file fails (a GitHub
//        error) until it is called again with another path or null: for the app's Retry of a quality report row
//   POST /__dev/delay {ms: 0..15000, path?: "/v1/..."}  every later request whose path starts with `path` (every
//        request when it is left out) is answered `ms` later: for the app's loaders (e2e/loading.spec.ts); 0 ends it
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import worker from './src/index.js';
import { wrapD1 } from '../scripts/lib/d1-shim.mjs';
import { makeR2 } from './test/helpers.mjs';
import { FakeGitHub } from './test/fake-github.mjs';
import { ownerInviteSql } from './scripts/owner-invite.mjs';

const HOST = '127.0.0.1'; // this machine only
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.join(HERE, 'migrations');
const DEV_EMAIL = 'owner@dev.local';
const DEV_FILES = new Set(['cms.sqlite', 'cms.sqlite-wal', 'cms.sqlite-shm', 'cms.sqlite-journal', 'secrets.json', 'outbox.jsonl']);
const CODE_LINE = /^ *([23456789A-HJKMNP-Z]{3}) ([23456789A-HJKMNP-Z]{2}) *$/m; // the code line of a sign-in email
const BODY_MAX =32 * 1024 * 1024; // the Worker applies its own, smaller limits

const USAGE = `Usage: node cms-worker/dev.mjs [--port 8790] [--repo <path>] [--reset]
Local development server for the CMS Worker. It listens on ${HOST} only and talks to a fake GitHub
loaded from the local repository: nothing is committed to the real repository or sent anywhere.`;

function args() {
  try {
    const { values } = parseArgs({
      options: {
        port: { type: 'string', default: '8790' },
        repo: { type: 'string', default: path.resolve(HERE, '..') },
        reset: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h' },
      },
    });
    return values;
  } catch {
    console.error(USAGE);
    process.exit(1);
  }
}

// Every *.sql in migrations/, applied once each (the names applied are kept in _dev_migrations).
function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE IF NOT EXISTS _dev_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const done = new Set(db.prepare('SELECT name FROM _dev_migrations').all().map((r) => r.name));
  for (const name of fs.readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
    if (done.has(name)) continue;
    db.exec('BEGIN');
    try {
      db.exec(fs.readFileSync(path.join(MIGRATIONS, name), 'utf8'));
      db.prepare('INSERT INTO _dev_migrations (name, applied_at) VALUES (?, ?)').run(name, Date.now());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${name} failed: ${e.message}`);
    }
  }
  return db;
}

function secrets(dir) {
  const file = path.join(dir, 'secrets.json');
  if (fs.existsSync(file)) {
    fs.chmodSync(file, 0o600);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  const s = { PEPPER: randomBytes(32).toString('base64url'), TOTP_KEY: randomBytes(32).toString('base64') };
  fs.writeFileSync(file, `${JSON.stringify(s)}\n`, { mode: 0o600 });
  return s;
}

// The files the Worker reads from GitHub and from the live site, taken from the local repository.
function repoFiles(repo) {
  const files = new Map();
  const add = (rel, binary = false) => {
    const abs = path.join(repo, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) files.set(rel, binary ? new Uint8Array(fs.readFileSync(abs)) : fs.readFileSync(abs, 'utf8'));
  };
  const each = (dir, re, binary) => {
    const abs = path.join(repo, dir);
    if (!fs.existsSync(abs)) return;
    for (const name of fs.readdirSync(abs).sort()) if (re.test(name)) add(`${dir}/${name}`, binary);
  };
  for (const f of ['content/categories.json', 'site.config.json', 'data/search.json', 'data/post-index.json', 'data/tags.json', 'ads.txt']) add(f);
  each('content/posts', /\.md$/, false);
  each('content/pages', /\.(html|md)$/, false); // the AdSense readiness route reads the policy pages

  // real bytes: the publish guards compare git blob ids, so a stand-in file would look like a different picture
  each('assets/posts', /\.webp$/, true);
  each('assets/img/authors', /\.webp$/, true);
  if (!files.has('content/categories.json') || !files.has('site.config.json')) {
    throw new Error(`${repo} does not look like the site repository (content/categories.json and site.config.json are needed).`);
  }
  return files;
}

// A throwaway GitHub App key: FakeGitHub only checks that a signed JWT arrives.
async function devAppKey() {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify'],
  );
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
  return `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
}

// The dev owner's invite, made the same way as cms-worker/scripts/owner-invite.mjs makes the real one.
// Returns the code, or null when the dev owner has already signed up.
// pepper: the dev PEPPER (the invitation key is stored keyed with it, as the Worker checks it).
function ownerInvite(db, name, pepper) {
  const owner = db.prepare("SELECT id, pw_hash FROM users WHERE role = 'owner'").get();
  if (owner?.pw_hash) return null;
  const { code, sql } = ownerInviteSql({ email: DEV_EMAIL, name, pepper });
  if (owner) {
    db.prepare('DELETE FROM invites WHERE user_id = ?').run(owner.id); // a new code replaces the earlier one
    db.exec(sql[1]);
  } else {
    for (const s of sql) db.exec(s);
  }
  return code;
}

// The dev stand-in for Cloudflare Email Service (`send_email` binding): nothing leaves this computer. Each message is
// appended to <dir>/outbox.jsonl (mode 600) as {to, subject, text, at} (at: ms since 1970); a sign-in code is printed
// on the console. With MAYOBE_CMS_DEV_MAIL_FAIL=1 every send throws like the real binding does for an address that is
// not verified (code E_RECIPIENT_NOT_ALLOWED).
export function devMail(dir, { log = console.log, env = process.env } = {}) {
  const file = path.join(dir, 'outbox.jsonl');
  return {
    async send(msg) {
      if (env.MAYOBE_CMS_DEV_MAIL_FAIL === '1') {
        const e = new Error('destination address is not verified (dev)');
        e.code = 'E_RECIPIENT_NOT_ALLOWED';
        throw e;
      }
      if (!msg || typeof msg.to !== 'string' || typeof msg.subject !== 'string' || typeof msg.text !== 'string') throw new TypeError('bad message');
      fs.appendFileSync(file, `${JSON.stringify({ to: msg.to, subject: msg.subject, text: msg.text, at: Date.now() })}\n`, { mode: 0o600 });
      fs.chmodSync(file, 0o600);
      const code = CODE_LINE.exec(msg.text);
      log(code ? `[mail] to=${msg.to} code=${code[1]}${code[2]}` : `[mail] to=${msg.to} subject=${msg.subject}`);
      return { messageId: `dev-${Date.now()}` };
    },
  };
}

const DEV_PATH_RE = /^(?:content\/posts\/[a-z0-9]+(?:-[a-z0-9]+)*\.md|site\.config\.json|data\/[a-z-]+\.json)$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const RUN_STATES = new Set(['queued', 'in_progress', 'success', 'failure']);
const POST_PATH_RE = /^content\/posts\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

// The fake GitHub as the Worker sees it, with one post file that can be made to fail (the fail-file control): a
// GraphQL File query for it answers a GitHub error, everything else goes to the fake unchanged.
export function failingGitHub(fake) {
  const state = { path: null };
  return {
    state,
    fetch(url, init = {}) {
      if (state.path && typeof init.body === 'string' && /^\s*query\s+File\b/.test(JSON.parse(init.body).query ?? '')) {
        const expr = JSON.parse(init.body).variables?.expr ?? '';
        if (expr.endsWith(`:${state.path}`)) {
          return Promise.resolve(new Response(JSON.stringify({ data: null, errors: [{ type: 'INTERNAL', message: 'dev: this file fails on purpose' }] }), { headers: { 'content-type': 'application/json' } }));
        }
      }
      return fake.fetch(url, init);
    },
  };
}

export const isLoopback = (addr) => addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';

// The dev-only controls of the fake GitHub (see the top of this file). Answers {status, json}.
export async function devControl(fake, method, url, body = {}, failing = null, slow = null) {
  const path = new URL(url, 'http://dev').pathname;
  const bad = (msg) => ({ status: 400, json: { error: 'bad_request', message: msg } });
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  if (method === 'POST' && path === '/__dev/delay' && slow) {
    if (!Number.isInteger(input.ms) || input.ms < 0 || input.ms > 15000) return bad('ms');
    if (input.path != null && (typeof input.path !== 'string' || !/^\/v1\/[a-z0-9/._-]*$/.test(input.path))) return bad('path');
    slow.ms = input.ms;
    slow.path = input.path ?? '';
    return { status: 200, json: { ms: slow.ms, path: slow.path } };
  }
  if (method === 'POST' && path === '/__dev/github/move-head') {
    const files = input.files ?? {};
    if (!files || typeof files !== 'object' || Array.isArray(files)) return bad('files must be an object');
    for (const [p, v] of Object.entries(files)) {
      if (!DEV_PATH_RE.test(p)) return bad(`path not allowed: ${p}`);
      if (v !== null && typeof v !== 'string') return bad(`text expected for ${p}`);
    }
    return { status: 200, json: { head: fake.moveHead(files) } };
  }
  if (method === 'POST' && path === '/__dev/github/run') {
    if (typeof input.sha !== 'string' || !SHA_RE.test(input.sha)) return bad('sha');
    if (!RUN_STATES.has(input.state)) return bad('state');
    return { status: 200, json: { id: fake.addRun(input.sha, input.state) } };
  }
  if (method === 'POST' && path === '/__dev/github/live') {
    if (typeof input.sha !== 'string' || !SHA_RE.test(input.sha)) return bad('sha');
    fake.files.set('build.json', JSON.stringify({ commit: input.sha, builtAt: new Date().toISOString() }));
    return { status: 200, json: { live: input.sha } };
  }
  if (method === 'POST' && path === '/__dev/github/fail-file' && failing) {
    if (input.path !== null && (typeof input.path !== 'string' || !POST_PATH_RE.test(input.path))) return bad('path');
    failing.state.path = input.path;
    return { status: 200, json: { failing: input.path } };
  }
  if (method === 'GET' && path === '/__dev/github/commits') {
    const commits = fake.commits.map((c) => ({
      headline: c.message?.headline ?? '',
      body: c.message?.body ?? '',
      additions: (c.fileChanges?.additions ?? []).map((a) => {
        const bytes = Buffer.from(a.contents, 'base64');
        const out = { path: a.path };
        if (/\.(md|json)$/.test(a.path)) out.text = bytes.toString('utf8');
        out.bytes = bytes.length;
        return out;
      }),
      deletions: (c.fileChanges?.deletions ?? []).map((d) => d.path),
    }));
    return { status: 200, json: { head: fake.head, commits } };
  }
  return { status: 404, json: { error: 'not_found' } };
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > BODY_MAX) throw new Error('too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function main() {
  const opt = args();
  if (opt.help) {
    console.log(USAGE);
    return;
  }
  const port = Number(opt.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('Port must be a number from 1 to 65535.');
    process.exit(1);
  }
  const dir = process.env.MAYOBE_CMS_DEV_DIR || path.join(os.homedir(), '.cache', 'mayobe-cms-dev');
  if (opt.reset && fs.existsSync(dir)) {
    // only ever the dev files: a folder that holds anything else (a wrong MAYOBE_CMS_DEV_DIR) is left alone
    const other = fs.readdirSync(dir).filter((n) => !DEV_FILES.has(n));
    if (other.length) {
      console.error(`--reset refused: ${dir} holds files that are not dev data (${other.slice(0, 5).join(', ')}). Nothing was deleted.`);
      process.exit(1);
    }
    for (const n of fs.readdirSync(dir)) fs.rmSync(path.join(dir, n), { force: true });
    console.log(`Dev data deleted: ${dir}`);
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700); // also when it already existed with wider rights

  const repo = path.resolve(opt.repo);
  const files = repoFiles(repo);
  const db = openDb(path.join(dir, 'cms.sqlite'));
  const config = JSON.parse(files.get('site.config.json'));
  const ownerName = String(config.authors?.[0]?.name || 'Dev Owner');
  const fake = new FakeGitHub({ files });
  const failing = failingGitHub(fake);
  const slow = { ms: 0, path: '' }; // the delay control (dev only)
  const env = {
    DB: wrapD1(db),
    MEDIA: makeR2(),
    SITE_ORIGIN: 'https://mayobebros.com', // answered by FakeGitHub from the local files, never fetched for real
    GH_OWNER: 'Matt763',
    GH_REPO: 'Mayobe-Bros-Web',
    GH_BRANCH: 'main',
    GH_APP_ID: '1',
    GH_INSTALLATION_ID: '1',
    GH_APP_KEY: await devAppKey(),
    GITHUB: failing,
    EMAIL: devMail(dir),
    MAIL_FROM: 'Mayobe Bros Admin <admin@dev.local>',
    ...secrets(dir),
  };

  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method || 'GET';
      const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
      if ((req.url || '').startsWith('/__dev/')) {
        // the dev-only controls: this machine only, never passed to the Worker
        let out = { status: 403, json: { error: 'forbidden' } };
        if (isLoopback(req.socket.remoteAddress)) {
          let input = {};
          try {
            input = body && body.length ? JSON.parse(body.toString('utf8')) : {};
          } catch {
            input = null;
          }
          out = input === null ? { status: 400, json: { error: 'bad_json' } } : await devControl(fake, method, req.url, input, failing, slow);
        }
        res.writeHead(out.status, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(out.json));
        return;
      }
      if (slow.ms > 0 && new URL(req.url || '/', 'http://dev').pathname.startsWith(slow.path)) {
        await new Promise((r) => setTimeout(r, slow.ms));
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (k.toLowerCase() === 'cf-connecting-ip') continue; // set below from the real socket
        if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
        else if (v != null) headers.set(k, v);
      }
      headers.set('CF-Connecting-IP', req.socket.remoteAddress || HOST);
      const request = new Request(`http://${HOST}:${port}${req.url}`, { method, headers, body });
      const pending = [];
      const ctx = { waitUntil: (p) => { pending.push(Promise.resolve(p).catch(() => {})); }, passThroughOnException() {} };
      const response = await worker.fetch(request, env, ctx);
      const out = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(out);
      await Promise.all(pending);
    } catch {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{"error":"server_error"}');
    }
  });
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} is in use. Choose another with --port.` : e.message);
    process.exit(1);
  });
  server.listen(port, HOST, () => {
    const code = ownerInvite(db, ownerName, env.PEPPER);
    const posts = [...files.keys()].filter((k) => k.startsWith('content/posts/')).length;
    console.log('Mayobe Bros CMS dev server (development only, fake GitHub, nothing is published).');
    console.log(`Repository read from ${repo}: ${posts} posts. Data in ${dir}`);
    if (code) console.log(`Dev owner invite code (email ${DEV_EMAIL}, name ${ownerName}): ${code}`);
    else console.log(`The dev owner (${DEV_EMAIL}) has already signed up. Run with --reset to start over.`);
    console.log(`Emails go to ${path.join(dir, 'outbox.jsonl')}; email OTPs are printed here as [mail] lines.`);
    console.log(`Listening on http://${HOST}:${port}`);
  });
  const stop = () => {
    server.close(() => { db.close(); process.exit(0); });
    server.closeAllConnections();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === pathToFileURL(fs.realpathSync(self)).href) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
