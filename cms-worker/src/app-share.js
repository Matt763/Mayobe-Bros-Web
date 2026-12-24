// "Share app": the owner or an administrator opens a download page for the admin app for 24 hours, on a new private link each time.
// The app's three routes (/v1/app-share) need a signed-in person of those two roles. The page (/get-app/<key>) is for a browser: no
// sign-in, no script, never listed by search engines, never cached. It hands out the installers of the newest release, which GitHub
// serves (the repository is public, so the 24 hours closes this page, not the files), and counts who pressed a button: one per browser
// per link, by a random cookie of which only a hash is kept. No address is stored.
import { json } from './http.js';
import { requireSession } from './session.js';
import { audit } from './audit.js';
import { limit } from './limits.js';
import { throttle, requestNet } from './lockout.js';
import { sha256Hex } from './crypto.js';

export const SHARE_MS = 24 * 60 * 60 * 1000;
const PRESSES = 30; // per network in an hour
const HOUR = 60 * 60 * 1000;
const KEY_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i: a link can be read out
const KEY_LEN = 10;
const SHARERS = { roles: ['owner', 'admin'] };
const INSTALLERS = {
  windows: ['windows', (v) => `Mayobe-Admin-${v}-x64.exe`],
  linux: ['linux', (v) => `Mayobe-Admin-${v}-amd64.deb`],
  appimage: ['linux', (v) => `Mayobe-Admin-${v}-x86_64.AppImage`],
};

function newKey() {
  let out = '';
  while (out.length < KEY_LEN) {
    for (const b of crypto.getRandomValues(new Uint8Array(KEY_LEN))) {
      if (b < 248 && out.length < KEY_LEN) out += KEY_CHARS[b % 31]; // 248 = 8 x 31: every character equally likely
    }
  }
  return out;
}

// ---------- the newest release ----------

let release = { at: 0, version: null };
export const resetAppShareCache = () => { release = { at: 0, version: null }; };
const releases = (env) => `https://github.com/${env.GH_OWNER}/${env.GH_REPO}/releases`;

/** The version the app's own updater would take (the release's latest.yml); null when it cannot be read. Kept for 5 minutes. */
async function latestVersion(env) {
  const now = Date.now();
  if (release.version && now - release.at < 5 * 60 * 1000) return release.version;
  try {
    const res = await (env.APP_FETCH || fetch)(`${releases(env)}/latest/download/latest.yml`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const version = (await res.text()).slice(0, 2000).match(/^version: (\d{1,4}\.\d{1,4}\.\d{1,4})\r?$/m)?.[1] ?? null;
    if (version) release = { at: now, version };
    return version;
  } catch {
    return null;
  }
}

// ---------- the database ----------

const liveByKey = (env, key, now) => env.DB.prepare('SELECT * FROM app_shares WHERE key = ?1 AND stopped_at IS NULL AND expires_at > ?2').bind(key, now).first();

async function counts(env, shareId) {
  const rows = shareId === undefined
    ? await env.DB.prepare('SELECT platform, COUNT(*) AS n FROM app_downloads GROUP BY platform').all()
    : await env.DB.prepare('SELECT platform, COUNT(*) AS n FROM app_downloads WHERE share_id = ?1 GROUP BY platform').bind(shareId).all();
  const of = (p) => rows.results.find((r) => r.platform === p)?.n ?? 0;
  return { windows: of('windows'), linux: of('linux'), total: of('windows') + of('linux') };
}

async function status(request, env) {
  const now = Date.now();
  const last = await env.DB.prepare('SELECT s.*, u.name AS by_name FROM app_shares s LEFT JOIN users u ON u.id = s.created_by ORDER BY s.id DESC LIMIT 1').first();
  const active = !!last && last.stopped_at === null && last.expires_at > now;
  return json({
    active,
    url: active ? `${env.APP_PAGE_ORIGIN || new URL(request.url).origin}/get-app/${last.key}` : null,
    expiresAt: active ? last.expires_at : null,
    by: active ? last.by_name ?? null : null,
    link: last ? await counts(env, last.id) : { windows: 0, linux: 0, total: 0 },
    all: await counts(env),
  });
}

// ---------- the app's routes ----------

export async function appShareRoute(request, _m, env) {
  await requireSession(env, request, SHARERS);
  return status(request, env);
}

/** Opens the page. While one link is open it is answered again: a second press never breaks a link already sent. */
export async function appShareStartRoute(request, _m, env) {
  const { user } = await requireSession(env, request, SHARERS);
  await limit(env, user, 'share');
  const now = Date.now();
  const made = await env.DB.prepare(
    `INSERT INTO app_shares (key, created_by, created_at, expires_at)
     SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (SELECT 1 FROM app_shares WHERE stopped_at IS NULL AND expires_at > ?3)`,
  ).bind(newKey(), user.id, now, now + SHARE_MS).run();
  if (made.meta.changes === 1) await audit(env, user.id, 'app.share_started');
  return status(request, env);
}

export async function appShareStopRoute(request, _m, env) {
  const { user } = await requireSession(env, request, SHARERS);
  await limit(env, user, 'share');
  const stopped = await env.DB.prepare('UPDATE app_shares SET stopped_at = ?1 WHERE stopped_at IS NULL AND expires_at > ?1').bind(Date.now()).run();
  if (stopped.meta.changes) await audit(env, user.id, 'app.share_stopped');
  return status(request, env);
}

// ---------- the page ----------

// Written into the page as well: a header rule of the domain replaces the content-security-policy header on mayobebros.com.
// form-action also covers where a form's answer redirects: the installer comes from GitHub
const RULES = "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; "
  + "form-action 'self' https://github.com https://release-assets.githubusercontent.com https://objects.githubusercontent.com";

const COMMON = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
  'x-frame-options': 'DENY',
  'content-security-policy': RULES.replace("base-uri 'none'; ", "base-uri 'none'; frame-ancestors 'none'; "),
};

const arrow = '<svg class="arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 20h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function page(status_, title, body) {
  return new Response(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="content-security-policy" content="${RULES}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<title>${title} | Mayobe Bros</title>
<link rel="stylesheet" href="/get-app/page.css">
</head>
<body>
<main>
<section class="panel">
<p class="brand"><img src="/assets/img/logo-500.webp" width="500" height="98" alt="Mayobe Bros"></p>
${body}
</section>
</main>
</body>
</html>`, { status: status_, headers: { ...COMMON, 'content-type': 'text/html; charset=utf-8' } });
}

const message = (status_, title, text, back = '') => page(status_, title, `<h1>${title}</h1>
<p class="lead">${text}</p>${back ? `\n<p class="again"><a href="${back}">Back to the download page</a></p>` : ''}`);

const offPage = () => message(410, 'This link is switched off', 'A download link works for 24 hours. Ask your Administrator to share the app again.');

const closes = (at) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Dar_es_Salaam', weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);

export async function appPageRoute(request, m, env) {
  const share = m[1] ? await liveByKey(env, m[1], Date.now()) : null;
  if (!share) return offPage();
  const version = await latestVersion(env);
  const { total } = await counts(env, share.id);
  const form = (platform, label, sub) => `<form method="post" action="/get-app/${share.key}/${platform}">
<button class="get">${arrow}<span><strong>${label}</strong><small>${sub}</small></span></button>
</form>`;
  return page(200, 'Get the admin app', `<h1>Mayobe Bros Admin for your computer</h1>
<p class="lead">Write and publish for our websites from one app.</p>
<div class="choices">
${form('windows', 'Download for Windows', 'Windows 10 or 11, 64-bit')}
${form('linux', 'Download for Linux', 'Ubuntu or Debian (.deb)')}
</div>
<form class="other" method="post" action="/get-app/${share.key}/appimage">
<button class="link">Other Linux: download the AppImage</button>
</form>
<div class="notes">
<div>
<h2>Install on Windows</h2>
<p>Open the file. If Windows says it protected your PC, choose “More info”, then “Run anyway”.</p>
</div>
<div>
<h2>Install on Linux</h2>
<p>Open the .deb and choose Install. It does not update itself. The AppImage does: allow it to run as a program first (Ubuntu may also need libfuse2).</p>
</div>
</div>
<p class="signin">To sign in you need an invitation key from your Administrator.</p>
<p class="meta">${version ? `Version ${version} · ` : ''}${total} ${total === 1 ? 'download' : 'downloads'} from this link · Closes ${closes(share.expires_at)} (Dar es Salaam)</p>`);
}

const COOKIE = /(?:^|;\s*)mb_get=([A-Za-z0-9_-]{16,64})(?:;|$)/;

export async function appDownloadRoute(request, m, env) {
  const [, key, choice] = m;
  const now = Date.now();
  const share = await liveByKey(env, key, now);
  if (!share) return offPage();
  const back = `/get-app/${share.key}`;
  if (!(await throttle(env, `rl:get:${requestNet(request)}`, PRESSES, HOUR, now)).ok) return message(429, 'Too many tries', 'Try again in an hour.', back);
  const version = await latestVersion(env);
  if (!version) return message(503, 'The download did not start', 'The file could not be reached. Try again in a minute.', back);
  const [platform, file] = INSTALLERS[choice];
  const visitor = (request.headers.get('cookie') || '').match(COOKIE)?.[1]
    ?? btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18)))).replace(/\+/g, '-').replace(/\//g, '_');
  await env.DB.prepare(
    `INSERT INTO app_downloads (share_id, visitor, platform, at) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(share_id, visitor) DO UPDATE SET platform = excluded.platform`,
  ).bind(share.id, await sha256Hex(`${share.id}|${visitor}`), platform, now).run();
  return new Response(null, {
    status: 303,
    headers: {
      ...COMMON,
      location: `${releases(env)}/download/admin-v${version}/${file(version)}`,
      'set-cookie': `mb_get=${visitor}; Path=/get-app; Max-Age=86400; Secure; HttpOnly; SameSite=Lax`,
    },
  });
}

// Brand: navy #070d2b, gold #f1d9a2, green #3f9b4d, blue #1e3a9e. System fonts, as the website. No script, no motion, no blur.
export const PAGE_CSS = `:root { --navy: #070d2b; --gold: #f1d9a2; --soft: #c9d1ee; --faint: #9fabd4; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; padding: clamp(0.75rem, 4vw, 2.5rem); background: #eef1f8; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif; line-height: 1.55; }
main { width: 100%; max-width: 46rem; }
.panel { position: relative; overflow: hidden; background: var(--navy); color: #fff; border: 1px solid rgba(241, 217, 162, 0.35); border-radius: 1.25rem; padding: clamp(1.5rem, 6vw, 3rem) clamp(1.25rem, 6vw, 3rem) clamp(2rem, 6vw, 3rem); box-shadow: 0 1.5rem 3rem -1.5rem rgba(7, 13, 43, 0.55); text-align: center; }
.panel::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 6px; background: linear-gradient(90deg, #3f9b4d, #1e3a9e); }
.brand { margin: 0 0 1.75rem; }
.brand img { width: 11rem; max-width: 70%; height: auto; background: #fff; border-radius: 0.75rem; padding: 0.55rem 0.9rem; box-sizing: content-box; color: var(--navy); }
h1 { margin: 0; font-size: clamp(1.75rem, 6vw, 2.75rem); font-weight: 800; line-height: 1.12; letter-spacing: -0.02em; text-wrap: balance; }
.lead { margin: 0.75rem auto 0; max-width: 34rem; color: var(--soft); font-size: 1.0625rem; text-wrap: balance; }
.choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 0.875rem; margin: 2rem 0 0; }
.choices form { display: grid; }
button { font: inherit; cursor: pointer; }
.get { display: flex; align-items: center; justify-content: center; gap: 0.875rem; width: 100%; min-height: 4.75rem; padding: 0.875rem 1rem; border: 0; border-radius: 0.875rem; background: var(--gold); color: var(--navy); text-align: left; }
.get:hover { background: #ffe8b8; }
.get span { display: grid; }
.get strong { font-size: 1.0625rem; font-weight: 800; }
.get small { font-size: 0.8125rem; color: #2c3356; }
.arrow { width: 1.75rem; height: 1.75rem; flex: none; }
button:focus-visible, a:focus-visible { outline: 3px solid #fff; outline-offset: 3px; }
.other { margin: 0.75rem 0 0; }
.link { min-height: 2.75rem; padding: 0.5rem 0.75rem; background: none; border: 0; color: var(--gold); font-size: 0.9375rem; text-decoration: underline; text-underline-offset: 0.2em; }
.notes { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 1.25rem 2rem; margin: 1.75rem 0 0; padding: 1.5rem 0 0; border-top: 1px solid rgba(241, 217, 162, 0.28); text-align: left; }
h2 { margin: 0 0 0.35rem; font-size: 0.9375rem; font-weight: 800; color: var(--gold); }
.notes p { margin: 0; font-size: 0.9375rem; color: var(--soft); }
.signin { margin: 1.5rem 0 0; font-size: 0.9375rem; }
.meta { margin: 0.5rem 0 0; font-size: 0.8125rem; color: var(--faint); }
.again { margin: 1.5rem 0 0; }
a { color: var(--gold); }
@media (prefers-color-scheme: dark) { body { background: #03061a; } .panel { box-shadow: none; } }
`;

export const appCssRoute = () => new Response(PAGE_CSS, { status: 200, headers: { ...COMMON, 'content-type': 'text/css; charset=utf-8' } });
