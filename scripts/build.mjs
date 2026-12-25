#!/usr/bin/env node
// Static site generator for Mayobe Bros. No dependencies; needs Node 18+.
//
//   node scripts/build.mjs               build the whole site into the repo root
//   node scripts/build.mjs --check       validate content only, write nothing
//   node scripts/build.mjs --no-samples  leave out posts marked `sample: true`
//   node scripts/build.mjs --api <url>   override commentsApi (for local testing only)
//   node scripts/build.mjs --newsletter  turn the newsletter form and /newsletter/ on for this build (with --api, for local testing)
//
// Sources:  site.config.json · content/categories.json · content/posts/*.md · content/pages/*.html
// Output:   index.html, post/, category/, label/, popular/, search/, author/, <page>/, 404.html,
//           sitemap.xml, feed.xml, robots.txt, manifest.json, data/search.json, data/post-index.json, assets/share/*.jpg (link-preview pictures,
//           see scripts/lib/share.mjs) and assets/email/* (email pictures, see scripts/lib/email-images.mjs); both need Chromium
//           and ffmpeg, otherwise the build only warns
// Every generated file is recorded in .build-manifest.json so removed posts are cleaned up.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseFrontMatter } from './lib/frontmatter.mjs';
import { postRefs, postIndexJson } from './lib/post-index.mjs';
import { markdown, slugify } from './lib/markdown.mjs';
import { createRenderer, newsletterOn, newsletterSetting, statsSetting } from './lib/render.mjs';
import { lintPost } from './lib/lint.mjs';
import { checkPost, checkAuthor, SLUG_RE, bodyFacts, excerptOf, tagsOf } from './lib/validate.mjs';
import { decodeList } from '../js/results-codec.js';
import { learn } from '../results-worker/src/exams.js';
import { EXAMS } from '../results-worker/src/util.js';
import { READS } from './lib/results-exams.mjs';
import { letterOf } from '../js/results-app.js';
import { buildIndex as buildPapersIndex } from '../js/papers-core.js';
import { EXAMS as PAPER_EXAMS, GROUPS as PAPER_GROUPS, SEARCH_ORDER as PAPER_ORDER } from './lib/papers-app.mjs';
import { buildPaperPages, solutionsIndex, yearPostMeta, SECTION_OF as PAPER_SECTION } from './lib/papers-pages.mjs';
import { makeShareCards } from './lib/share.mjs';
import { makeEmailImages, emailSpec } from './lib/email-images.mjs';
import { licenseXml } from './lib/ai-policy.mjs';
import { maintenanceSetting, coverOutput, checkUnpublished } from './lib/maintenance.mjs';
import { adsDefaults, checkAds, checkForSite } from './lib/ads-config.mjs';
import { adsAnywhere } from './lib/ads-render.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const args = new Set(argv);
const CHECK_ONLY = args.has('--check');
// --maintenance=site covers every page with the under-construction page for this build, --maintenance=off shows the real site whatever
// site.config.json "maintenance" says (see docs/under-construction.md). Anything else is an error.
const MAINT_FLAG = (argv.find((a) => a.startsWith('--maintenance=')) || '').slice('--maintenance='.length);
// --out=<folder> writes the built site into that folder instead of the project (a preview that leaves the committed files, the link-preview
// pictures and the manifests alone; serve it over the project with scripts/serve.mjs or any static server that falls back to the project)
const OUT_ARG = argv.find((a) => a.startsWith('--out='));
const OUT_DIR = OUT_ARG ? path.resolve(process.cwd(), OUT_ARG.slice('--out='.length)) : '';
if (OUT_ARG && (!OUT_DIR || OUT_DIR === ROOT || ROOT.startsWith(OUT_DIR + path.sep))) { console.error('--out=<folder> needs a folder that is not the project and does not contain it'); process.exit(1); }
const NO_WRITE = CHECK_ONLY || !!OUT_DIR; // nothing in the project is touched (pictures, manifests, built pages)
const NO_SAMPLES = args.has('--no-samples');
const API_OVERRIDE = argv.includes('--api') ? argv[argv.indexOf('--api') + 1] : null;
const NEWSLETTER_FLAG = args.has('--newsletter');

const RESERVED_TOP = new Set(['past-papers', 'pdf', 'view', 'post', 'category', 'label', 'popular', 'search', 'data', 'assets', 'css', 'js', 'content', 'scripts', 'worker', 'vendor', 'tag', 'results-data', 'results', 'author', '404', 'index', 'feed', 'sitemap']);

const errors = [];
const warnings = [];
const fail = (where, msg) => errors.push(`${where}: ${msg}`);
const warn = (where, msg) => warnings.push(`${where}: ${msg}`);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
  } catch (err) {
    console.error(`Cannot read ${file}: ${err.message}`);
    process.exit(1);
  }
}

/* ------------------------------------------------------- image dimensions */
function imageSize(rel) {
  if (!rel || /^(https?:)?\/\//.test(rel)) return null;
  const f = path.join(ROOT, rel.replace(/^\//, ''));
  if (!fs.existsSync(f)) return null;
  const b = fs.readFileSync(f);
  try {
    if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
      const t = b.toString('ascii', 12, 16);
      if (t === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
      if (t === 'VP8L') { const v = b.readUInt32LE(21); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
      if (t === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
    }
    if (b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG') return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    if (b[0] === 0xff && b[1] === 0xd8) {
      for (let i = 2; i < b.length; ) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
        i += 2 + b.readUInt16BE(i + 2);
      }
    }
  } catch { /* fall through */ }
  return null;
}

/* ----------------------------------------------------------------- config */
const DEFAULTS = {
  language: 'en',
  themeColor: '#1e40af',
  basePath: '',
  postsPerPage: 15,
  homeRecentCount: 6,
  author: 'Mayobe Bros',
  heroBadge: 'Knowledge & Insights',
  footerText: 'Clear, honest guides on education, money, business and technology in Tanzania.',
  contact: { general: '', support: '', executive: '', formAction: '' },
  social: {},
  authors: [],
  pageHeroes: {},
  adsense: { client: '', autoAds: false, sidebarSlot: '' },
  ads: adsDefaults(), // the ads manager (Adsterra, Adcash): everything off; see scripts/lib/ads-config.mjs
  commentsApi: '',
  turnstileSiteKey: '',
  blockAiCrawlers: true,
  aiAnswers: 'allow',
  copyGuard: { mode: 'attribute', minChars: 160 },
  resultsData: { base: '/results-data', pages: false, index: 'off', datasets: {} },
};
const userConfig = readJson('site.config.json');
const config = { ...DEFAULTS, ...userConfig, contact: { ...DEFAULTS.contact, ...userConfig.contact }, adsense: { ...DEFAULTS.adsense, ...userConfig.adsense }, copyGuard: { ...DEFAULTS.copyGuard, ...userConfig.copyGuard }, resultsData: { ...DEFAULTS.resultsData, ...userConfig.resultsData } };
if (API_OVERRIDE !== null) config.commentsApi = API_OVERRIDE;
if (!config.siteUrl || !/^https?:\/\//.test(config.siteUrl)) fail('site.config.json', '"siteUrl" must be a full URL such as https://mayobebros.com');
if (!['allow', 'block'].includes(config.aiAnswers)) fail('site.config.json', '"aiAnswers" must be "allow" (AI search and answer tools may read the site under the AI Use Terms) or "block" (they are refused too)');
if (!['attribute', 'limit', 'off'].includes(config.copyGuard.mode) || !Number.isInteger(config.copyGuard.minChars) || config.copyGuard.minChars < 40 || config.copyGuard.minChars > 2000) fail('site.config.json', '"copyGuard" must be {"mode": "attribute" | "limit" | "off", "minChars": a whole number from 40 to 2000}');
if (config.basePath && !/^\/[^/].*[^/]$|^\/[^/]$/.test(config.basePath)) fail('site.config.json', '"basePath" must be empty or look like "/repo-name" (leading slash, no trailing slash)');
if (config.commentsApi && !/^https?:\/\//.test(config.commentsApi)) fail('site.config.json', '"commentsApi" must be a full URL or empty');
{
  const nl = newsletterSetting(config.newsletterAction, NEWSLETTER_FLAG);
  if (nl.error) fail('site.config.json', nl.error);
  else config.newsletterAction = nl.action;
  if (nl.action === 'api' && !config.commentsApi) warn('site.config.json', `the newsletter needs "commentsApi"${NEWSLETTER_FLAG ? ' (or --api)' : ''}; the footer keeps the RSS button until it is set`);
}
const NEWSLETTER_ON = !errors.length && newsletterOn(config);
// The visitor counter: site.config.json "stats" and the sample rate in content/stats-rate.json (changed by the CMS budget guard); the
// builder writes { rate, consent } to data/stats.json, which js/stats.js reads (see statsSetting() in scripts/lib/render.mjs)
let statsRateFile = null;
try { statsRateFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/stats-rate.json'), 'utf8')); } catch { statsRateFile = null; }
const STATS = statsSetting(config.stats, statsRateFile);
for (const [where, msg] of STATS.errors) fail(where, msg);
// The ads manager: "ads" is replaced as a whole (never merged field by field), and anything that is not exactly the checked shape stops the build.
{
  const r = checkAds(config.ads);
  for (const [where, msg] of Object.entries({ ...r.errors, ...(r.ok ? checkForSite(config.ads, 'mayobe') : {}) })) fail('site.config.json', `"ads" ${where === 'ads' ? '' : `${where}: `}${msg}`);
}
if (config.adsense.sidebarSlot && !/^\d{6,20}$/.test(String(config.adsense.sidebarSlot).trim())) warn('site.config.json', '"adsense.sidebarSlot" should be only the numbers of the ad unit (data-ad-slot), for example "1234567890"; the sidebar ad is left out until it is');
/* ------------------------------------------------- results search pages (front matter `app: results`)
   The nine NECTA results posts show a search app instead of an article (docs/superpowers/specs/2026-11-10-results-app-design.md). The data is
   not in git: config.resultsData.base says where it is fetched from, and config.resultsData.datasets lists the exams that have data, each with
   the official NECTA page. Counts and the "last verified" date come from results-data/<exam>/meta.json when it is present on this computer, and are
   kept in content/results-manifest.json so a build without the data folder prints the same numbers. */
{
  const rd = config.resultsData;
  // exams added in the app (NECTA Results), after this program was written
  for (const [cat, x] of Object.entries(readJson('content/results-exams.json'))) if (!learn(cat, x)) fail('content/results-exams.json', `"${cat}" needs "reads" (${READS.join(', ')}) and NECTA's name of the exam, and must not be an exam this site knows already`);
  const isExam = (id) => { const m = /^([a-z]{2,8})-\d{4}$/.exec(String(id)); return !!m && Object.hasOwn(EXAMS, m[1]); };
  const b = String(rd.base || '');
  if (!/^\/[a-z0-9/_-]*[a-z0-9_-]$|^https:\/\/[^\s/]+(\/[^\s]*[^\s/])?$/i.test(b)) fail('site.config.json', '"resultsData.base" must be a path such as "/results-data" or an https address without a trailing slash');
  if (typeof rd.pages !== 'boolean') fail('site.config.json', '"resultsData.pages" must be true or false (true = the results Worker\'s pages exist and the exam pages link to them)');
  if (!/^(off|hubs|hubs\+20\d\d|all)$/.test(rd.index || '')) fail('site.config.json', '"resultsData.index" must be "off", "hubs", "hubs+YYYY" or "all" (it is also the Worker variable RESULTS_INDEX; see results-worker/README.md)');
  for (const id of rd.unavailable || []) if (!isExam(id)) fail('site.config.json', `"resultsData.unavailable" entry "${id}" must look like csee-2004`);
  for (const [id, d] of Object.entries(rd.datasets || {})) {
    if (!isExam(id)) fail('site.config.json', `"resultsData.datasets" key "${id}" must look like csee-2024`);
    // a year NECTA no longer serves (ACSEE 2004) links the Internet Archive's saved copy of the NECTA page: https://web.archive.org/web/<timestamp>/http://www.necta.go.tz/...
    if (!d || !/^https:\/\/([a-z0-9-]+\.)?necta\.go\.tz\/|^https:\/\/web\.archive\.org\/web\/\d{4,14}\/https?:\/\/([a-z0-9-]+\.)?necta\.go\.tz[:\d]*\//.test(d.official || '')) fail('site.config.json', `"resultsData.datasets.${id}.official" must be a NECTA results page (https://...necta.go.tz/...) or the Internet Archive copy of one`);
  }
}
const manifestFile = path.join(ROOT, 'content/results-manifest.json');
let resultsManifest = {};
try { resultsManifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch { resultsManifest = {}; }
let manifestChanged = false;
function resultsDataset(id) {
  const d = config.resultsData.datasets?.[id];
  if (!d) return null;
  let live = null;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'results-data', id, 'meta.json'), 'utf8'));
    if (Number.isInteger(j.total) && Number.isInteger(j.online) && /^\d{4}-\d{2}-\d{2}$/.test(j.verified || '')) {
      live = { total: j.total, online: j.online, verified: j.verified, ...(/maktaba\.tetea\.org/.test(j.ut || '') ? { mirror: true } : {}), ...(/web\.archive\.org/.test(j.ut || '') ? { archive: true } : {}), ...(/^[0-9a-f]{6,16}$/.test(j.key || '') ? { key: j.key + (j.pm ? '1' : '') } : {}) }; // the PREM switch is part of the ?v= tag: turning it on must not wait for a cached meta.json
      // centres with results here, per first letter (the "Browse A to Z" links); the same rule as the Worker's lists
      const letters = {};
      for (const r of decodeList(JSON.parse(fs.readFileSync(path.join(ROOT, 'results-data', id, 'list.json'), 'utf8')), j.kind)) if (r[2]) { const L = letterOf(r[1]); letters[L] = (letters[L] || 0) + 1; }
      live.letters = letters;
    }
  } catch { /* the data folder is not on this computer: use the saved numbers */ }
  if (live && JSON.stringify(resultsManifest[id]) !== JSON.stringify(live)) { resultsManifest[id] = live; manifestChanged = true; }
  const info = live || resultsManifest[id];
  if (!info) return null;
  return { ...info, official: d.official };
}
/* ------------------------------------------------- past papers pages (front matter `app: papers`)
   One post per exam + year under Education > Examination Past Papers. The page is made at build time from content/papers-manifest.json
   (titles, page counts and file ids, written by scripts/papers-manifest.mjs from the owner's separate papers project). The PDFs are NOT in this
   repository: config.pastPapers.pdfBase says where the reader fetches them from. */
let papersManifest = {};
try { papersManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/papers-manifest.json'), 'utf8')); } catch { papersManifest = {}; }
// format v2 (docs/past-papers-publishing.md): only the owner's retyped papers and his own solutions; an exam year with neither has no page yet (its post is skipped, see below)
const papersYears = papersManifest.v === 2 ? papersManifest.years || {} : {};
if (papersManifest.v !== undefined && papersManifest.v !== 2) fail('content/papers-manifest.json', 'unsupported format: run node scripts/papers-manifest.mjs');
{
  const pp = config.pastPapers || {};
  if (pp.pdfBase !== undefined && !/^\/[a-z0-9/_-]*[a-z0-9_-]$|^https:\/\/[^\s/]+(\/[^\s]*[^\s/])?$/i.test(String(pp.pdfBase))) fail('site.config.json', '"pastPapers.pdfBase" must be a path such as "/pdf" or an https address without a trailing slash');
}
const authors = (config.authors || []).map((a) => ({ ...a, slug: a.slug || slugify(a.name) }));

/* ------------------------------------------------------------- categories */
const allCategories = readJson('content/categories.json');
const catSlugs = new Set();
for (const c of allCategories) {
  c.labels = c.labels || [];
  if (!c.name || !c.slug) fail('content/categories.json', `every category needs a name and slug (${JSON.stringify(c).slice(0, 60)})`);
  if (c.slug && !SLUG_RE.test(c.slug)) fail('content/categories.json', `category slug "${c.slug}" must be lowercase letters, numbers and hyphens`);
  if (c.slug === 'page') fail('content/categories.json', 'category slug "page" is reserved');
  if (catSlugs.has(c.slug)) fail('content/categories.json', `duplicate category slug "${c.slug}"`);
  catSlugs.add(c.slug);
  const ls = new Set();
  for (const l of c.labels) {
    if (!l.name || !l.slug || !SLUG_RE.test(l.slug)) fail('content/categories.json', `label in "${c.slug}" needs a name and a valid slug (${l.slug})`);
    if (l.slug === 'page') fail('content/categories.json', 'label slug "page" is reserved');
    if (ls.has(l.slug)) fail('content/categories.json', `duplicate label "${l.slug}" in "${c.slug}"`);
    ls.add(l.slug);
    if (l.search != null && l.search !== 'papers') fail('content/categories.json', `label "${c.slug}/${l.slug}": "search" can only be "papers"`);
    // sections: a second level under a label (the sub-menu under the hero, e.g. Results > CSEE, ACSEE, PSLE, Guides)
    l.sections = l.sections || [];
    const ss = new Set();
    for (const s of l.sections) {
      const at = `section in "${c.slug}/${l.slug}"`;
      if (!s.name || !s.slug || !SLUG_RE.test(s.slug)) fail('content/categories.json', `${at} needs a name and a valid slug (${s.slug})`);
      if (s.slug === 'page') fail('content/categories.json', 'section slug "page" is reserved');
      if (ss.has(s.slug)) fail('content/categories.json', `duplicate ${at}: "${s.slug}"`);
      ss.add(s.slug);
      if (!s.description) fail('content/categories.json', `${at} "${s.slug}" needs a description`);
      if (!s.image) fail('content/categories.json', `${at} "${s.slug}" needs its own hero "image"`);
      else if (!fs.existsSync(path.join(ROOT, String(s.image).replace(/^\//, '')))) fail('content/categories.json', `${at} "${s.slug}": image file not found: ${s.image}`);
    }
  }
}

/* Results portals (content/portals.json): the "check your results" card on a section page, keyed "<label>/<section>".
   Official links, steps and the clarifications FAQ. Every link must be https, every question needs an answer. */
const portals = fs.existsSync(path.join(ROOT, 'content/portals.json')) ? readJson('content/portals.json') : {};
for (const [key, p] of Object.entries(portals)) {
  const at = `content/portals.json "${key}"`;
  const [lSlug, sSlug] = key.split('/');
  const lab = allCategories.flatMap((c) => c.labels).find((l) => l.slug === lSlug);
  if (!lab || !(lab.sections || []).some((s) => s.slug === sSlug)) fail('content/portals.json', `"${key}" does not match a label/section in content/categories.json`);
  if (!p.title || !p.intro) fail('content/portals.json', `${at} needs "title" and "intro"`);
  if (!p.checked || !/^\d{4}-\d{2}-\d{2}$/.test(String(p.checked))) fail('content/portals.json', `${at} needs "checked": "YYYY-MM-DD" (the day the links were last opened)`);
  const https = (u) => /^https:\/\/[^\s"<>]+$/.test(String(u || ''));
  if (!p.button || !p.button.label || !https(p.button.url)) fail('content/portals.json', `${at} needs a "button" with a label and an https url`);
  if (!Array.isArray(p.steps) || p.steps.length < 2) fail('content/portals.json', `${at} needs at least 2 "steps"`);
  for (const q of p.faq || []) if (!q.q || !q.a) fail('content/portals.json', `${at}: every faq item needs "q" and "a"`);
  for (const n of p.next || []) if (!n.label || !https(n.url)) fail('content/portals.json', `${at}: every "next" link needs a label and an https url`);
}

/* ------------------------------------------------------------------ posts */
function parseDate(value, where, field = 'date') {
  if (!value) return null;
  const s = String(value).trim();
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : new Date(s);
  if (Number.isNaN(d.getTime())) {
    fail(where, `"${field}: ${s}" is not a valid date (use YYYY-MM-DD)`);
    return null;
  }
  return d;
}

// Markdown refers to pictures as `assets/posts/x.webp`; make those absolute (and add width/height so the page does not jump).
const BASE = (config.basePath || '').replace(/\/$/, '');
function localizeHtml(html) {
  html = html.replace(/<img\b([^>]*?)\ssrc="(?!https?:|\/\/|data:|\/)([^"]+)"([^>]*)>/gi, (m, pre, src, post) => {
    const s = imageSize(src);
    const dims = s && !/\swidth=/.test(pre + post) ? ` width="${s.w}" height="${s.h}"` : '';
    return `<img${pre} src="${BASE}/${src}"${dims}${post}>`;
  });
  if (BASE) html = html.replace(/\b(href|src|poster)="\/(?!\/)/g, `$1="${BASE}/`);
  return html;
}

const postsDir = path.join(ROOT, 'content/posts');
const postFiles = fs.existsSync(postsDir) ? fs.readdirSync(postsDir).filter((f) => /\.(md|markdown|html)$/i.test(f)).sort() : [];
const posts = [];
const seen = new Map();
let drafts = 0;
const notices = []; // drafts taken offline for a while (front matter `unpublished: updating | review`): one notice page each, see checkUnpublished()
let skippedSamples = 0;
let noPapers = 0;
const now = Date.now();

for (const file of postFiles) {
  const where = `content/posts/${file}`;
  const { data, body } = parseFrontMatter(fs.readFileSync(path.join(postsDir, file), 'utf8'));
  // `unpublished`, `unpublishedNote`, `unpublishedAt` (set by the admin app when it takes a post offline): checked on every post file
  const un = checkUnpublished(data, { file, categories: allCategories });
  for (const m of un.errors) fail(where, m);
  for (const m of un.warnings) warn(where, m);
  if (data.draft === true) {
    drafts++;
    if (un.notice) notices.push({ ...un.notice, file });
    continue;
  }
  if (NO_SAMPLES && data.sample === true) {
    skippedSamples++;
    continue;
  }
  // a past papers post whose exam year has neither a retyped paper nor a solution yet is left out (no empty page); it appears by itself when one is published
  if (String(data.app) === 'papers') {
    const k = /^necta-([a-z]+)-past-papers-(\d{4})/.exec(file);
    if (k && !papersYears[`${k[1]}-${k[2]}`]) { noPapers++; continue; }
  }
  const checked = checkPost(data, body, { file, categories: allCategories, seen, exists: (rel) => fs.existsSync(path.join(ROOT, rel)), now, papersYears, resultsDataset, config });
  for (const m of checked.errors) fail(where, m);
  for (const m of checked.warnings) warn(where, m);
  const { slug, cat, label, sectionSlugs, date, updated, imageFocus, app } = checked;

  const withIds = bodyFacts(body, /\.html$/i.test(file), localizeHtml);
  const { text, words } = withIds;
  let excerpt = excerptOf(data, text);
  if (!cat || !date) continue;
  const tags = tagsOf(data.tags);
  const size = imageSize(data.image ? String(data.image) : '');
  // the title, description and excerpt of a past papers post come from its papers and solutions (never stale): see yearPostMeta()
  let paperMeta = null;
  if (app && app.type === 'papers') { paperMeta = yearPostMeta(app.cat, app.year, app.dataset); excerpt = paperMeta.excerpt; }
  const post = {
    slug, file, app,
    title: String(data.title || ''),
    date, updated, category: cat, label, sections: sectionSlugs, excerpt,
    image: data.image ? String(data.image) : '',
    imageAlt: data.imageAlt ? String(data.imageAlt) : '',
    heroImage: data.heroImage ? String(data.heroImage) : '',
    heroImageAlt: data.heroImage && data.heroImageAlt ? String(data.heroImageAlt) : '',
    emailImage: data.emailImage ? String(data.emailImage) : '',
    emailImageAlt: data.emailImage && data.emailImageAlt ? String(data.emailImageAlt) : '',
    imageCredit: data.imageCredit ? String(data.imageCredit) : '',
    imageSource: /^https?:\/\//.test(String(data.imageSource || '')) ? String(data.imageSource) : '',
    imageW: size?.w, imageH: size?.h, imageFocus,
    author: data.author ? String(data.author) : config.author,
    featured: data.featured === true,
    tags,
    aliases: Array.isArray(data.aliases) ? data.aliases.map(String) : data.aliases ? [String(data.aliases)] : [],
    metaTitle: data.metaTitle ? String(data.metaTitle) : paperMeta ? paperMeta.title : '',
    metaDescription: data.metaDescription ? String(data.metaDescription) : paperMeta ? paperMeta.description : '',
    sample: data.sample === true,
    html: withIds.html, toc: withIds.toc, text, words,
    videos: [...body.matchAll(/^\s{0,3}::(video|youtube)\[([^\]]*)\]\(([^)\s]+)\)(?:\{([^}]*)\})?\s*$/gm)].map((m) => ({ kind: m[1], caption: m[2].trim(), src: m[3], poster: /(?:^|\s)poster=(\S+)/.exec(m[4] || '')?.[1] || '' })),
    readingMinutes: Math.max(1, Math.round(words / 200)),
    path: `/post/${cat.slug}/${label ? `${label.slug}/` : ''}${slug}/`,
  };
  if (!post.app) for (const m of lintPost(post)) warn(where, m);
  posts.push(post);
}
posts.sort((a, b) => b.date - a.date || a.title.localeCompare(b.title));

// Every category is shown. A category with no posts yet is marked `empty`: its page tells readers so, lists the latest
// articles instead, is kept out of search engines and the sitemap, and appears under "More" in the menu.
// Labels are shown too, whether or not they have posts yet.
const SHOW_EMPTY = config.showEmptyTopics !== false; // false = hide categories and labels until their first post
const categories = allCategories.map((c) => {
  const has = posts.some((p) => p.category.slug === c.slug);
  // every label is kept; `empty` marks the ones that have no post yet (their page says so, is noindex and stays out of the sitemap)
  return {
    ...c,
    empty: !has,
    labels: c.labels
      .map((l) => ({
        ...l,
        empty: !posts.some((p) => p.category.slug === c.slug && p.label?.slug === l.slug),
        // a section is real when it has an article or its own results portal; the portal is original, checked content, so a section with one is never "empty"
        sections: (l.sections || [])
          .map((s) => {
            const portal = portals[`${l.slug}/${s.slug}`] || null;
            return { ...s, portal, empty: !portal && !posts.some((p) => p.category.slug === c.slug && p.label?.slug === l.slug && p.sections.includes(s.slug)) };
          })
          .filter((s) => SHOW_EMPTY || !s.empty),
      }))
      .filter((l) => SHOW_EMPTY || !l.empty),
  };
}).filter((c) => SHOW_EMPTY || !c.empty);

// Under construction mode: site.config.json "maintenance" (and --maintenance=site|off); see scripts/lib/maintenance.mjs
const maintenance = maintenanceSetting(config.maintenance, { flag: MAINT_FLAG, posts, categories });
for (const [where, msg] of maintenance.errors) fail(where, msg);
// two notices at one address (two drafts with the same slug) cannot both be written
{
  const first = new Map();
  for (const n of notices) {
    if (first.has(n.path)) fail(`content/posts/${n.file}`, `the notice for ${n.path} is already written for content/posts/${first.get(n.path)}`);
    else first.set(n.path, n.file);
  }
}

/* ------------------------------------------------------------------ pages */
const pagesDir = path.join(ROOT, 'content/pages');
const pageFiles = fs.existsSync(pagesDir) ? fs.readdirSync(pagesDir).filter((f) => /\.(html|md)$/i.test(f)).sort() : [];
const pages = [];
for (const file of pageFiles) {
  const where = `content/pages/${file}`;
  const { data, body } = parseFrontMatter(fs.readFileSync(path.join(pagesDir, file), 'utf8'));
  const slug = String(data.slug || file.replace(/\.[^.]+$/, ''));
  if (!SLUG_RE.test(slug)) fail(where, `page slug "${slug}" is not valid`);
  if (RESERVED_TOP.has(slug)) fail(where, `page slug "${slug}" collides with a reserved folder`);
  if (slug === 'newsletter' && !NEWSLETTER_ON) continue; // the confirm / unsubscribe page exists only while the newsletter is on
  if (!data.title) fail(where, 'missing "title"');
  if (!data.description) warn(where, 'missing "description"');
  pages.push({
    slug,
    title: String(data.title || slug),
    heading: data.heading ? String(data.heading) : '',
    subtitle: data.subtitle ? String(data.subtitle) : '',
    description: String(data.description || data.title || ''),
    kind: data.kind ? String(data.kind) : 'legal',
    menu: data.menu === true,
    order: Number(data.order ?? 50),
    hero: data.hero ? String(data.hero) : '',
    updated: parseDate(data.updated, where, 'updated'),
    html: /\.md$/i.test(file) ? markdown(body) : body,
  });
}
pages.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
// The Privacy and Cookie Policies must say what the site really does: while the ads manager loads a network, their {{#ads}} part names it by
// itself (scripts/lib/render.mjs, staticPage). An edit of those pages that lost the part would make them untrue, so nothing is built then.
if (adsAnywhere(config.ads)) {
  for (const slug of ['privacy-policy', 'cookie-policy']) {
    const pg = pages.find((x) => x.slug === slug);
    if (!pg || !/\{\{#ads\}\}[\s\S]*\{\{ad-networks\}\}[\s\S]*\{\{\/ads\}\}/.test(pg.html)) fail(`content/pages/${slug}.html`, 'ads are on, and this page has lost its {{#ads}} part with {{ad-networks}}: put it back (CLAUDE.md, "Ads manager")');
  }
}
for (const a of authors) if (!a.name || !a.bio) fail('site.config.json', `each author needs "name" and "bio" (${a.name || '?'})`);
for (const p of posts) { const m = checkAuthor(p.author, config); if (m) warn(`content/posts/${p.file}`, m); }

if (errors.length) {
  console.error(`\n✖ ${errors.length} problem${errors.length > 1 ? 's' : ''} found. Nothing was built.\n`);
  for (const m of errors) console.error(`  • ${m}`);
  if (warnings.length) console.error(`\n  (${warnings.length} warning${warnings.length > 1 ? 's' : ''} not shown until errors are fixed)`);
  process.exit(1);
}

/* ------------------------------------------------------------------ build */
const hashFile = (f) => (fs.existsSync(path.join(ROOT, f)) ? crypto.createHash('sha1').update(fs.readFileSync(path.join(ROOT, f))).digest('hex').slice(0, 8) : '');
const versions = { 'css/style.css': hashFile('css/style.css'), 'css/results.css': hashFile('css/results.css'), 'js/results-app.js': hashFile('js/results-app.js'), 'js/results-codec.js': hashFile('js/results-codec.js'), 'js/motion.js': hashFile('js/motion.js'), 'js/site.js': hashFile('js/site.js'), 'js/engage.js': hashFile('js/engage.js'), 'js/manage.js': hashFile('js/manage.js'), 'js/listen.js': hashFile('js/listen.js'), 'js/pager.js': hashFile('js/pager.js'), 'js/subscribe.js': hashFile('js/subscribe.js'), 'js/turnstile.js': hashFile('js/turnstile.js'), 'js/status-theme.js': hashFile('js/status-theme.js'), 'js/newsletter.js': hashFile('js/newsletter.js'), 'js/notfound.js': hashFile('js/notfound.js'), 'js/notfound-posts.js': hashFile('js/notfound-posts.js'), 'js/reads.js': hashFile('js/reads.js'), 'js/stats.js': hashFile('js/stats.js'), 'js/hero-video.js': hashFile('js/hero-video.js'), 'css/maintenance.css': hashFile('css/maintenance.css'), 'js/maintenance.js': hashFile('js/maintenance.js'), 'css/ads.css': hashFile('css/ads.css'), 'js/ads.js': hashFile('js/ads.js'), 'js/ads-video.js': hashFile('js/ads-video.js') };
if (manifestChanged && !NO_WRITE) fs.writeFileSync(manifestFile, `${JSON.stringify(resultsManifest, null, 2)}\n`);
// Topic photographs: assets/img/topics/<name>-<width>.webp -> { name: [1280, 2560, 3840] }
const heroSets = {};
const topicsDir = path.join(ROOT, 'assets/img/topics');
if (fs.existsSync(topicsDir)) {
  for (const f of fs.readdirSync(topicsDir)) {
    const m = /^([a-z0-9-]+)-(\d+)\.webp$/.exec(f);
    if (m) (heroSets[m[1]] = heroSets[m[1]] || []).push(Number(m[2]));
  }
  for (const k of Object.keys(heroSets)) heroSets[k].sort((a, b) => a - b);
}

// Link-preview pictures (what WhatsApp, Facebook, X, LinkedIn, Telegram show): one JPEG per post, category and label, plus the home page.
const localCover = (...c) => (c.find((x) => x && !/^(https?:)?\/\//i.test(x) && !x.startsWith('data:')) || '').replace(/^\//, '');
const shareSpecs = [{ id: 'site', source: localCover(config.heroImage, config.logo), chip: config.heroBadge || '', focus: Number.isFinite(Number(config.shareFocus)) ? Number(config.shareFocus) : 22 }];
for (const c of categories) {
  shareSpecs.push({ id: `category-${c.slug}`, source: localCover(c.image, config.heroImage), chip: c.name });
  for (const l of c.labels) {
    shareSpecs.push({ id: `label-${c.slug}-${l.slug}`, source: localCover(l.image, c.image, config.heroImage), chip: l.name });
    for (const s of l.sections) shareSpecs.push({ id: `label-${c.slug}-${l.slug}-${s.slug}`, source: localCover(s.image, l.image, c.image, config.heroImage), chip: s.short || s.name });
  }
}
for (const p of posts) shareSpecs.push({ id: `post-${p.slug}`, source: localCover(p.image, p.category.image, config.heroImage), chip: p.category.name, focus: p.imageFocus });
const share = makeShareCards(shareSpecs.filter((s) => s.source), { root: ROOT, host: new URL(config.siteUrl).host, dryRun: NO_WRITE });
for (const m of share.warnings) warn('share pictures', m);

// Email pictures (the welcome and new-article emails): post-, thumb- and video-<slug>.jpg and logo.png in assets/email/, see
// scripts/lib/email-images.mjs. A post with a video gets a video- picture drawn from its own poster or cover, never a video frame;
// emailImage: in the front matter replaces the cover in email (see emailSpec).
const emailSpecs = posts.map((p) => emailSpec({ slug: p.slug, image: p.image, emailImage: p.emailImage, focus: p.imageFocus, videos: p.videos, categoryImage: p.category.image, heroImage: config.heroImage }));
const email = makeEmailImages(emailSpecs, { root: ROOT, dryRun: NO_WRITE });
for (const m of email.warnings) warn('email pictures', m);

// Questions readers asked that the team answered, saved by `node scripts/qa-sync.mjs` so search engines can read them in the page
let qa = {};
try { qa = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/qa.json'), 'utf8')).posts || {}; } catch { /* none saved yet */ }
// The order of the Popular page: the articles readers open most, saved by `node scripts/popular-sync.mjs` (only the order, never the numbers)
let popularRanked = [];
try { popularRanked = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/popular.json'), 'utf8')).ranked || []; } catch { /* none saved yet: editor's picks first */ }
const resultsLastmod = Object.values(resultsManifest).map((x) => x.verified).filter(Boolean).sort().pop() || '';
const paperPages = buildPaperPages({ years: papersYears });
const R = createRenderer({ paperPages, papersSearch: Object.keys(papersYears).length > 0, resultsLastmod, config, categories, posts, pages, authors, versions, heroSets, shareCards: share.cards, emailImages: email.images, qa, popularRanked });

const out = new Map();
const emit = (relPath, content) => out.set(relPath, content);
const pageFile = (urlPath) => (urlPath === '/' ? 'index.html' : `${urlPath.replace(/^\//, '')}index.html`);
const chunk = (arr, n) => {
  const r = [];
  for (let i = 0; i < arr.length; i += n) r.push(arr.slice(i, i + n));
  return r.length ? r : [[]];
};
const per = Number(config.postsPerPage) || 15;

emit('index.html', R.home());
emit('404.html', R.notFound());
emit('results-shell.html', R.resultsShell());
emit(pageFile('/category/'), R.categoriesIndex());
emit(pageFile('/label/'), R.labelsIndex());
emit(pageFile('/tag/'), R.tagsIndex());
emit(pageFile('/search/'), R.searchPage());

const dirPages = chunk(posts, per);
dirPages.forEach((list, i) => emit(pageFile(i === 0 ? '/post/' : `/post/page/${i + 1}/`), R.postsDirectory(i + 1, dirPages.length, list, posts.length)));

const popularAll = R.popularList();
const popularPages = chunk(popularAll, per);
popularPages.forEach((list, i) => emit(pageFile(i === 0 ? '/popular/' : `/popular/page/${i + 1}/`), R.popular(i + 1, popularPages.length, list, popularAll.length)));

for (const c of categories) {
  const inCat = posts.filter((p) => p.category.slug === c.slug);
  const cp = chunk(inCat, per);
  cp.forEach((list, i) => emit(pageFile(i === 0 ? `/category/${c.slug}/` : `/category/${c.slug}/page/${i + 1}/`), R.category(c, null, i + 1, cp.length, list, inCat.length)));
  if (!cp.length) emit(pageFile(`/category/${c.slug}/`), R.category(c, null, 1, 1, [], 0));
  for (const l of c.labels) {
    const inLabel = inCat.filter((p) => p.label?.slug === l.slug);
    const lp = chunk(inLabel, per);
    lp.forEach((list, i) => emit(pageFile(i === 0 ? `/category/${c.slug}/${l.slug}/` : `/category/${c.slug}/${l.slug}/page/${i + 1}/`), R.category(c, l, i + 1, lp.length, list, inLabel.length)));
    // the sections under a label (sub-menu under the hero): /category/<cat>/<label>/<section>/ and its page 2, 3...
    for (const s of l.sections) {
      const inSection = inLabel.filter((p) => p.sections.includes(s.slug));
      const sp = chunk(inSection, per);
      sp.forEach((list, i) => emit(pageFile(i === 0 ? `/category/${c.slug}/${l.slug}/${s.slug}/` : `/category/${c.slug}/${l.slug}/${s.slug}/page/${i + 1}/`), R.category(c, l, i + 1, sp.length, list, inSection.length, s)));
    }
  }
}
posts.forEach((p, i) => {
  emit(pageFile(p.path), R.post(p, i));
  // posts inside a label are also reachable at /post/<category>/<slug>/ (the old site used both forms)
  if (p.label) emit(pageFile(`/post/${p.category.slug}/${p.slug}/`), R.aliasStub(`/post/${p.category.slug}/${p.slug}/`, p.path, p.title, p));
  // old addresses (after a slug change) keep working
  for (const a of p.aliases) {
    if (!SLUG_RE.test(a)) continue;
    emit(pageFile(`/post/${p.category.slug}/${a}/`), R.aliasStub(`/post/${p.category.slug}/${a}/`, p.path, p.title, p));
    if (p.label) emit(pageFile(`/post/${p.category.slug}/${p.label.slug}/${a}/`), R.aliasStub(`/post/${p.category.slug}/${p.label.slug}/${a}/`, p.path, p.title, p));
  }
});
// An article taken offline for a while (draft + `unpublished: updating | review`): one notice page at its normal address. Never over a real page
// or a redirect stub (a live post, an alias or another notice already holds the address); the post stays out of every list, sitemap and index.
let noticesWritten = 0;
for (const n of notices) {
  if (out.has(pageFile(n.path))) { warn(`content/posts/${n.file}`, `unpublished notice not written: ${n.path} is already used by a published page or a redirect`); continue; }
  emit(pageFile(n.path), R.unpublishedNotice({ path: n.path, state: n.state, note: n.note, at: n.at }));
  noticesWritten++;
}
// /past-papers/<exam>/<subject>/ (hub) and /past-papers/<exam>/<subject>/<year>/ (the page a QR code opens); /past-papers/ and /past-papers/<exam>/ move to the label and section pages
{
  const hubOf = new Map(paperPages.hubs.map((h) => [`${h.exam}/${h.slug}`, h]));
  for (const hub of paperPages.hubs) emit(pageFile(hub.path), R.papersSubjectHubPage(hub, paperPages.hubs.filter((h) => h.exam === hub.exam && h.slug !== hub.slug)));
  for (const pg of paperPages.pages) emit(pageFile(pg.path), R.papersSubjectYearPage(pg, hubOf.get(`${pg.exam}/${pg.slug}`), paperPages.byExamYear.get(`${pg.exam}-${pg.year}`) || []));
  const anyPost = posts.find((x) => x.app && x.app.type === 'papers');
  if (anyPost) {
    const lab = `/category/${anyPost.category.slug}/${anyPost.label.slug}/`;
    emit(pageFile('/past-papers/'), R.aliasStub('/past-papers/', lab, 'Examination Past Papers'));
    for (const exam of new Set(paperPages.hubs.map((h) => h.exam))) emit(pageFile(`/past-papers/${exam}/`), R.aliasStub(`/past-papers/${exam}/`, `${lab}${PAPER_SECTION(exam)}/`, `NECTA ${PAPER_EXAMS[exam].abbr} Past Papers`));
  }
}
for (const pg of pages) emit(pageFile(`/${pg.slug}/`), R.staticPage(pg));
for (const t of R.tagTopics) {
  const tp = chunk(t.list, per);
  tp.forEach((list, i) => emit(pageFile(i === 0 ? `/tag/${t.slug}/` : `/tag/${t.slug}/page/${i + 1}/`), R.tagPage(t, list, i + 1, tp.length, t.list.length)));
}
emit(pageFile('/author/'), R.authorsIndex());
for (const a of authors) {
  const mine = posts.filter((p) => p.author === a.name);
  const ap = chunk(mine, per);
  ap.forEach((list, i) => emit(pageFile(i === 0 ? `/author/${a.slug}/` : `/author/${a.slug}/page/${i + 1}/`), R.authorPage(a, list, i + 1, ap.length, mine.length)));
}

for (const [name, content] of R.sitemaps()) emit(name, content);
for (const [urlPath, html] of R.sitemapHtml()) emit(pageFile(urlPath), html);
emit('sitemap.xsl', fs.readFileSync(path.join(ROOT, 'scripts/tools/sitemap.xsl'), 'utf8'));
emit('feed.xml', R.feed());
emit('feed.css', fs.readFileSync(path.join(ROOT, 'scripts/tools/feed.css'), 'utf8').replace(/\{\{name\}\}/g, config.name).replace(/\{\{rss-page\}\}/g, R.helpers.abs('/rss/')));
emit(pageFile('/rss/'), R.rssPage());
emit('robots.txt', R.robots());
if (config.blockAiCrawlers) emit('license.xml', licenseXml({ abs: R.helpers.abs, answers: config.aiAnswers }));
emit('manifest.json', R.manifest());
emit('data/search.json', R.searchIndex());
// every post file (drafts and app posts too): git blob id, aliases and pictures, for the admin CMS (scripts/lib/post-index.mjs)
emit('data/post-index.json', postIndexJson(postFiles.map((file) => {
  const bytes = fs.readFileSync(path.join(postsDir, file));
  const b = crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  const { data, body } = parseFrontMatter(bytes.toString('utf8'));
  return [file.replace(/\.[^.]+$/, ''), { b, ...postRefs(data, body) }];
})));
emit('data/tags.json', JSON.stringify(R.tagsJson()));
// what js/stats.js reads before counting: the sample rate (0 = off) and the consent mode; tiny, so a browser may cache it (Pages: 10 minutes)
emit('data/stats.json', JSON.stringify({ rate: STATS.rate, consent: STATS.consent }));
if (Object.keys(papersYears).length) emit('data/papers-index.json', JSON.stringify(buildPapersIndex(papersManifest, PAPER_ORDER, Object.fromEntries(Object.entries(PAPER_EXAMS).map(([id, x]) => [id, x.who])), Object.fromEntries(Object.entries(PAPER_EXAMS).filter(([, x]) => x.group).map(([id, x]) => [id, x.group])), PAPER_GROUPS)));
// how many solutions each exam year has and where they are listed: the newsletter Worker builds the one solutions email from the live file
if (Object.keys(papersYears).length) emit('data/solutions.json', JSON.stringify(solutionsIndex({ years: papersYears }, (exam, year) => posts.find((x) => x.app?.type === 'papers' && x.app.exam === `${exam}-${year}`)?.path || '')));

// Under construction: the last pass over everything built (scripts/lib/maintenance.mjs). Every public page, or only the pages named, is replaced
// by the under-construction page at the same address; legal pages, /manage/, /newsletter/, redirect stubs and every non-HTML file stay as built.
const cover = coverOutput(out, maintenance, {
  posts,
  contactMailto: config.contact.general || '',
  render: (o) => R.maintenancePage({ ...o, title: maintenance.title, message: maintenance.message, eta: maintenance.eta }),
});

if (CHECK_ONLY) {
  report(0, 0);
  console.log('\n(--check: nothing written)');
  process.exit(0);
}

/* ------------------------------------------------------- write + cleanup */
const MANIFEST = '.build-manifest.json';
// --out=<folder>: write there, leave the project and its manifest alone
const WRITE_TO = OUT_DIR || ROOT;
const inRoot = (p) => {
  const abs = path.resolve(WRITE_TO, p);
  return abs.startsWith(WRITE_TO + path.sep) ? abs : null;
};
let written = 0;
for (const [relPath, content] of out) {
  const abs = inRoot(relPath);
  if (!abs) throw new Error(`refusing to write outside the project: ${relPath}`);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  if (!fs.existsSync(abs) || fs.readFileSync(abs, 'utf8') !== content) {
    fs.writeFileSync(abs, content);
    written++;
  }
}

let removed = 0;
const manifestPath = path.join(ROOT, MANIFEST);
if (!OUT_DIR && fs.existsSync(manifestPath)) {
  let previous = [];
  try {
    previous = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).files || [];
  } catch {}
  for (const relPath of previous) {
    if (out.has(relPath)) continue;
    const abs = inRoot(relPath);
    if (abs && fs.existsSync(abs)) {
      fs.rmSync(abs);
      removed++;
      for (let dir = path.dirname(abs); dir !== ROOT && fs.existsSync(dir) && fs.readdirSync(dir).length === 0; dir = path.dirname(dir)) fs.rmdirSync(dir);
    }
  }
}
if (!OUT_DIR) fs.writeFileSync(manifestPath, JSON.stringify({ note: 'Files generated by scripts/build.mjs. Do not edit by hand.', files: [...out.keys()].sort() }, null, 1) + '\n');

report(written, removed);

function report(w, r) {
  for (const m of warnings) console.warn(`  ! ${m}`);
  const sampleCount = posts.filter((p) => p.sample).length;
  console.log(
    `\n✔ ${posts.length} post${posts.length === 1 ? '' : 's'}${sampleCount ? ` (${sampleCount} sample)` : ''}, ${categories.length} categories shown, ${pages.length} pages → ${out.size} files` +
      `${CHECK_ONLY ? '' : ` (${w} written, ${r} removed)`}` +
      `${drafts ? ` · ${drafts} draft${drafts > 1 ? 's' : ''} skipped${noticesWritten ? ` (${noticesWritten} with a notice page)` : ''}` : ''}${noPapers ? ` · ${noPapers} past-papers post${noPapers > 1 ? 's' : ''} left out (no paper or solution yet)` : ''}${skippedSamples ? ` · ${skippedSamples} sample${skippedSamples > 1 ? 's' : ''} left out` : ''}` +
      `${maintenance.enabled ? `\n  ⚠ UNDER CONSTRUCTION is ON (${maintenance.scope === 'site' ? 'every page' : `${maintenance.pages.length} entr${maintenance.pages.length === 1 ? 'y' : 'ies'}`}): ${cover.covered} page${cover.covered === 1 ? '' : 's'} show the under-construction page, ${cover.kept} left as built (legal pages, /manage/, /newsletter/, redirects)${MAINT_FLAG ? ` [--maintenance=${MAINT_FLAG}]` : ''}` : MAINT_FLAG === 'off' ? '\n  (--maintenance=off: the site is shown as normal)' : ''}` +
      `${OUT_DIR ? `\n  (--out: written to ${OUT_DIR}; the project was not touched)` : ''}` +
      `${config.commentsApi ? '' : '\n  (comments and reactions are OFF: set "commentsApi" in site.config.json once the Worker is deployed)'}`,
  );
}
