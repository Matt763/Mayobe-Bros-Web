// The live preview: the finished post and every school page of a prepared run, working, at mayobebros.com/necta-run/p/<43 random characters>/ for
// 24 hours. Only the CMS gives the address out. Nothing here may be kept by a cache or a search engine, so the results server's own handle() is
// not used (it writes to the zone's cache): only its page builder. Everything that is wrong, old or cancelled gets the same 404.
import { buildPage } from '../../results-worker/src/index.js';
import { getShell, fillShell } from '../../results-worker/src/shell.js';
import { resetMemory } from '../../results-worker/src/data.js';
import { fileOf, resultOf } from './result.js';

export const PREVIEW_MS = 24 * 3600e3;
const HEAD = { 'cache-control': 'no-store, private', 'x-robots-tag': 'noindex, nofollow, noarchive', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' };
const TYPES = { webp: 'image/webp', jpg: 'image/jpeg', json: 'application/json; charset=utf-8' };
const DATA = /^(registry\.json|[a-z]{2,8}-\d{4}\/(?:meta\.json|list\.json|[a-z0-9]{1,20}\.(?:txt|pm)))$/;
const no = () => new Response('Not found', { status: 404, headers: { ...HEAD, 'content-type': 'text/plain; charset=utf-8' } });
const utf8 = (b) => new TextDecoder().decode(b);
let inMemory = '';

export const newToken = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A finished page made private: its data and school links lead into the preview, nothing outside this website is loaded, nothing is counted. */
export function privatePage(html, { base, files = [], until }) {
  let out = html
    .replace(/<script\b[^>]*\bsrc="(?!\/js\/(?:motion|site|results-app|tables)\.js)[^"]*"[^>]*>\s*<\/script>/g, '') // statistics, sign-up and other outside scripts
    .replace(/<meta\b[^>]*\bname="(?:robots|googlebot|referrer)"[^>]*>/gi, '')
    .replace(/(<meta http-equiv="Content-Security-Policy" content=")([^"]*)(")/i, (_, a, rules, b) => a + rules.replace(/ https:\/\/[^\s;]+/g, '').replace(/frame-src(?=;|$)/, "frame-src 'none'") + b)
    .replace(/(["'])\/results\//g, `$1${base}/results/`).replace(/data-pages="\/results"/, `data-pages="${base}/results"`);
  for (const f of files) if (f.startsWith('assets/')) out = out.replaceAll(`https://mayobebros.com/${f}`, `${base}/site/${f}`).replace(new RegExp(`(["'\\s,(])/${f.replace(/[.]/g, '\\.')}`, 'g'), `$1${base}/site/${f}`);
  const when = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Dar_es_Salaam', weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(until);
  const bar = `<p role="note" data-preview-bar style="position:fixed;left:0;right:0;bottom:0;z-index:2147483647;margin:0;padding:6px 12px;background:#070d2b;color:#fff;font:600 14px/1.4 Lato,system-ui,sans-serif;text-align:center">Preview, not published. This private address works until ${when}.</p>`;
  out = out.replace(/<head>/i, '<head>\n<meta name="robots" content="noindex, nofollow, noarchive">\n<meta name="referrer" content="no-referrer">');
  return /<\/body>/i.test(out) ? out.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${bar}</body>`) : out + bar;
}

/** The results server's bucket, as it will be after publishing: this run's files, and the live ones for every other exam. */
function bucket(env, deps, run) {
  const get = async (key) => {
    if (!DATA.test(key)) return null;
    const b = key === 'registry.json' ? await fileOf(env, run, 'preview', key) : key.startsWith(`${run.exam}/`) ? await fileOf(env, run, 'packed', key) : null;
    if (b) return { text: async () => utf8(b), arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) };
    if (key === 'registry.json' || key.startsWith(`${run.exam}/`)) return null;
    const r = await deps.fetchImpl(`${env.SITE}/results/data/${key}`, { signal: AbortSignal.timeout(15e3) });
    if (r.ok) return r;
    if (r.status === 404) return null;
    throw new Error(`the website answered ${r.status}`); // not "there is no such file": the page builder would remember that
  };
  return { get, head: get };
}

export async function preview(request, env, deps, token, rest) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return no();
  const run = await env.DB.prepare('SELECT * FROM necta_runs WHERE preview = ? AND preview_until > ?').bind(token, deps.now()).first();
  if (!run || run.state !== 'ready to preview' || !run.result) return no();
  const base = `/necta-run/p/${token}`, answer = (body, type) => new Response(request.method === 'HEAD' ? null : body, { headers: { ...HEAD, 'content-type': type } });
  const html = async (text) => answer(privatePage(text, { base, until: run.preview_until, files: (await resultOf(env, run))?.files }), 'text/html; charset=utf-8');
  if (rest === 'post/') { const b = await fileOf(env, run, 'preview', 'post.html'); return b ? html(utf8(b)) : no(); }
  if (rest.startsWith('site/assets/')) {
    const name = rest.slice(5), type = TYPES[name.split('.').pop()];
    const b = type ? await fileOf(env, run, 'files', name) : null;
    return b ? answer(b, type) : no();
  }
  const RESULTS = bucket(env, deps, run);
  if (rest.startsWith('results/data/')) {
    const o = await RESULTS.get(rest.slice(13));
    return o ? answer(await o.text(), rest.endsWith('.json') ? TYPES.json : 'text/plain; charset=utf-8') : no();
  }
  if (rest.startsWith('results/')) {
    if (inMemory !== run.result) { resetMemory(); inMemory = run.result; } // the builder remembers the exam list it saw last
    const e = { RESULTS, ORIGIN: env.SITE, FETCH_SHELL: deps.fetchImpl };
    const [made, shell] = [await buildPage(e, `/${rest}`), await getShell(e)];
    if (!made || !shell) return no();
    return html(fillShell(shell, { ...made.page, titleFull: made.page.titleFull || made.page.title, robots: 'noindex', path: made.page.path }));
  }
  return no();
}
