#!/usr/bin/env node
// Local DEV server for the CMS Worker (never deployed). Serves the Worker's own code on 127.0.0.1 only, with:
//   - D1: Node's SQLite in a file, ~/.cache/mayobe-cms-dev/cms.sqlite, every migration applied once, in order;
//   - R2: in memory (draft pictures are gone when the server stops);
//   - GitHub: FakeGitHub, loaded from the local repository's files. Commits made in dev change only that fake,
//     never the real repository; nothing is sent to GitHub or to the live site.
//   - Email: a fake Resend (env.MAIL_FETCH). Every message is appended to ~/.cache/mayobe-cms-dev/outbox.jsonl (mode 600,
//     one JSON line {to, subject, text, at}) and an email OTP is printed: "[mail] to=<address> code=<code>".
//     MAYOBE_CMS_DEV_MAIL_FAIL=1 makes every send fail with E_SENDER_NOT_VERIFIED (to try mail_unavailable).
// Secrets (PEPPER, TOTP_KEY) are made once and kept in ~/.cache/mayobe-cms-dev/secrets.json (mode 600), never printed.
//   node cms-worker/dev.mjs [--port 8790] [--repo <path>] [--reset] [--seed-stats] [--comments]
// --comments (development only): the engage Worker's comment admin routes are a fake held in memory (cms-worker/test/fake-engage.mjs: six
//   comments, three of them waiting, one question without a Team reply), reached through env.ENGAGE with a made-up token, so the app's
//   Comments screen, bell and notice can be tried. No cache for the feed, so a new comment shows at the next ask. Nothing leaves this computer.
// --necta (development only): NECTA Results with a stand-in NECTA, a stand-in preparation and a fast clock (cms-worker/dev-necta.mjs): the CMS's and the
//   downloader's own code, five made-up situations. --necta-data DIR (a finished run's folder of scripts/necta-run.mjs), --necta-pages DIR (its saved raw
//   pages) and --necta-site DIR (a built site) make one of them real, with a working preview. Nothing is asked of NECTA and nothing is published.
// --seed-stats (development only): fills the stats tables of migration 0014 with 400 made-up days ending yesterday
//   (Dar es Salaam days; three sampled days, one failed rollup day = a gap, one day with consent-accept and Do Not
//   Track readers) and answers Analytics Engine with a fake (cms-worker/test/fake-ae.mjs) holding today's views and
//   the last 30 minutes, made afresh on every question. Without it there is no Analytics Engine: the stats routes say
//   today and real time are unavailable. Nothing here is reachable from the Worker's own code (src/ never imports it).
// --reset deletes the dev files first (users, drafts, sessions, secrets); it refuses a folder holding anything else.
// MAYOBE_CMS_DEV_REAL_AI=1: the AI keys and the AI routes use the real providers (charged); see below. Not for tests.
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
//   POST /__dev/fail {path: "/v1/...", count: 0..20}  the next `count` requests whose path starts with `path` are
//        answered 500 server_error (or `status`: 403 stats_forbidden, 503 rows_budget) without reaching the Worker: for the Stats failure cards and Retry
//        (e2e/stats.spec.ts); count 0 ends it
//   POST /__dev/gsc {connected?: bool, data?: "empty"|"full", indexing?: "good"|"low"|"stale"|"none"}  with --seed-stats: Search Console as
//        connected or not (the property is taken out and put back), data "empty" (connected, not one day saved) or "full" (the seeded days), and the saved inspections as 93% indexed and fresh
//        (good), 80% indexed (low), the same but 20 days old (stale) or none (e2e/stats.spec.ts). No Google call is ever made.
//   POST /__dev/cwa {connected?: bool, data?: "empty"|"full", failing?: bool}  with --seed-stats: Cloudflare Web Analytics as connected or not (the site tag is
//        taken out and put back), data "empty" (connected, no day saved) or "full" (45 made-up UTC days, one gap, one day without speed, and each day's pages, referrers, countries, devices and browsers). No Cloudflare call is made.
//   POST /__dev/comments/arrive {slug?, body?}  with --comments: a new held comment arrives on the fake engage Worker (the app's bell and
//        notice tests); GET /__dev/comments/state lists the fake's comments (id, status), GET /__dev/comments/log the calls it received
//   GET  /__dev/requests  how many times each /v1 route was asked (the e2e tests check that a refused form sent nothing)
//   GET  /__dev/stats/calls  with --seed-stats: { realtime, ae }, the real-time window questions (grouped by the point's own time) and all
//        Analytics Engine questions asked so far (e2e/stats.spec.ts proves Real time stops asking without focus)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import worker from './src/index.js';
import { wrapD1 } from '../scripts/lib/d1-shim.mjs';
import { makeR2 } from './test/helpers.mjs';
import { FakeGitHub } from './test/fake-github.mjs';
import { parseFrontMatter } from '../scripts/lib/frontmatter.mjs';
import { postRefs } from '../scripts/lib/post-index.mjs';
import { wildlifeHub, audienceFake, redListFake } from './dev-wildlife.mjs';
import { devAiAnswer } from './dev-ai.mjs';
import { nectaDev } from './dev-necta.mjs';
import { fakeAe, point, ACCOUNT } from './test/fake-ae.mjs';
import { createFakeEngage, DEV_ENGAGE_TOKEN } from './test/fake-engage.mjs';
import { ownerInviteSql, ownerFirstRunSql } from './scripts/owner-invite.mjs';
import { latestDay, addDays as gscAddDay, ARTICLE_PATH_RE } from './src/stats/gsc.js';
import { latestDay as cwaLatestDay } from './src/stats/cwa.js';

const HOST = '127.0.0.1'; // this machine only
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.join(HERE, 'migrations');
const DEV_EMAIL = 'owner@dev.local';
const DEV_FILES = new Set(['cms.sqlite', 'cms.sqlite-wal', 'cms.sqlite-shm', 'cms.sqlite-journal', 'secrets.json', 'outbox.jsonl']);
const CODE_LINE = /^ *([23456789A-HJKMNP-Z]{3}) ([23456789A-HJKMNP-Z]{2}) *$/m; // the code line of a sign-in email
const BODY_MAX =32 * 1024 * 1024; // the Worker applies its own, smaller limits

const USAGE = `Usage: node cms-worker/dev.mjs [--port 8790] [--repo <path>] [--reset] [--seed-stats] [--first-run] [--passkeys]
Local development server for the CMS Worker. It listens on ${HOST} only and talks to a fake GitHub
loaded from the local repository: nothing is committed to the real repository or sent anywhere.`;

function args() {
  try {
    const { values } = parseArgs({
      options: {
        port: { type: 'string', default: '8790' },
        repo: { type: 'string', default: path.resolve(HERE, '..') },
        reset: { type: 'boolean', default: false },
        'seed-stats': { type: 'boolean', default: false },
        'first-run': { type: 'boolean', default: false },
        passkeys: { type: 'boolean', default: false },
        comments: { type: 'boolean', default: false },
        necta: { type: 'boolean', default: false },
        'necta-data': { type: 'string' },
        'necta-pages': { type: 'string' },
        'necta-site': { type: 'string' },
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
  // the pictures library (GET /v1/library) lists these two folders beside the two above
  each('assets/img/heroes', /\.webp$/, true);
  each('assets/img/topics', /\.webp$/, true);
  // The local data/post-index.json comes from an older build and has no author field ("u"), which the member-delete check needs:
  // write a fresh one from the posts that were just read (blob id, author as written). Dev only; the real file comes from the site build.
  if (files.has('data/post-index.json')) {
    const out = {};
    for (const [rel, text] of [...files].filter(([r]) => /^content\/posts\/[^/]+\.md$/.test(r)).sort()) {
      const body = Buffer.from(text, 'utf8');
      const b = createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex');
      const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
      const m = /^author:[ \t]*(.*)$/m.exec(head);
      out[rel.slice(14, -3)] = { b, u: m ? m[1].replace(/^['"]|['"]$/g, '').trim() : '' };
    }
    const old = JSON.parse(files.get('data/post-index.json'));
    for (const [slug, v] of Object.entries(out)) out[slug] = { ...old[slug], ...v };
    // the pictures library's "is it used" check reads each post's pictures ("p") from this file: a post edited since that older
    // build gets its pictures (and old addresses) from the file as it is now, like the site build would write them
    for (const [slug, v] of Object.entries(out)) {
      if (old[slug]?.b === v.b) continue;
      const { data, body } = parseFrontMatter(files.get(`content/posts/${slug}.md`));
      const refs = postRefs(data, body);
      delete v.a;
      delete v.p;
      if (refs.a.length) v.a = refs.a;
      if (refs.p.length) v.p = refs.p;
    }
    files.set('data/post-index.json', JSON.stringify(out));
  }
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

// The dev stand-in for Resend (env.MAIL_FETCH): nothing leaves this computer. Each message is appended to
// <dir>/outbox.jsonl (mode 600) as {to, subject, text, at} (at: ms since 1970); a sign-in OTP is printed on the console.
// With MAYOBE_CMS_DEV_MAIL_FAIL=1 every send answers 403 like Resend does for a sender it does not accept
// (code E_SENDER_NOT_VERIFIED).
export function devMail(dir, { log = console.log, env = process.env } = {}) {
  const file = path.join(dir, 'outbox.jsonl');
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  return async (url, init = {}) => {
    if (env.MAYOBE_CMS_DEV_MAIL_FAIL === '1') return reply(403, { statusCode: 403, name: 'validation_error', message: 'dev: sender not accepted' });
    // a key with the word "invalid" in it is refused, like Resend refuses a wrong key (Settings > Connections tests a new key)
    if (/invalid/i.test(String(init.headers?.Authorization ?? ''))) return reply(401, { statusCode: 401, name: 'invalid_api_key', message: 'dev: API key is invalid' });
    if (String(init.method || 'GET').toUpperCase() === 'GET') return reply(200, { data: [] }); // GET /domains: the first check of a new key
    let msg;
    try { msg = JSON.parse(init.body); } catch { msg = null; }
    if (!msg || !Array.isArray(msg.to) || typeof msg.to[0] !== 'string' || typeof msg.subject !== 'string' || typeof msg.text !== 'string') {
      return reply(422, { statusCode: 422, name: 'validation_error', message: 'dev: bad message' });
    }
    fs.appendFileSync(file, `${JSON.stringify({ to: msg.to[0], subject: msg.subject, text: msg.text, at: Date.now() })}\n`, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    const code = CODE_LINE.exec(msg.text);
    log(code ? `[mail] to=${msg.to[0]} code=${code[1]}${code[2]}` : `[mail] to=${msg.to[0]} subject=${msg.subject}`);
    return reply(200, { id: `dev-${Date.now()}` });
  };
}

// Development only: the other services a new key is tested against (Settings > Connections). Cloudflare's token check and its
// statistics read, the comments server's admin route and Google's token address answer "yes" unless the key or token has the word
// "invalid" in it (a refusal) or "unreachable" (a lost connection), so a screen test can make a test fail and pass. Nothing leaves this computer. `inner` is the stats fake
// that --seed-stats installs as env.CLOUDFLARE: everything that is not a key check goes to it.
// The same words work for the AI keys (env.AI_FETCH: the "list the models" read of Anthropic, OpenAI and Gemini; "busy" in a key
// is the service's own "too many requests") and for the Red List key (env.IUCN: the made-up Red List of dev-wildlife.mjs, which
// knows the lion). An AI_FETCH or IUCN that is already there (a test's own) is kept or wrapped.
// The same env.AI_FETCH also answers the AI routes (src/ai.js) for every website: Claude's and OpenAI's streams and Gemini's
// picture, made up in dev-ai.mjs. Words in what the editor sent change the answer, for the app's tests: "refuse" (Claude's stream
// ends with stop_reason "refusal"), "claude-down" (Claude answers 529, so OpenAI answers), "fail" (every service answers 500),
// "cut-off" (the writer stops at its limit). A key is still checked first, as above.
export function devKeyServices(env, inner = null) {
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const bad = (v) => /invalid/i.test(String(v ?? ''));
  const origin = String(env.ENGAGE_ORIGIN || '').replace(/\/+$/, '');
  env.CLOUDFLARE = {
    inner,
    async fetch(url, init = {}) {
      const u = String(url);
      const token = String(init.headers?.Authorization ?? '').replace(/^Bearer /, '');
      if (/unreachable/i.test(token)) throw new TypeError('fetch failed'); // a lost connection: the one failure that may be saved anyway
      if (/\/tokens\/verify$/.test(u)) {
        return bad(token) ? reply(401, { success: false, errors: [{ code: 1000, message: 'dev: invalid token' }] }) : reply(200, { success: true, result: { status: 'active', id: 'dev' } });
      }
      if (u === 'https://api.cloudflare.com/client/v4/graphql') {
        return bad(token) ? reply(403, { errors: [{ message: 'dev: forbidden' }] }) : reply(200, { data: { viewer: { accounts: [{ workersInvocationsAdaptive: [{ sum: { requests: 3 } }] }] } } });
      }
      if (origin && u.startsWith(`${origin}/v1/admin/stats-day`)) {
        if (bad(token)) return reply(401, { error: 'unauthorized' });
        const day = new URL(u).searchParams.get('day');
        return reply(200, { source: 'engage', day, tz: 'Africa/Dar_es_Salaam', comments: [], reactions: [], signups: { confirmed: 0, unsubscribed: 0 }, reads: { utcDay: day, rows: [] } });
      }
      if (inner?.fetch) return inner.fetch(url, init);
      return reply(404, { error: 'dev: no such service' });
    },
  };
  if (!env.GOOGLE) {
    env.GOOGLE = {
      async fetch(_url, init = {}) {
        const form = new URLSearchParams(String(init.body ?? ''));
        const jwt = String(form.get('assertion') ?? '').split('.')[1] ?? '';
        let iss = '';
        try { iss = JSON.parse(Buffer.from(jwt, 'base64url').toString('utf8')).iss ?? ''; } catch { iss = ''; }
        const refused = bad(form.get('client_secret')) || bad(form.get('refresh_token')) || bad(iss);
        return refused ? reply(400, { error: 'invalid_grant' }) : reply(200, { access_token: 'dev-token', expires_in: 3600 });
      },
    };
  }
  if (typeof env.AI_FETCH !== 'function') {
    const MODEL_LISTS = ['https://api.anthropic.com/v1/models?limit=1', 'https://api.openai.com/v1/models', 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1'];
    env.AI_FETCH = async (url, init = {}) => {
      const h = new Headers(init.headers ?? {});
      const key = h.get('x-api-key') ?? h.get('x-goog-api-key') ?? String(h.get('authorization') ?? '').replace(/^Bearer /, '');
      if (/unreachable/i.test(key)) throw new TypeError('fetch failed');
      if (/busy/i.test(key)) return reply(429, { error: 'dev: too many requests' });
      if (!key || bad(key)) return reply(401, { error: 'dev: invalid key' });
      if ((init.method || 'GET') === 'GET' && MODEL_LISTS.includes(String(url))) return reply(200, { data: [] });
      // the AI routes' own calls (src/ai.js): made-up, correctly shaped answers and the test triggers, see dev-ai.mjs
      return devAiAnswer(url, init) ?? reply(404, { error: 'dev: no such AI call' });
    };
  }
  const redList = env.IUCN?.fetch ? env.IUCN : redListFake();
  env.IUCN = {
    ...redList,
    async fetch(url, init = {}) {
      const token = String(init.headers?.Authorization ?? '').replace(/^Bearer /, '');
      if (/unreachable/i.test(token)) throw new TypeError('fetch failed');
      if (bad(token)) return reply(401, { error: 'dev: invalid token' });
      return redList.fetch(url, init);
    },
  };
  return env;
}

const DEV_PATH_RE = /^(?:content\/posts\/[a-z0-9]+(?:-[a-z0-9]+)*\.(?:md|html)|content\/cms\/[a-z0-9]+(?:-[a-z0-9]+)*\.json|content\/pages\/[a-z0-9-]+\.html|site\.config\.json|data\/[a-z-]+\.json)$/;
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

// How many times each route was asked since the server started (development only; GET /__dev/requests).
const requestLog = new Map();

export const isLoopback = (addr) => addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';

// The dev-only controls of the fake GitHub (see the top of this file). Answers {status, json}.
export async function devControl(fake, method, url, body = {}, failing = null, slow = null, stats = null, fail = null, gsc = null, cwa = null, engage = null) {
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
  if (method === 'POST' && path === '/__dev/fail' && fail) {
    if (!Number.isInteger(input.count) || input.count < 0 || input.count > 20) return bad('count');
    if (typeof input.path !== 'string' || !/^\/v1\/[a-z0-9/._-]+$/.test(input.path)) return bad('path');
    if (input.status !== undefined && ![403, 500, 503].includes(input.status)) return bad('status');
    fail.count = input.count;
    fail.path = input.path;
    fail.status = input.status ?? 500;
    return { status: 200, json: { count: fail.count, path: fail.path, status: fail.status } };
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
  if (method === 'POST' && path === '/__dev/gsc' && gsc) {
    if (input.connected !== undefined && typeof input.connected !== 'boolean') return bad('connected');
    if (input.data !== undefined && !['empty', 'full'].includes(input.data)) return bad('data');
    if (input.indexing !== undefined && !['good', 'low', 'stale', 'none'].includes(input.indexing)) return bad('indexing');
    if (input.connected !== undefined) gsc.setConnected(input.connected);
    if (input.indexing !== undefined) gsc.setIndexing(input.indexing);
    if (input.data !== undefined) gsc.setData(input.data);
    return { status: 200, json: { connected: gsc.connected(), indexing: input.indexing ?? null } };
  }
  if (method === 'POST' && path === '/__dev/cwa' && cwa) {
    if (input.connected !== undefined && typeof input.connected !== 'boolean') return bad('connected');
    if (input.data !== undefined && !['empty', 'full'].includes(input.data)) return bad('data');
    if (input.failing !== undefined && typeof input.failing !== 'boolean') return bad('failing');
    if (input.connected !== undefined) cwa.setConnected(input.connected);
    if (input.data !== undefined) cwa.setData(input.data);
    if (input.failing !== undefined) cwa.setFailing(input.failing);
    return { status: 200, json: { connected: cwa.connected() } };
  }
  if (method === 'GET' && path === '/__dev/stats/calls' && stats) {
    return { status: 200, json: { realtime: stats.counts.realtime, ae: stats.counts.ae } };
  }
  if (engage && method === 'POST' && path === '/__dev/comments/arrive') {
    const extra = {};
    if (input.slug !== undefined) {
      if (typeof input.slug !== 'string' || !/^[a-z0-9-]{1,100}$/.test(input.slug)) return bad('slug');
      extra.slug = input.slug;
    }
    if (input.body !== undefined) {
      if (typeof input.body !== 'string' || input.body.length < 2 || input.body.length > 500) return bad('body');
      extra.body = input.body;
    }
    return { status: 200, json: { id: engage.arrive(extra) } };
  }
  // the newsletter's subscribers of a website (`site`: an extra website's id; left out: the first website)
  if (engage && path.startsWith('/__dev/subscribers/')) {
    const id = method === 'GET' ? new URL(url, 'http://x').searchParams.get('site') : input.site;
    const news = id ? engage.sites?.[id]?.news : engage;
    if (!news) return bad('site');
    if (method === 'POST' && path === '/__dev/subscribers/arrive') {
      if (input.email !== undefined && (typeof input.email !== 'string' || !/^[^\s@]{1,64}@example\.(com|org|net)$/.test(input.email))) return bad('email');
      return { status: 200, json: { id: news.subscribe(input.email) } };
    }
    if (method === 'GET' && path === '/__dev/subscribers/state') return { status: 200, json: { people: news.people(), mails: news.mails, log: news.log } };
  }
  if (engage && method === 'GET' && path === '/__dev/comments/site-log') {
    const id = new URL(url, 'http://x').searchParams.get('site');
    return engage.sites?.[id] ? { status: 200, json: { log: engage.sites[id].engage.log } } : bad('site');
  }
  if (engage && method === 'GET' && path === '/__dev/comments/state') return { status: 200, json: { comments: engage.state(), counts: engage.counts() } };
  if (engage && method === 'GET' && path === '/__dev/comments/log') return { status: 200, json: { log: engage.log } };
  if (method === 'GET' && path === '/__dev/requests') {
    return { status: 200, json: Object.fromEntries(requestLog) };
  }
  if (method === 'GET' && path === '/__dev/github/commits') {
    const commits = fake.commits.map((c) => ({
      headline: c.message?.headline ?? '',
      body: c.message?.body ?? '',
      additions: (c.fileChanges?.additions ?? []).map((a) => {
        const bytes = Buffer.from(a.contents, 'base64');
        const out = { path: a.path };
        if (/\.(md|json|html)$/.test(a.path)) out.text = bytes.toString('utf8');
        out.bytes = bytes.length;
        out.magic = bytes.subarray(0, 12).toString('latin1'); // RIFF....WEBP for a picture (tests read the kind of file)
        return out;
      }),
      deletions: (c.fileChanges?.deletions ?? []).map((d) => d.path),
    }));
    return { status: 200, json: { head: fake.head, commits } };
  }
  return { status: 404, json: { error: 'not_found' } };
}

// ---------------- --seed-stats (development only) ----------------

const DAY_MS = 86_400_000;
const eatDayOf = (ms) => new Date(ms + 3 * 3600e3).toISOString().slice(0, 10);
const plusDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

// A small fixed pseudo-random stream, so the same day always gets the same made-up figures.
function stream(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The pages the made-up figures are spread over: the home page and the 12 newest live posts of the local search.json.
function seedPages(files, today) {
  let list = [];
  try {
    list = JSON.parse(files.get('data/search.json') || '[]');
  } catch { /* no posts: the home page only */ }
  const posts = (Array.isArray(list) ? list : [])
    .filter((p) => p && typeof p.s === 'string' && typeof p.u === 'string' && /^\/post\//.test(p.u) && typeof p.d === 'string' && p.d <= today)
    .sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0))
    .slice(0, 12)
    .map((p) => ({ slug: p.s, path: p.u, date: p.d, section: `post/${p.u.split('/')[2] || ''}` }));
  return [{ slug: '', path: '/', date: '0000-01-01', section: 'home' }, ...posts];
}

/** The days the seed marks (relative to today, Dar es Salaam): gap = a failed rollup, sampled = 1 in 4 from 14:00 to
 * 18:00, partial = consent-accept and Do Not Track readers. */
export function seedPlan(today, total = 400) {
  return { first: plusDays(today, -total), gap: plusDays(today, -5), sampled: [plusDays(today, -3), plusDays(today, -12), plusDays(today, -60)], partial: plusDays(today, -7) };
}

/** Very long labels, so the look pass can see how every list copes (development only): an 80-character campaign, a long
 * referrer, a long 404 path and a long search term. */
export const LONG = {
  campaign: 'mfululizo_wa_matangazo_ya_kidato_cha_sita_matokeo_2026_wiki_ya_kwanza_ya_mwezi_wa_desemba_x',
  referrer: 'very-long-subdomain-of-a-school-forum.example-education-network-tanzania.co.tz',
  path404: '/post/educational/results/necta-csee-results-2025/shule-ya-sekondari-ya-wasichana-mkoa-wa-kilimanjaro-wilaya-ya-moshi-vijijini-kata-ya-kibosho-kati-kijiji-cha-mweka/',
  term: 'matokeo ya kidato cha nne mwaka 2025 shule za sekondari mkoa wa kilimanjaro wilaya ya moshi',
};
export const LONG_TITLES = [
  'Mwongozo kamili wa kujiandaa na mitihani ya kidato cha nne na cha sita: mbinu za kusoma, ratiba ya wiki na makosa ya kuepuka kabla ya NECTA',
  'Jinsi ya kuchagua mchepuo wa kidato cha tano kulingana na masomo uliyofaulu, ndoto za kazi za baadaye na nafasi za vyuo vikuu nchini Tanzania',
];

/** Gives the newest live posts of the fake repository very long Swahili titles (so the Posts rankings, the Overview
 * card and the per-post view show how a long title is cut). In memory only. */
export function longTitles(files, today) {
  const posts = seedPages(files, today).filter((p) => p.slug);
  let index = null;
  try {
    index = JSON.parse(files.get('data/search.json') || 'null');
  } catch { /* no index */ }
  posts.slice(0, LONG_TITLES.length).forEach((p, i) => {
    const key = `content/posts/${p.slug}.md`;
    const text = files.get(key);
    if (typeof text === 'string') files.set(key, text.replace(/^title:.*$/m, `title: ${LONG_TITLES[i]}`));
    const row = Array.isArray(index) ? index.find((x) => x && x.s === p.slug) : null;
    if (row) row.t = LONG_TITLES[i]; // the live site's search index carries the title the stats screens show
  });
  if (Array.isArray(index)) files.set('data/search.json', JSON.stringify(index));
}

/** Fills the 0014 stats tables of the DEV database with `total` made-up days ending yesterday. Returns the day count. */
export function seedStats(db, files, now = Date.now(), total = 400) {
  const today = eatDayOf(now);
  const plan = seedPlan(today, total);
  const pages = seedPages(files, today);
  const tables = ['st_page_day', 'st_dim_day', 'st_page_src_day', 'st_event_day', 'st_engage_day', 'st_hour', 'st_quality_day', 'st_jobs'];
  const ins = {
    job: db.prepare('INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES (?, ?, ?, 1, 0, ?, ?)'),
    page: db.prepare('INSERT INTO st_page_day (day, path, section, views, views_est, visitors, entries) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    dim: db.prepare('INSERT INTO st_dim_day (day, dim, key, views, views_est, visitors) VALUES (?, ?, ?, ?, ?, ?)'),
    src: db.prepare('INSERT INTO st_page_src_day (day, path, channel, views) VALUES (?, ?, ?, ?)'),
    event: db.prepare('INSERT INTO st_event_day (day, kind, key, n, n_est) VALUES (?, ?, ?, ?, 0)'),
    engage: db.prepare('INSERT INTO st_engage_day (day, kind, slug, n) VALUES (?, ?, ?, ?)'),
    hour: db.prepare('INSERT INTO st_hour (day, hour, views, views_est, rate_max) VALUES (?, ?, ?, ?, ?)'),
    quality: db.prepare(`INSERT INTO st_quality_day (day, accepted, bot_ua, flood, bad_body, unknown_event, capped, dnt, consent_accept)
      VALUES (?, ?, ?, 0, 0, 0, 0, ?, ?)`),
  };
  const DIMS = {
    channel: [['search', 0.45], ['direct', 0.25], ['whatsapp', 0.18], ['social', 0.12]],
    country: [['TZ', 0.82], ['KE', 0.07], ['UG', 0.05], ['US', 0.06]],
    browser: [['Chrome', 0.7], ['Safari', 0.12], ['Opera', 0.1], ['Firefox', 0.08]],
    os: [['Android', 0.72], ['Windows', 0.16], ['iOS', 0.12]],
    screen: [['phone', 0.8], ['desktop', 0.17], ['tablet', 0.03]],
    ref: [['google.com', 0.4], ['l.wl.co', 0.2], ['mbagamc.blogspot.com', 0.1], [LONG.referrer, 0.05]],
    utm_campaign: [['blog_move', 0.3], ['weekly_newsletter', 0.2], [LONG.campaign, 0.1]],
    utm_source: [['oldblog', 0.3], ['newsletter', 0.2]],
    utm_medium: [['referral', 0.3], ['email', 0.2]],
    region: [['Dar es Salaam', 0.35], ['Arusha', 0.12], ['Mwanza', 0.1], ['Dodoma', 0.08], ['Nairobi Area', 0.05]],
    city: [['Dar es Salaam', 0.3], ['Arusha', 0.1], ['Mwanza', 0.08]],
    landing: [['/', 0.3]],
  };
  db.exec('BEGIN');
  try {
    for (const t of tables) db.exec(`DELETE FROM ${t}`);
    // one day the counter was switched off from 12:45 to midnight Dar es Salaam time (the guard at rate 0), so its figures are too low
    const offDay = plusDays(today, -20);
    const eat = (h) => Date.parse(`${offDay}T00:00:00Z`) + (h - 3) * 3600e3;
    db.prepare('DELETE FROM st_rate_log WHERE reason LIKE ?').run('%(made up)');
    const rate = db.prepare('INSERT INTO st_rate_log (at, utc_day, rate, reason, commit_oid) VALUES (?, ?, ?, ?, ?)');
    rate.run(eat(12.75), offDay, 0, 'committed: account over its limit (made up)', 'dev-off');
    rate.run(eat(24), offDay, 1, 'committed: on again (made up)', 'dev-on');
    for (let i = total; i >= 1; i--) {
      const day = plusDays(today, -i);
      const r = stream(Number(day.replaceAll('-', '')));
      if (day === plan.gap) {
        ins.job.run('rollup', day, 'failed', now, 'ae_failed');
        ins.job.run('engage', day, 'failed', now, 'engage_failed');
        continue;
      }
      ins.job.run('rollup', day, 'done', now, null);
      ins.job.run('engage', day, 'done', now, null);
      const sampled = plan.sampled.includes(day);
      const wave = 1 + 0.35 * Math.sin((total - i) / 9) + 0.25 * (r() - 0.5);
      let siteViews = 0;
      let siteEst = 0;
      for (const p of pages) {
        if (p.date > day) continue;
        const base = Math.round((p.path === '/' ? 140 : 25 + 60 * r()) * wave);
        const est = sampled ? Math.round(base * 0.25) : 0; // 14:00 to 18:00 sampled: those views are estimates
        const views = base - (sampled ? Math.round(base * 0.2) : 0);
        siteViews += views;
        siteEst += est;
        ins.page.run(day, p.path, p.section, views, est, Math.round(views * 0.7), Math.round(views * 0.4));
        if (p.slug) {
          ins.src.run(day, p.path, 'search', Math.round(views * 0.5));
          ins.src.run(day, p.path, 'whatsapp', Math.round(views * 0.3));
          ins.engage.run(day, 'read', p.slug, Math.round(views * 0.3));
          if (r() < 0.2) ins.engage.run(day, 'comment', p.slug, 1);
        }
      }
      for (const [dim, shares] of Object.entries(DIMS)) {
        for (const [key, share] of shares) ins.dim.run(day, dim, key, Math.round(siteViews * share), Math.round(siteEst * share), Math.round(siteViews * share * 0.7));
      }
      if (sampled) for (let h = 14; h <= 17; h++) ins.hour.run(day, h, 0, Math.round(siteEst / 4), 4);
      ins.event.run(day, 'site', 'visitors', Math.round(siteViews * 0.62));
      ins.event.run(day, 'search', 'necta results', Math.round(3 + 5 * r()));
      ins.event.run(day, 'search', '(number or address removed)', Math.round(1 + 3 * r()));
      ins.event.run(day, 'search', '(rare terms)', Math.round(2 + 3 * r()));
      ins.event.run(day, 'search_none', 'kidato cha sita', Math.round(1 + 3 * r()));
      ins.event.run(day, 'notfound', '/old-page/', Math.round(2 + 4 * r()));
      ins.event.run(day, 'notfound', LONG.path404, Math.round(1 + 2 * r()));
      ins.event.run(day, 'search', LONG.term, Math.round(1 + 4 * r()));
      ins.event.run(day, 'notfound', '/post/removed-guide/', Math.round(1 + 2 * r()));
      ins.event.run(day, 'notfound', '(other paths)', Math.round(1 + 2 * r()));
      ins.event.run(day, 'pdf_open', 'assets/pdf/guide.pdf', Math.round(20 + 15 * r()));
      ins.event.run(day, 'results_centre', 'csee-2025', Math.round(10 + 10 * r()));
      const partial = day === plan.partial;
      ins.quality.run(day, siteViews, Math.round(5 * r()), partial ? 9 : Math.round(2 * r()), partial ? Math.round(siteViews * 0.4) : 0);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return total;
}

/** The made-up Search Console figures of the dev server (development only): 120 Search Console days (Pacific Time)
 * ending at the newest one the server shows, one day with no figures (a gap) and one failed day, 14 words and the
 * pages of seedPages, and one URL Inspection answer for every article of the fake site. A few words are made so the
 * "Good position, few clicks" list has a real answer: one near position 4 that gets almost no clicks, one at
 * position 30 that gets none (too far down to count). */
export const GSC_QUERIES = [
  // [wording, impressions a day, position, click rate]
  ['matokeo ya kidato cha nne 2025', 80, 3.2, 0.25],
  ['necta csee results', 60, 4.1, 0.004],
  ['form four results', 40, 4.8, 0.15],
  ['necta results 2025', 55, 3.6, 0.2],
  ['combination ya pcb', 30, 5.0, 0.1],
  ['jobs for pcb combination', 30, 8.2, 0.03],
  ['matokeo ya darasa la saba', 45, 5.6, 0.12],
  ['tcu guidebook 2026', 90, 30, 0],
  ['how to apply to a tanzanian university', 20, 12.4, 0.02],
  ['necta past papers physics', 35, 9.5, 0.01],
  ['kidato cha sita results', 25, 3.9, 0.18],
  ['tamisemi selection form one', 28, 6.4, 0.09],
  [LONG.term, 6, 14.5, 0.03],
  ['mayobe bros', 12, 1.2, 0.5],
  // a search word that carries a right-to-left override and a zero-width space: the app must show it plain (round 1)
  [`spoof ${String.fromCharCode(0x202e)}elbat${String.fromCharCode(0x200b)} word`, 5, 25, 0.02],
];
export function seedGsc(db, files, now = Date.now(), total = 120) {
  const newest = latestDay(now);
  const gap = gscAddDay(newest, -9);
  const failed = gscAddDay(newest, -20);
  const pages = seedPages(files, eatDayOf(now));
  const insPage = db.prepare('INSERT OR REPLACE INTO st_gsc_page_day (day, page, clicks, impressions, position) VALUES (?, ?, ?, ?, ?)');
  const insQuery = db.prepare('INSERT OR REPLACE INTO st_gsc_query_day (day, query, clicks, impressions, position) VALUES (?, ?, ?, ?, ?)');
  const insJob = db.prepare('INSERT OR REPLACE INTO st_jobs (job, day, status, tries, rows, at, error) VALUES (?, ?, ?, 1, ?, ?, ?)');
  db.exec('BEGIN');
  try {
    for (const t of ['st_gsc_page_day', 'st_gsc_query_day']) db.exec(`DELETE FROM ${t}`);
    db.exec("DELETE FROM st_jobs WHERE job IN ('gsc', 'inspect')");
    for (let i = total - 1; i >= 0; i--) {
      const day = gscAddDay(newest, -i);
      if (day === gap) continue; // no row of any kind: a gap
      if (day === failed) {
        insJob.run('gsc', day, 'failed', 0, now, 'Search Console refused the service account');
        continue;
      }
      const r = stream(Number(day.replaceAll('-', '')) + 7);
      let n = 0;
      for (const [q, imp, pos, rate] of GSC_QUERIES) {
        const impressions = Math.max(1, Math.round(imp * (0.8 + 0.4 * r())));
        insQuery.run(day, q, Math.round(impressions * rate * (0.85 + 0.3 * r())), impressions, Math.round((pos + (r() - 0.5) * 0.6) * 10) / 10);
        n += 1;
      }
      for (const [k, p] of pages.entries()) {
        const impressions = Math.round((p.slug ? 40 + 30 * r() : 150) * (1 - k * 0.03));
        insPage.run(day, p.path, Math.round(impressions * (p.slug ? 0.05 + 0.04 * r() : 0.12)), impressions, Math.round((3 + k * 1.4 + r()) * 10) / 10);
        n += 1;
      }
      insJob.run('gsc', day, 'done', n, now, null);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return total;
}

/** The dev controls of Search Console: the property taken out of the env and put back, and the saved inspections of
 * the fake site's articles made good / low / stale / none (never a call to Google). */
export function gscControls(db, env, files, now = () => Date.now()) {
  const property = env.GSC_PROPERTY;
  let list = [];
  try {
    list = JSON.parse(files.get('data/search.json') || '[]');
  } catch { /* no posts */ }
  const urls = (Array.isArray(list) ? list : [])
    .filter((p) => p && typeof p.u === 'string' && ARTICLE_PATH_RE.test(p.u) && files.has(`content/posts/${p.s}.md`))
    .map((p) => `${env.SITE_ORIGIN}${p.u}`);
  const setIndexing = (mode) => {
    db.exec('DELETE FROM st_gsc_inspect');
    if (mode === 'none') return;
    const ins = db.prepare('INSERT INTO st_gsc_inspect (url, verdict, coverage, checked_at) VALUES (?, ?, ?, ?)');
    const share = mode === 'low' ? 0.8 : 0.93;
    const at = now() - (mode === 'stale' ? 20 : 1) * 86_400_000;
    db.exec('BEGIN');
    urls.forEach((u, i) => {
      const ok = i < Math.floor(urls.length * share);
      ins.run(u, ok ? 'PASS' : 'NEUTRAL', ok ? 'Submitted and indexed' : 'Crawled - currently not indexed', at);
    });
    db.exec('COMMIT');
  };
  return {
    count: urls.length,
    connected: () => Boolean(env.GSC_PROPERTY),
    setConnected(on) {
      if (on) env.GSC_PROPERTY = property;
      else delete env.GSC_PROPERTY;
    },
    setIndexing,
    /** 'empty': connected, but not one day saved (the answer says since: null); 'full': the seeded days again. */
    setData(mode) {
      if (mode === 'full') {
        seedGsc(db, files, now());
        return;
      }
      db.exec('BEGIN');
      try {
        for (const t of ['st_gsc_page_day', 'st_gsc_query_day']) db.exec(`DELETE FROM ${t}`);
        db.exec("DELETE FROM st_jobs WHERE job = 'gsc'");
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

// One made-up UTC day of Cloudflare's breakdowns (st_cwa_dim_day, job cwa_dims): the top rows of each dimension and the rest as
// '(other)' with page loads only, like the job writes them. `loads` = the day's page loads (the top rows add up to less than it).
const DIM_SEED = {
  page: [['/', 0.22], ['/category/educational/results/', 0.16], ['/post/educational/results/necta-csee-results-2025/', 0.14], ['/past-papers/', 0.1], ['/post/', 0.07]],
  referrer: [['www.google.com', 0.4], ['', 0.3], ['l.facebook.com', 0.1], ['wa.me', 0.06]],
  country: [['Tanzania', 0.82], ['Kenya', 0.07], ['Uganda', 0.04], ['United States', 0.02]],
  device: [['mobile', 0.78], ['desktop', 0.2], ['tablet', 0.015]],
  browser: [['Chrome', 0.6], ['Safari', 0.14], ['Samsung Internet', 0.1], ['Firefox', 0.05], ['Opera Mini', 0.04]],
};
function seedCwaDims(db, day, loads, r, now) {
  const ins = db.prepare('INSERT OR REPLACE INTO st_cwa_dim_day (day, dim, key, visits, views) VALUES (?, ?, ?, ?, ?)');
  let n = 0;
  for (const [dim, list] of Object.entries(DIM_SEED)) {
    let used = 0;
    for (const [key, share] of list) {
      const views = Math.max(1, Math.round(loads * share * (0.85 + 0.3 * r())));
      ins.run(day, dim, key, Math.max(1, Math.round(views * 0.6)), views);
      used += views;
      n++;
    }
    if (loads > used) { ins.run(day, dim, '(other)', null, loads - used); n++; }
  }
  db.prepare("INSERT OR REPLACE INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa_dims', ?, 'done', 1, ?, ?, NULL)").run(day, n, now);
}

// Cloudflare Web Analytics (Task C3): made-up UTC days of visits, page views and speed, with one gap and one day that has
// visits but no speed numbers (NULL), so the screens can show both. Never a call to Cloudflare.
export function seedCwa(db, now = Date.now(), total = 45) {
  const newest = cwaLatestDay(now);
  const gap = gscAddDay(newest, -6);
  const noVitals = gscAddDay(newest, -3);
  const ins = db.prepare('INSERT OR REPLACE INTO st_cwa_day (day, visits, pageviews, lcp_p75, inp_p75, cls_p75, sampled) VALUES (?, ?, ?, ?, ?, ?, 1)');
  const insJob = db.prepare("INSERT OR REPLACE INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa', ?, 'done', 1, 1, ?, ?)");
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM st_cwa_day');
    db.exec('DELETE FROM st_cwa_dim_day');
    db.exec("DELETE FROM st_jobs WHERE job IN ('cwa', 'cwa_dims')");
    for (let i = total - 1; i >= 0; i--) {
      const day = gscAddDay(newest, -i);
      if (day === gap) continue;
      const r = stream(Number(day.replaceAll('-', '')) + 11);
      const visits = Math.round(60 + 40 * r());
      const bare = day === noVitals;
      ins.run(day, visits, Math.round(visits * (1.8 + r())), bare ? null : Math.round(2000 + 900 * r()), bare ? null : Math.round(120 + 160 * r()), bare ? null : Math.round((0.04 + 0.1 * r()) * 1000) / 1000);
      insJob.run(day, now, bare ? 'Page speed numbers were not available for this day' : null);
      seedCwaDims(db, day, Math.round(visits * (1.8 + r())), r, now);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Dev controls of Cloudflare Web Analytics: the site tag taken out and put back, and the saved days emptied or seeded. */
export function cwaControls(db, env, now = () => Date.now()) {
  const tag = env.CWA_SITE_TAG;
  return {
    connected: () => Boolean(env.CWA_SITE_TAG),
    setConnected(on) {
      if (on) env.CWA_SITE_TAG = tag;
      else delete env.CWA_SITE_TAG;
    },
    setData(mode) {
      if (mode === 'full') {
        seedCwa(db, now());
        return;
      }
      db.exec('DELETE FROM st_cwa_day');
      db.exec('DELETE FROM st_cwa_dim_day');
      db.exec("DELETE FROM st_jobs WHERE job IN ('cwa', 'cwa_dims')");
    },
    // A failed sync newer than the last saved day: the speed answer says state "failing" with the server's fixed sentence (the
    // numbers already saved stay). Dev only: nothing here calls Cloudflare. Seeding or emptying the data clears it.
    setFailing(on) {
      const tomorrow = gscAddDay(cwaLatestDay(now()), 1);
      db.prepare("DELETE FROM st_jobs WHERE job = 'cwa' AND status = 'failed'").run();
      if (on) {
        db.prepare("INSERT OR REPLACE INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa', ?, 'failed', 1, 0, ?, ?)").run(tomorrow, now() + 60_000, 'Cloudflare refused the token for Web Analytics');
      }
    },
  };
}

/** A fake Analytics Engine for the dev server (env.CLOUDFLARE): today's views by hour and the last 30 minutes, made
 * afresh from the clock on every question; `counts` holds the questions asked (realtime = the window question, the one grouped by the
 * point's own time). Points carry a device class, a browser and a referrer host so the real-time lists have something to show. */
const SCREENS = ['phone', 'phone', 'phone', 'laptop', 'tablet'];
const BROWSERS = ['Chrome', 'Chrome', 'Safari', 'Firefox', 'Samsung Internet'];
export function liveStatsAe(files, now = () => Date.now()) {
  const ae = fakeAe([]);
  const counts = { realtime: 0, ae: 0 };
  function points() {
    const t = now();
    const today = eatDayOf(t);
    const hourNow = new Date(t + 3 * 3600e3).getUTCHours();
    const list = seedPages(files, today);
    const r = stream(Number(today.replaceAll('-', '')));
    const rows = [];
    for (let h = 0; h < hourNow; h++) {
      for (const [i, p] of list.entries()) {
        if (r() < 0.4) continue;
        rows.push(point({ kind: 'v', day: today, path: p.path, hour: h, visitor: `dev-${h}-${i}`, channel: 'search', ref: 'www.google.com', screen: SCREENS[(h + i) % SCREENS.length], browser: BROWSERS[(h + 2 * i) % BROWSERS.length], country: 'TZ', sample: 1 + Math.floor(r() * 4) }));
      }
    }
    const minute0 = Math.floor(t / 60e3) * 60e3;
    const CH = ['search', 'direct', 'whatsapp', 'social'];
    const REF = ['www.google.com', '', 'wa.me', 'l.facebook.com'];
    const CO = ['TZ', 'TZ', 'TZ', 'KE', 'UG'];
    for (let m = 0; m < 30; m++) {
      const ts = Math.min(minute0 - m * 60e3 + 1000, t);
      const hour = new Date(ts + 3 * 3600e3).getUTCHours();
      const k = 1 + ((m * 7) % 4);
      for (let j = 0; j < k; j++) {
        const p = list[(m + j) % list.length];
        const f = { kind: 'v', day: eatDayOf(ts), path: p.path, hour, visitor: `dev-m${m}-${j}`, channel: CH[(m + j) % CH.length], ref: REF[(m + j) % REF.length], screen: SCREENS[(m + 2 * j) % SCREENS.length], browser: BROWSERS[(m + j) % BROWSERS.length], country: CO[(m * 3 + j) % CO.length], timestamp: ts, sample: 1 + (j % 3) };
        if (m === 4 && j === 0) f.rate = 4; // one sampled point: an estimated part in the lists
        rows.push(point(f));
      }
    }
    return rows;
  }
  return {
    counts,
    fetch(url, init = {}) {
      counts.ae++;
      if (typeof init.body === 'string' && init.body.includes('timestamp AS t')) counts.realtime++;
      ae.rows = points();
      return ae.fetch(url, init);
    },
  };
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
  const fail = { count: 0, path: '', status: 500 }; // the failure control (dev only)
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
    MAIL_FETCH: devMail(dir),
    RESEND_API_KEY: 'dev-not-a-real-key', // never sent anywhere: MAIL_FETCH answers
    MAIL_FROM: 'Mayobe Bros Admin <admin@dev.local>',
    APP_FETCH: async () => new Response('version: 1.2.3\n'), // "Share app": the newest release, made up (nothing is fetched)
    ...secrets(dir),
  };
  // --passkeys (development only): passkeys on for http://localhost:<port> (a browser treats localhost as a secure place; the real
  // server needs an https host, PASSKEY_ALLOW_LOCALHOST is accepted only with this exact pair). The ceremony is done by a real
  // browser page with Chromium's virtual authenticator in the tests (e2e/passkey*.spec.ts): there is no fake in this server.
  if (opt.passkeys) Object.assign(env, { PASSKEY_RP_ID: 'localhost', PASSKEY_ORIGIN: `http://localhost:${port}`, PASSKEY_ALLOW_LOCALHOST: '1' });
  // DEV_SITES (development only): more websites behind this sign-in, as the SITES variable of the real server (src/sites.js)
  // A site of the "wildlife" kind gets its own small made-up repository (dev-wildlife.mjs: three posts, content/site.json,
  // content/categories.json, content/videos.json and three pictures in static/media/inline); its commits are read at
  // GET /__dev/sites/<id>/commits (the text of every .json, .html and .md file a commit wrote; the size and first bytes of a
  // picture) and another push is made with POST /__dev/sites/<id>/move-head, as for the first website.
  // With --comments its readers' Worker also answers the figures per post (GET /v1/sites/<id>/audience/reactions).
  let wild = null;
  if (process.env.DEV_SITES) {
    env.SITES = process.env.DEV_SITES;
    wild = wildlifeHub(env.GITHUB, JSON.parse(process.env.DEV_SITES), fake);
    env.GITHUB = wild;
    // the editor's Red List check (src/iucn.js): a made-up key and a stand-in for the Red List ("Panthera leo" is VU there)
    Object.assign(env, { IUCN: redListFake(), IUCN_API_TOKEN: 'dev-iucn-token-not-real' });
  }
  let stats = null;
  let gsc = null;
  let cwa = null;
  env.ENGAGE_ORIGIN = 'https://engage.dev.local'; // answered by devKeyServices, never fetched
  if (opt['seed-stats']) {
    const days = seedStats(db, files);
    longTitles(fake.files, eatDayOf(Date.now())); // the fake GitHub holds its own copy of the files
    stats = liveStatsAe(files);
    Object.assign(env, { CLOUDFLARE: stats, CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: 'dev-only-not-a-token', STATS_DATASET: 'mayobe_hits' });
    // Search Console: made-up days and inspections, a property and a placeholder credential so the routes answer
    // "connected"; the cron does not run here, and any Google call that was made would be refused (never real).
    seedGsc(db, files);
    Object.assign(env, { GSC_PROPERTY: 'sc-domain:mayobebros.com', GOOGLE_SA_KEY: 'dev-only-not-a-key', GOOGLE: { fetch: async () => new Response('{}', { status: 503 }) } });
    gsc = gscControls(db, env, files);
    gsc.setIndexing('good');
    // Cloudflare Web Analytics: made-up days and a site tag so /v1/stats/speed answers connected; the cron does not run here.
    seedCwa(db);
    env.CWA_SITE_TAG = '0123456789abcdef0123456789abcdef';
    cwa = cwaControls(db, env);
    devKeyServices(env, env.CLOUDFLARE);
    console.log(`Stats seeded (development only): ${days} days of made-up figures, a fake Analytics Engine for today and real time.`);
  }

  // MAYOBE_CMS_DEV_REAL_AI=1 (development only, the owner's own try-out): the AI keys saved in Settings and the AI routes
  // talk to the REAL Anthropic, OpenAI and Gemini instead of the made-up answers of dev-ai.mjs. Every call is charged to the
  // key's account. Everything else stays made up (GitHub, email, Cloudflare, Google, the Red List). Never set by the tests.
  if (process.env.MAYOBE_CMS_DEV_REAL_AI === '1') {
    env.AI_FETCH = (url, init) => fetch(url, init);
    console.log('REAL AI providers are on (MAYOBE_CMS_DEV_REAL_AI=1): AI keys are tested and used against the real services, and calls are charged.');
  }
  if (!opt['seed-stats']) devKeyServices(env);
  // DEV_AUDIENCE (development only, with DEV_SITES): made-up audience figures for the extra websites. Its two questions
  // (src/audience.js) go to the stand-in; every other Cloudflare call goes where it went before. Without it the audience
  // of those websites says that Cloudflare is not connected.
  if (process.env.DEV_AUDIENCE && process.env.DEV_SITES) {
    const base = env.CLOUDFLARE;
    const audience = audienceFake(JSON.parse(process.env.DEV_SITES));
    const mine = (url, init) => /\/rum\/site_info\/list/.test(String(url)) || (/\/graphql$/.test(String(url)) && String(init?.body ?? '').includes('query Audience('));
    env.CLOUDFLARE = { ...base, fetch: (url, init) => (mine(url, init) ? audience.fetch(url, init) : base.fetch(url, init)) };
    if (!env.CF_API_TOKEN) Object.assign(env, { CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: 'dev-only-not-a-token' });
  }

  // --comments (development only): the engage Worker's comment routes as an in-memory fake (see the top of this file)
  let engage = null;
  if (opt.comments) {
    const slugs = [...files.keys()].filter((k) => k.startsWith('content/posts/')).map((k) => k.slice(14, -3)).slice(0, 2);
    engage = createFakeEngage(slugs.length === 2 ? slugs : undefined);
    Object.assign(env, { ENGAGE: engage, ENGAGE_ADMIN_TOKEN: DEV_ENGAGE_TOKEN, COMMENTS_CACHE_MS: 0 });
    // every extra website gets readers' Workers of its own (comments, newsletter), each with its own token, as in production
    engage.sites = {};
    if (env.SITES) {
      const list = JSON.parse(env.SITES);
      for (const site of list) {
        if (!site || typeof site.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(site.id)) continue;
        const name = `SITE_${site.id.toUpperCase().replace(/-/g, '_')}`;
        let own = [];
        try {
          own = JSON.parse(wild?.fakes.get(site.id)?.index ?? '[]').map((row) => String(row[3]).split('/').filter(Boolean).pop()).slice(0, 2);
        } catch {
          own = [];
        }
        const pair = {
          engage: createFakeEngage(own.length === 2 ? own : [`${site.id}-post-one`, `${site.id}-post-two`], { token: `dev-${site.id}-engage-token`, team: `${site.name} Team` }),
          news: createFakeEngage(undefined, { token: `dev-${site.id}-news-token`, people: [[`first.reader@example.org`, 'active', 'site'], [`second.reader@example.org`, 'active', 'site'], [`waiting.reader@example.org`, 'pending', 'site']] }),
        };
        engage.sites[site.id] = pair;
        site.engageOrigin ??= `https://engage-${site.id}.dev.local`;
        site.newsOrigin ??= `https://news-${site.id}.dev.local`;
        Object.assign(env, { [`${name}_ENGAGE`]: pair.engage, [`${name}_ENGAGE_TOKEN`]: `dev-${site.id}-engage-token`, [`${name}_NEWS`]: pair.news, [`${name}_NEWS_TOKEN`]: `dev-${site.id}-news-token` });
      }
      env.SITES = JSON.stringify(list);
    }
  }

  const necta = opt.necta ? await nectaDev(env, { origin: `http://${HOST}:${port}`, data: opt['necta-data'], pages: opt['necta-pages'], site: opt['necta-site'] }) : null;

  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method || 'GET';
      const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
      if ((req.url || '').startsWith('/v1/')) {
        const key = `${method} ${new URL(req.url, 'http://dev').pathname}`;
        requestLog.set(key, (requestLog.get(key) ?? 0) + 1);
      }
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
          const ofSite = /^\/__dev\/sites\/([a-z0-9-]+)\/(commits|move-head)$/.exec(new URL(req.url, 'http://dev').pathname);
          if (input === null) out = { status: 400, json: { error: 'bad_json' } };
          else if (ofSite) out = wild?.fakes.has(ofSite[1]) ? await devControl(wild.fakes.get(ofSite[1]).fake, method, `/__dev/github/${ofSite[2]}`, input) : { status: 404, json: { error: 'not_found' } };
          else if (necta && new URL(req.url, 'http://dev').pathname === '/__dev/necta') out = { status: 200, json: await necta.control(input) };
          else out = await devControl(fake, method, req.url, input, failing, slow, stats, fail, gsc, cwa, engage);
        }
        res.writeHead(out.status, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(out.json));
        return;
      }
      // The first website is also asked under its own name (/v1/sites/mayobe/posts is /v1/posts): a control set on the short
      // address covers both, so a test written for one website holds when the app knows the list of websites.
      const asked = new URL(req.url || '/', 'http://dev').pathname;
      const hits = (p) => asked.startsWith(p) || asked.replace(/^\/v1\/sites\/mayobe\//, '/v1/').startsWith(p);
      if (fail.count > 0 && fail.path && hits(fail.path)) {
        fail.count -= 1;
        res.writeHead(fail.status, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: ({ 403: 'stats_forbidden', 503: 'rows_budget' })[fail.status] ?? 'server_error' }));
        return;
      }
      if (slow.ms > 0 && hits(slow.path)) {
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
      const own = necta && await necta.answer(request);
      if (own) {
        res.writeHead(own.status, Object.fromEntries(own.headers));
        res.end(Buffer.from(await own.arrayBuffer()));
        return;
      }
      const pending = [];
      const ctx = { waitUntil: (p) => { pending.push(Promise.resolve(p).catch(() => {})); }, passThroughOnException() {} };
      const response = await worker.fetch(request, env, ctx);
      if ((response.headers.get('content-type') || '').startsWith('text/event-stream') && response.body) {
        // a writer's stream (the AI routes) goes out as it comes, part by part, as the real Worker hands it on
        res.writeHead(response.status, Object.fromEntries(response.headers));
        for await (const part of response.body) res.write(part);
        res.end();
        await Promise.all(pending);
        return;
      }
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
  // --first-run (development only): the owner starts with the made-up initial password 24681357 and the username dev.owner,
  // as `owner-invite.mjs --first-run` makes them, instead of an invitation key (e2e/first-run.spec.ts).
  let firstRun = false;
  if (opt['first-run'] && !db.prepare("SELECT id FROM users WHERE role = 'owner'").get()) {
    const f = await ownerFirstRunSql({ email: DEV_EMAIL, name: ownerName, username: 'dev.owner', pepper: env.PEPPER, password: '24681357' });
    for (const s of f.sql) db.exec(s);
    firstRun = true;
  }
  server.listen(port, HOST, () => {
    const code = opt['first-run'] ? null : ownerInvite(db, ownerName, env.PEPPER);
    const posts = [...files.keys()].filter((k) => k.startsWith('content/posts/')).length;
    console.log('Mayobe Bros CMS dev server (development only, fake GitHub, nothing is published).');
    console.log(`Repository read from ${repo}: ${posts} posts. Data in ${dir}`);
    if (opt['first-run']) console.log(firstRun ? `Dev owner first run (email ${DEV_EMAIL}, username dev.owner, name ${ownerName}): the made-up initial password is set (see the e2e tests)` : `The dev owner (${DEV_EMAIL}) already exists.`);
    else if (code) console.log(`Dev owner invite code (email ${DEV_EMAIL}, name ${ownerName}): ${code}`);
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
