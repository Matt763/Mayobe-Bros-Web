#!/usr/bin/env node
// Local preview server that behaves like GitHub Pages (folders serve index.html, unknown URLs get 404.html).
//   node scripts/serve.mjs [port]      then open http://127.0.0.1:8000/
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] || process.env.PORT || 8000);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.xsl': 'application/xslt+xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.webm': 'video/webm', '.vtt': 'text/vtt; charset=utf-8', '.pdf': 'application/pdf', '.pfb': 'application/octet-stream',
};

/* /results/* is answered by the results Worker's own code (results-worker/), with a folder standing in for the R2 bucket:
   the same pages, redirects, 404s and sitemaps that Cloudflare will serve, read from results-data/. Cache headers are ignored here. */
const DATA = path.join(ROOT, 'results-data');
const fsBucket = {
  async get(key) {
    const file = path.normalize(path.join(DATA, String(key)));
    if (!file.startsWith(DATA + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
    return { text: async () => fs.readFileSync(file, 'utf8'), httpEtag: `"${fs.statSync(file).mtimeMs.toString(36)}"` };
  },
  async head(key) { return (await this.get(key)) ? {} : null; },
};
function indexMode() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8')).resultsData?.index || 'off'; } catch { return 'off'; }
}
let worker = null;
async function serveResults(req, res) {
  worker = worker || (await import('../results-worker/src/index.js'));
  const origin = `http://${req.headers.host}`;
  const out = await worker.handle(new Request(origin + req.url, { method: req.method }), { RESULTS: fsBucket, ORIGIN: origin, RESULTS_INDEX: indexMode() }, { waitUntil() {} });
  const headers = Object.fromEntries(out.headers);
  headers['cache-control'] = 'no-cache';
  res.writeHead(out.status, headers);
  res.end(Buffer.from(await out.arrayBuffer()));
}

/* /pdf/* and /view/* are answered by papers-worker's own code (papers-worker/src/index.js), the same Worker that will serve them on Cloudflare: same
   headers, byte ranges, 304s, 404s, and the optional redirect for browsers (PDF_REDIRECT=on in the environment of this server; PDF_INDEX=noindex too).
   A folder stands in for the R2 bucket (papers-worker/dev/stand-in.js): PAPERS_DIST, else ~/papers-site/dist, else ~/papers-site/trial, each with
   pdf/<hash>.pdf, view/<hash>.mbv and registry.json (made from data/stamped.json when it is missing). Only stamped files are ever in those folders. */
let papers = null;
async function servePapers(req, res) {
  if (!papers) {
    const [worker, dev] = await Promise.all([import('../papers-worker/src/index.js'), import('../papers-worker/dev/stand-in.js')]);
    papers = { worker, dev, dir: null, checked: 0, bucket: dev.memoryBucket() };
  }
  if (!papers.dir || Date.now() - papers.checked > 10000) { // looked for again every 10 s, so the server need not be restarted when the papers are stamped
    papers.checked = Date.now();
    const found = papers.dev.findDist();
    if (found.dir && found.dir !== papers.dir) { papers.dir = found.dir; papers.bucket = papers.dev.folderBucket(found.dir); console.log(`Papers preview: /pdf and /view are read from ${found.dir}`); }
    else if (!found.dir && !papers.warned) { papers.warned = true; console.log(`Papers preview: no folder with papers found (${found.tried.join(', ')}); /pdf and /view answer 404. Set PAPERS_DIST to a folder with pdf/ and view/.`); }
  }
  papers.worker.resetRegistry(); // a changed registry.json or stamped.json shows up at once
  const origin = `http://${req.headers.host}`;
  const headers = new Headers();
  for (const n of ['range', 'if-range', 'if-none-match', 'accept', 'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site', 'sec-fetch-user']) if (req.headers[n]) headers.set(n, String(req.headers[n]));
  const out = await papers.worker.handle(new Request(origin + req.url, { method: req.method, headers }),
    { PAPERS: papers.bucket, ORIGIN: origin, PDF_INDEX: process.env.PDF_INDEX, PDF_REDIRECT: process.env.PDF_REDIRECT }, { waitUntil() {} });
  res.writeHead(out.status, Object.fromEntries(out.headers));
  if (!out.body || req.method === 'HEAD') { res.end(); return; }
  Readable.fromWeb(out.body).on('error', () => res.destroy()).pipe(res);
}

function resolve(urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath.split('?')[0]); } catch { return null; }
  const file = path.normalize(path.join(ROOT, p));
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) return null;
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    const idx = path.join(file, 'index.html');
    return fs.existsSync(idx) ? idx : null;
  }
  return fs.existsSync(file) ? file : null;
}

http
  .createServer((req, res) => {
    // never expose source/config folders from the preview
    // (any dot-file such as .admin-token, plus worker/ with its keys, docs/ and the build files)
    const pathOnly = req.url.split('?')[0];
    let decoded = pathOnly;
    try { decoded = decodeURIComponent(pathOnly); } catch { /* resolve() refuses it */ }
    const hostOk = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host || '') || !!process.env.HOST;
    const hidden = !hostOk
      || /(^|\/)\.(?!well-known(\/|$))/.test(decoded)
      || /^\/(content|scripts|node_modules|worker|docs)(\/|$)/.test(decoded)
      || /^\/(site\.config\.json|package\.json|package-lock\.json)$/.test(decoded);
    if (!hidden && /^\/(pdf|view)\//.test(pathOnly)) {
      servePapers(req, res).catch((err) => { console.error(err); res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('Papers preview error: ' + err.message); });
      return;
    }
    if (!hidden && (decoded === '/results' || decoded.startsWith('/results/'))) {
      serveResults(req, res).catch((err) => { console.error(err); res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('Results preview error: ' + err.message); });
      return;
    }
    const file = hidden ? null : resolve(req.url);
    const target = file || path.join(ROOT, '404.html');
    const type = TYPES[path.extname(target)] || 'application/octet-stream';
    const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Vary': 'Accept-Encoding' };
    // Compress text the way Cloudflare does in production (brotli, else gzip), so the sizes seen here are the sizes visitors download.
    const accept = String(req.headers['accept-encoding'] || '');
    const text = /^(text\/|application\/(json|xml|xslt\+xml)|image\/svg)/.test(type);
    const enc = !text ? '' : /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : '';
    if (enc) {
      headers['Content-Encoding'] = enc;
      res.writeHead(file ? 200 : 404, headers);
      const z = enc === 'br' ? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }) : zlib.createGzip({ level: 6 });
      fs.createReadStream(target).pipe(z).pipe(res);
      return;
    }
    res.writeHead(file ? 200 : 404, headers);
    fs.createReadStream(target).pipe(res);
  })
  .listen(PORT, process.env.HOST || '127.0.0.1', () => console.log(`Preview: http://${process.env.HOST || '127.0.0.1'}:${PORT}/  (Ctrl+C to stop; HOST=0.0.0.0 lets a phone on the same Wi-Fi open it)`));
