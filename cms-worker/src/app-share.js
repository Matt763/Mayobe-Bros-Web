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
import { PAGE_CSS, PRELOAD, TITLES, button, hero, previewUrl } from './app-share-look.js';
import { FILES } from './app-share-files.js';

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
const RULES = "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; "
  + "form-action 'self' https://github.com https://release-assets.githubusercontent.com https://objects.githubusercontent.com";

const COMMON = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
  'x-frame-options': 'DENY',
  'content-security-policy': RULES.replace("base-uri 'none'; ", "base-uri 'none'; frame-ancestors 'none'; "),
};

const TITLE = 'Admin app for Windows and Linux';

function page(status_, title, words, head = '') {
  return new Response(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="content-security-policy" content="${RULES}">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="#ffffff">
<title>${title} | Mayobe Bros</title>
${PRELOAD}
<link rel="stylesheet" href="/get-app/page.css">${head}
</head>
<body>
${hero(words)}
</body>
</html>`, { status: status_, headers: { ...COMMON, 'content-type': 'text/html; charset=utf-8' } });
}

const message = (status_, title, text, back = '') => page(status_, title, `<h1 class="note">${title}</h1>
<p class="lead">${text}</p>${back ? `\n<a class="pill" href="${back}"><strong>Back</strong></a>` : ''}`);

const offPage = () => message(410, 'This link is switched off', 'A download link works for 24 hours. Ask your Administrator to share the app again.');

const closes = (at) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Dar_es_Salaam', weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);

// what WhatsApp and Telegram show under the link; search engines never read the page (robots above)
const preview = (env) => {
  const picture = previewUrl(env.APP_PAGE_ORIGIN || '');
  return `
<meta property="og:site_name" content="Mayobe Bros">
<meta property="og:title" content="${TITLE}">
<meta property="og:description" content="Write and publish. One app for all our websites.">${picture ? `
<meta property="og:image" content="${picture}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">` : ''}`;
};

export async function appPageRoute(request, m, env) {
  const share = m[1] ? await liveByKey(env, m[1], Date.now()) : null;
  if (!share) return offPage();
  const version = await latestVersion(env);
  const { total } = await counts(env, share.id);
  return page(200, TITLE, `${TITLES}
<div class="pills">
${button(`/get-app/${share.key}/windows`, 'Windows')}
${button(`/get-app/${share.key}/linux`, 'Linux')}
</div>
<p class="foot">${version ? `Version ${version} · ` : ''}${total} ${total === 1 ? 'download' : 'downloads'} · Open until ${closes(share.expires_at)}</p>`, preview(env));
}

/** The page's pictures and its font (app-share-files.js). The name carries the content's hash, so a browser may keep it for good. */
const byName = new Map(Object.values(FILES).map((f) => [f.name, f]));
export function appFileRoute(request, m) {
  const f = byName.get(m[1]);
  if (!f) return new Response('Not found', { status: 404, headers: { ...COMMON, 'content-type': 'text/plain; charset=utf-8' } });
  return new Response(Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0)), {
    status: 200,
    headers: { ...COMMON, 'cache-control': 'public, max-age=31536000, immutable', 'content-type': f.type },
  });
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

export const appCssRoute = () => new Response(PAGE_CSS, { status: 200, headers: { ...COMMON, 'content-type': 'text/css; charset=utf-8' } });
