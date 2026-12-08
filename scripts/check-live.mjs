#!/usr/bin/env node
// Confirms the deployed site serves every page it lists and none of its source files.
// Reads <base>/sitemap.xml and its child sitemaps, asks for a random sample of the pages listed
// plus a few fixed addresses (all must answer 200), checks that source files answer 404, and
// reports the commit in /build.json.
//   node scripts/check-live.mjs [--base https://mayobebros.com] [--sample 40]
// The command line waits 1 s between requests. Exit code 1 when anything is wrong.
import { fileURLToPath } from 'node:url';

const FIXED = ['/', '/css/style.css', '/robots.txt', '/feed.xml', '/data/search.json', '/results-shell.html', '/build.json'];
const SOURCES = ['/scripts/build.mjs', '/CLAUDE.md'];
const FALLBACK_SLUG = '10-proven-techniques-to-study-effectively-for-students';

// Every <loc> in an XML text, as a path (with query) on the site. <image:loc> and similar are not matched.
function locPaths(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
    const raw = m[1].replace(/&amp;/g, '&');
    try {
      const u = new URL(raw, 'https://site.invalid');
      out.push(u.pathname + u.search);
    } catch { /* not an address: skip */ }
  }
  return out;
}

function pickSample(list, n, random) {
  const a = list.slice();
  const k = Math.max(0, Math.min(n, a.length));
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(random() * (a.length - i));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, k);
}

export async function checkLive({ base, sample = 40, fetchImpl = globalThis.fetch, random = Math.random, delayMs = 0, log } = {}) {
  const root = String(base).replace(/\/+$/, '');
  const problems = [];
  let first = true;

  async function get(path) {
    if (!first && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    first = false;
    try {
      const res = await fetchImpl(root + path);
      if (log) log(`${res.status} ${path}`);
      return res;
    } catch (err) {
      problems.push(`no answer ${path} (${err && err.message ? err.message : err})`);
      return null;
    }
  }

  async function expect200(path) {
    const res = await get(path);
    if (res && res.status !== 200) problems.push(`${res.status} ${path}`);
    return res && res.status === 200 ? res : null;
  }

  // 1. The sitemap index and its children.
  const pages = new Set();
  const index = await expect200('/sitemap.xml');
  if (index) {
    for (const child of locPaths(await index.text())) {
      const res = await expect200(child);
      if (res) for (const p of locPaths(await res.text())) pages.add(p);
    }
  }
  const pageList = [...pages];

  // 2. A random sample of the pages, plus the fixed addresses.
  const fixed = new Set(FIXED);
  for (const p of pickSample(pageList.filter((p) => !fixed.has(p)), sample, random)) await expect200(p);
  let commit = null;
  for (const p of FIXED) {
    const res = await expect200(p);
    if (res && p === '/build.json') {
      try {
        commit = JSON.parse(await res.text()).commit || null;
      } catch { /* reported below */ }
      if (!commit) problems.push('build.json has no commit');
    }
  }

  // 3. Source files must not be served.
  const postPath = pageList.find((p) => p.startsWith('/post/'));
  const slug = (postPath && postPath.split('/').filter(Boolean).pop()) || FALLBACK_SLUG;
  for (const p of [`/content/posts/${slug}.md`, ...SOURCES]) {
    const res = await get(p);
    if (res && res.status !== 404) problems.push(res.status === 200 ? `source file still served: ${p}` : `${res.status} ${p} (expected 404)`);
  }

  return { ok: problems.length === 0, problems, commit, pages: pageList.length };
}

function argValue(argv, name, fallback) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const base = argValue(argv, '--base', 'https://mayobebros.com');
  const sample = Number(argValue(argv, '--sample', '40'));
  if (!Number.isInteger(sample) || sample < 0) {
    console.error('--sample must be a whole number.');
    process.exit(2);
  }
  const r = await checkLive({ base, sample, delayMs: 1000, log: (line) => console.log(line) });
  console.log(`Pages in the sitemaps: ${r.pages}`);
  console.log(`build.json commit: ${r.commit || 'unknown'}`);
  if (r.ok) {
    console.log('ok');
  } else {
    console.log(`${r.problems.length} problem(s):`);
    for (const p of r.problems) console.log(`  ${p}`);
    process.exitCode = 1;
  }
}
