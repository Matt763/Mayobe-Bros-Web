// Under construction mode, the notice for an unpublished article, and the crew that is drawn on both.
// Pure functions (data in, text out), no dependencies beyond the markdown escaper. See docs/under-construction.md.
//
//   1. maintenanceSetting()   reads and checks site.config.json "maintenance" (and the --maintenance=site|off flag)
//   2. coverOutput()          the build's last pass: puts the under-construction page over the pages the setting names
//   3. checkUnpublished()     front matter `unpublished`, `unpublishedNote`, `unpublishedAt` of a draft
//   4. maintenanceBodyHtml(), noticeBodyHtml()   the markup of the two pages (the head, policy and footer come from render.mjs)
//   5. the scene: sceneHtml() (3D stage, crane, wall, three builders) and crewMiniHtml() (the small version on the notice page)
//   6. timelineCss()          the 16 second story as CSS keyframes; css/maintenance.css holds it between two markers, and
//                             `node scripts/lib/maintenance.mjs --write-css` rewrites that block (a test fails when it is stale)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeHtml as e } from './markdown.mjs';

/* ====================================================================================== 1. the setting */
/** Fixed addresses a "pages" entry may name. */
export const MAINTENANCE_FIXED = ['/', '/about/', '/contact/', '/advertise/', '/popular/', '/rss/', '/search/'];
/** Page folders that always stay normal, so an email link (unsubscribe, comment manage) and the legal pages keep working. */
export const KEEP_NORMAL = ['manage', 'newsletter', 'privacy-policy', 'terms-of-service', 'cookie-policy', 'comment-policy', 'ai-use-terms'];
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WHERE = 'site.config.json';

/** The file a public address is written to (the same rule as pageFile() in scripts/build.mjs). */
export const pageFileOf = (urlPath) => (urlPath === '/' ? 'index.html' : `${urlPath.replace(/^\//, '')}index.html`);
/** The address a built page answers at. */
export function pagePathOf(file) {
  if (file === 'index.html') return '/';
  if (file === '404.html') return '/404.html';
  return `/${file.replace(/index\.html$/, '')}`;
}

/** Reads one "pages" entry; null when it is not a form the setting knows. */
export function parseEntry(entry) {
  if (typeof entry !== 'string') return null;
  let m;
  if ((m = /^post:(.+)$/.exec(entry))) return SLUG.test(m[1]) ? { kind: 'post', slug: m[1] } : null;
  if (MAINTENANCE_FIXED.includes(entry)) return { kind: 'page', path: entry };
  if (entry === '/post/*') return { kind: 'listing' };
  if ((m = /^\/category\/([a-z0-9]+(?:-[a-z0-9]+)*)\/\*$/.exec(entry))) return { kind: 'category', slug: m[1] };
  return null;
}

/**
 * Checks the "maintenance" key. `flag` is the --maintenance= command line value ('' | 'site' | 'off' | other); `ctx` = { posts (published), categories }.
 * Returns { enabled, scope, pages, title, message, eta, errors: [[where, message]] }. Errors name the entry.
 */
export function maintenanceSetting(raw, { flag = '', posts = [], categories = [] } = {}) {
  const errors = [];
  const bad = (m) => errors.push([`${WHERE} maintenance`, m]);
  const m = raw === undefined || raw === null ? {} : raw;
  if (typeof m !== 'object' || Array.isArray(m)) {
    bad('must be an object: { "enabled": false, "scope": "site", "pages": [], "title": "...", "message": "...", "eta": "" }');
    return { enabled: false, scope: 'site', pages: [], title: '', message: '', eta: '', errors };
  }
  for (const k of Object.keys(m)) if (!['enabled', 'scope', 'pages', 'title', 'message', 'eta'].includes(k)) bad(`unknown key "${k}" (known: enabled, scope, pages, title, message, eta)`);
  if (m.enabled !== undefined && typeof m.enabled !== 'boolean') bad(`"enabled" must be true or false (found ${JSON.stringify(m.enabled)}); any other value would be read as off`);
  const scope = m.scope === undefined ? 'site' : m.scope;
  if (scope !== 'site' && scope !== 'pages') bad(`"scope" must be "site" (every page) or "pages" (only the pages listed in "pages"), not ${JSON.stringify(m.scope)}`);
  const pages = m.pages === undefined ? [] : m.pages;
  if (!Array.isArray(pages)) bad('"pages" must be a list of strings');
  const text = (k, max, fallback) => {
    const v = m[k] === undefined ? fallback : m[k];
    if (typeof v !== 'string') { bad(`"${k}" must be text`); return fallback; }
    const t = v.replace(/\s+/g, ' ').trim();
    if (t.length > max) bad(`"${k}" is ${t.length} characters; at most ${max}`);
    return t;
  };
  const title = text('title', 90, 'We are making the site better');
  const message = text('message', 300, 'The site is being updated. It will be back in a few minutes.');
  const eta = text('eta', 80, '');
  if (!title) bad('"title" cannot be empty');
  if (!message) bad('"message" cannot be empty');

  const f = String(flag || '');
  if (f && f !== 'site' && f !== 'off') errors.push(['--maintenance', `"${f}" is not known: use --maintenance=site (cover every page for this build) or --maintenance=off`]);
  const enabled = f === 'site' ? true : f === 'off' ? false : m.enabled === true;
  const useScope = f === 'site' ? 'site' : scope;

  const entries = Array.isArray(pages) ? pages : [];
  // the shape of every entry is always checked; whether the post or category exists only matters while the pages are covered
  const wanted = enabled && useScope === 'pages';
  const slugs = new Set(posts.map((p) => p.slug));
  const cats = new Set(categories.map((c) => c.slug));
  const seen = new Set();
  for (const raw1 of entries) {
    const p = parseEntry(raw1);
    if (!p) { bad(`pages entry ${JSON.stringify(raw1)} is not known. Use "post:<slug>", one of ${MAINTENANCE_FIXED.map((x) => `"${x}"`).join(', ')}, "/post/*" or "/category/<slug>/*"`); continue; }
    if (seen.has(raw1)) bad(`pages entry ${JSON.stringify(raw1)} is listed twice`);
    seen.add(raw1);
    if (wanted && p.kind === 'post' && !slugs.has(p.slug)) bad(`pages entry "${raw1}": no published post has the slug "${p.slug}"`);
    if (wanted && p.kind === 'category' && !cats.has(p.slug)) bad(`pages entry "${raw1}": there is no category "${p.slug}" (known: ${[...cats].join(', ')})`);
  }
  if (wanted && !entries.length) bad('scope is "pages" but "pages" is empty, so nothing would be covered');
  return { enabled, scope: useScope, pages: entries, title, message, eta, errors };
}

/** True for a built file that is a page a visitor can open (not data, feeds, sitemaps, scripts or the results shell). */
export function isPublicHtml(file) {
  if (file === 'results-shell.html') return false;
  return file === '404.html' || file === 'index.html' || file.endsWith('/index.html');
}
/** The redirect stubs of aliasStub(): an instant meta refresh. They stay as they are. */
export const isRedirectStub = (html) => /<meta http-equiv="refresh" content="0;/.test(String(html).slice(0, 4000));
/** True for the folders listed in KEEP_NORMAL. */
export function staysNormal(file) {
  const top = file.split('/')[0];
  return KEEP_NORMAL.includes(top);
}

/** Which built files a "pages" entry covers, as a test on the file name. */
function entryTest(entry, posts) {
  const p = parseEntry(entry);
  if (!p) return () => false;
  if (p.kind === 'post') {
    const post = posts.find((x) => x.slug === p.slug);
    const f = post ? pageFileOf(post.path) : '';
    return (file) => file === f;
  }
  if (p.kind === 'page') { const f = pageFileOf(p.path); return (file) => file === f; }
  if (p.kind === 'listing') return (file) => file === 'post/index.html' || /^post\/page\/\d+\/index\.html$/.test(file);
  return (file) => file.startsWith(`category/${p.slug}/`) && file.endsWith('index.html');
}

/**
 * The build's last pass. Replaces, inside the `out` map (file name -> text), the public pages the setting covers with the under-construction
 * page for their own address. `render({ path, contactHref, is404 })` returns the page. Returns { covered, kept, files }.
 * Everything that is not an HTML page, the results shell, redirect stubs and the pages in KEEP_NORMAL are never touched.
 */
export function coverOutput(out, setting, { posts = [], render, contactMailto = '' }) {
  if (!setting.enabled) return { covered: 0, kept: 0, files: [] };
  const tests = setting.scope === 'pages' ? setting.pages.map((x) => entryTest(x, posts)) : null;
  const files = [];
  let kept = 0;
  for (const [file, html] of out) {
    if (!isPublicHtml(file)) continue;
    if (staysNormal(file) || isRedirectStub(html)) { kept++; continue; }
    if (tests && !tests.some((t) => t(file))) continue;
    files.push(file);
  }
  const contactCovered = files.includes('contact/index.html');
  for (const file of files) {
    out.set(file, render({ path: pagePathOf(file), contactHref: contactCovered ? contactMailto : '/contact/', is404: file === '404.html' }));
  }
  return { covered: files.length, kept, files };
}

/* ====================================================================================== 3. unpublished articles */
export const UNPUBLISHED_STATES = ['updating', 'review', 'removed'];
export const NOTE_MAX = 140;

/**
 * Checks the three front matter keys of a post and, for a draft with `unpublished: updating | review`, works out the notice to write.
 * data = the front matter, ctx = { file, categories }. Returns { errors, warnings, notice } where notice is
 * { path, state, note, at } or null (a published post, `removed`, no key, or no known category: nothing is written and the address answers 404).
 * The address is the one a published post gets: /post/<category>[/<label>]/<slug>/.
 */
export function checkUnpublished(data, { file, categories }) {
  const errors = [];
  const warnings = [];
  const has = ['unpublished', 'unpublishedNote', 'unpublishedAt'].some((k) => data[k] !== undefined);
  if (!has) return { errors, warnings, notice: null };
  const state = data.unpublished;
  if (state !== undefined && !UNPUBLISHED_STATES.includes(state)) errors.push(`"unpublished: ${JSON.stringify(state)}" must be one of ${UNPUBLISHED_STATES.join(', ')}`);
  let note = '';
  if (data.unpublishedNote !== undefined) {
    if (typeof data.unpublishedNote !== 'string') errors.push('"unpublishedNote" must be one short sentence of text');
    else {
      note = data.unpublishedNote.replace(/\s+/g, ' ').trim();
      if (note.length > NOTE_MAX) errors.push(`"unpublishedNote" is ${note.length} characters; at most ${NOTE_MAX} (it is shown to every visitor)`);
    }
  }
  let at = '';
  if (data.unpublishedAt !== undefined) {
    const s = String(data.unpublishedAt).trim();
    const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null;
    if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) errors.push(`"unpublishedAt: ${s}" is not a valid date (use YYYY-MM-DD)`);
    else at = s;
  }
  if (data.draft !== true) {
    warnings.push('has unpublished keys but is not a draft (draft: true is missing); the keys are ignored and the post is published');
    return { errors, warnings, notice: null };
  }
  if (errors.length || (state !== 'updating' && state !== 'review')) return { errors, warnings, notice: null };
  const slug = String(data.slug || file.replace(/\.[^.]+$/, ''));
  const cat = categories.find((c) => c.slug === data.category) || null;
  if (!cat || !SLUG.test(slug)) {
    warnings.push('unpublished notice not written: the post needs a known category and a valid slug (the address answers 404)');
    return { errors, warnings, notice: null };
  }
  const label = data.label ? (cat.labels || []).find((l) => l.slug === data.label) || null : null;
  if (data.label && !label) {
    warnings.push(`unpublished notice not written: unknown label "${data.label}" in category "${cat.slug}" (the address answers 404)`);
    return { errors, warnings, notice: null };
  }
  return { errors, warnings, notice: { path: `/post/${cat.slug}/${label ? `${label.slug}/` : ''}${slug}/`, state, note, at } };
}

/* ====================================================================================== 5. the scene (geometry) */
// Scene units: the stage is 1000 wide and 540 tall; 1 unit = 0.1cqw (the stage is a size container), so everything scales with the stage.
const PERSP = 1100; // perspective distance, in units (110cqw)
const W = 1000, H = 540, HZ = 270; // HZ: the horizon, also the perspective origin's height
const TILT = 66; // degrees the ground plane lies back
const GH = 440; // ground plane height (local units)
const RAD = (TILT * Math.PI) / 180;
const S = Math.sin(RAD), C = Math.cos(RAD);
const vForY = (Y) => ((Y - HZ) * PERSP) / (C * PERSP + (Y - HZ) * S); // ground-local depth that appears at screen height Y
const sAtV = (v) => PERSP / (PERSP - v * S); // horizontal scale of the ground at depth v
const zAtY = (Y) => vForY(Y) * S; // height above the viewer's plane of the ground at screen height Y
const dYdV = (v) => (((HZ + (v + 0.5) * C * PERSP / (PERSP - (v + 0.5) * S)) - (HZ + (v - 0.5) * C * PERSP / (PERSP - (v - 0.5) * S))));
const r1 = (n) => Math.round(n * 10) / 10;
const cq = (n) => `${r1(n / 10)}cqw`; // units -> CSS length

/** A point on the ground in the ground svg's own coordinates (viewBox 0 0 1400 GH, centre 700). */
const gpt = (X, Y) => { const v = vForY(Y); return { u: r1(700 + (X - 500) / sAtV(v)), v: r1(v) }; };
/** A soft shadow on the ground under something standing at screen point (X, Y), `rx` and `ry` as they look on screen. */
function gShadow(X, Y, rx, ry, cls = 'mt-shd') {
  const { u, v } = gpt(X, Y);
  return `<ellipse class="${cls}" cx="${u}" cy="${v}" rx="${r1(rx / sAtV(v))}" ry="${r1(ry / dYdV(v))}"/>`;
}

// where things are (screen units)
export const G = {
  loop: 16,
  pile: { cx: 812, base: 470 }, // the stack of blocks under the crane's start position
  slots: [ // the wall: [box left, box top] of an 80 x 58 block; rows of 3, 2, 1 (a block's front face is 64 wide, 42 tall)
    { x: 430, top: 412, c: 'b' }, { x: 498, top: 412, c: 'y' }, { x: 566, top: 412, c: 'g' },
    { x: 464, top: 370, c: 'y' }, { x: 532, top: 370, c: 'b' },
    { x: 498, top: 328, c: 'g' },
  ],
  jibY: 66,
  chars: { bolt: { cx: 128, feet: 505 }, tuck: { cx: 336, feet: 482 }, dot: { cx: 712, feet: 478 } },
  cycle: 2.2, start: 0.5, // each delivery takes 2.2 s; the first begins 0.5 s into the loop
  fadeFrom: 14.3, fadeTo: 15.1,
};
const CHAR_BOX = { w: 140, h: 190, feet: 184 };
const CARRY_L = 150, REST_L = 70;
const SIGN_DX = -16; // the progress sign stands this far left of where it is drawn (clear of Tuck's hat)

/* ---------------------------------------------------------------------------- 5a. shared drawing parts */
const grad = (id, stops, extra = '') => `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"${extra}>${stops.map(([o, c, a]) => `<stop offset="${o}" stop-color="${c}"${a !== undefined ? ` stop-opacity="${a}"` : ''}/>`).join('')}</linearGradient>`;
const radial = (id, stops, extra = '') => `<radialGradient id="${id}"${extra}>${stops.map(([o, c, a]) => `<stop offset="${o}" stop-color="${c}"${a !== undefined ? ` stop-opacity="${a}"` : ''}/>`).join('')}</radialGradient>`;

const BLOCKS = { b: ['#6f95ff', '#2f58d8', '#a9c0ff', '#1d3a9e'], y: ['#fbe7b0', '#dcb35a', '#fff3cf', '#b98f3a'], g: ['#8bdc9a', '#3f9b4d', '#c4f0cc', '#2a7a39'] }; // front top, front bottom, top face, side face

/** Gradients and symbols the pictures share; sits once in the page, zero size. */
export function defsHtml() {
  const blocks = Object.entries(BLOCKS).map(([k, [f1, f2, top, side]]) => `${grad(`mt-bg-${k}`, [[0, f1], [1, f2]])}<symbol id="mt-blk-${k}" viewBox="0 0 80 58"><path d="M64 16 80 2v42L64 58Z" fill="${side}"/><path d="M0 16 16 2h64L64 16Z" fill="${top}"/><rect y="16" width="64" height="42" rx="3.5" fill="url(#mt-bg-${k})"/><path d="M3 19.5h58" stroke="#fff" stroke-opacity=".5" stroke-width="2.4" stroke-linecap="round"/><path d="M3 37.5h58M31 37.5v17" stroke="#000" stroke-opacity=".13" stroke-width="1.6"/></symbol>`).join('');
  return `<svg class="mt-defs" width="0" height="0" focusable="false" aria-hidden="true"><defs>
${grad('mt-gb', [[0, '#7099ff'], [0.45, '#3562e1'], [1, '#1c3aa6']])}${grad('mt-gg', [[0, '#97e5a6'], [0.45, '#49b25b'], [1, '#2a7a39']])}${grad('mt-gy', [[0, '#fff3d2'], [0.45, '#f1d9a2'], [1, '#cfa356']])}
${grad('mt-hy', [[0, '#fff0b8'], [0.5, '#f4c752'], [1, '#c9952a']])}${grad('mt-hw', [[0, '#ffffff'], [0.55, '#e9eefb'], [1, '#b3c0e2']])}${grad('mt-hn', [[0, '#5874e6'], [0.5, '#1e3a9e'], [1, '#0e2170']])}
${grad('mt-ab', [[0, '#3a63df'], [1, '#1a3a9c']])}${grad('mt-ag', [[0, '#55bd66'], [1, '#2a7a39']])}${grad('mt-ay', [[0, '#ecc982'], [1, '#c9a050']])}
${grad('mt-gl', [[0, '#ffffff'], [1, '#c4cfea']])}${grad('mt-bt', [[0, '#34458f'], [1, '#0d1535']])}${grad('mt-st', [[0, '#e9eef9'], [0.5, '#a9b6d2'], [1, '#6a7a9f']])}${grad('mt-wd', [[0, '#d9a766'], [1, '#9c6a33']])}
${grad('mt-ao', [[0.45, '#050a3c', 0], [1, '#050a3c', 0.34]])}${grad('mt-rim', [[0, '#fff', 0], [1, '#fff', 0.6]], ' x1="0" y1="1" x2="1" y2="0"')}
${radial('mt-gloss', [[0, '#fff', 0.62], [1, '#fff', 0]])}${radial('mt-eye', [[0, '#ffffff'], [0.7, '#f3f6ff'], [1, '#d5deff']])}${radial('mt-pupil', [[0, '#34459a'], [1, '#080e33']], ' cx="0.45" cy="0.4" r="0.65"')}
${radial('mt-glow', [[0, '#fff6d6', 1], [0.35, '#ffd470', 0.75], [1, '#ffb23c', 0]])}${radial('mt-shdg', [[0, '#02041a', 0.5], [0.55, '#02041a', 0.24], [1, '#02041a', 0]])}
${blocks}
</defs></svg>`;
}

/**
 * One builder (the same drawing for the scene and for the notice page). `o`:
 *  id, body/arm/hat gradient ids, lid (the colour of the eyelids), look [dx, dy], mouth (svg), stripe, tool (svg inside the right arm group), badge.
 * The box is 140 x 190; the feet stand at y = 184. Every part that moves is its own group with a class the timeline animates:
 * .mt-breathe (everything), .mt-head (hat and face), .mt-lid (blink), .mt-arm (the working arm).
 */
function crewChar(o) {
  const id = o.id;
  const eyes = [52, 88].map((cx) => `<ellipse cx="${cx}" cy="100" rx="15" ry="17" fill="url(#mt-eye)"/><circle cx="${cx + o.look[0]}" cy="${100 + o.look[1]}" r="8.6" fill="url(#mt-pupil)"/><circle cx="${r1(cx + o.look[0] - 2.8)}" cy="${r1(100 + o.look[1] - 3.2)}" r="3" fill="#fff"/><circle cx="${r1(cx + o.look[0] + 3)}" cy="${r1(100 + o.look[1] + 3.4)}" r="1.4" fill="#fff" fill-opacity=".75"/>`).join('');
  const lids = [52, 88].map((cx) => `<ellipse class="mt-lid" cx="${cx}" cy="100" rx="16" ry="18" fill="${o.lid}"/>`).join('');
  const leftArm = o.leftArm ?? `<rect x="3" y="94" width="21" height="50" rx="10.5" fill="url(#${o.arm})"/><circle cx="13.5" cy="148" r="11.5" fill="url(#mt-gl)"/>`;
  return `<g class="mt-breathe">
<g class="mt-legs"><rect x="33" y="165" width="33" height="19" rx="9.5" fill="url(#mt-bt)"/><rect x="74" y="165" width="33" height="19" rx="9.5" fill="url(#mt-bt)"/><path d="M38 169h22M79 169h22" stroke="#fff" stroke-opacity=".28" stroke-width="2.4" stroke-linecap="round"/></g>
${leftArm}
<clipPath id="mt-cp-${id}"><rect x="20" y="58" width="100" height="114" rx="42"/></clipPath>
<rect x="20" y="58" width="100" height="114" rx="42" fill="url(#${o.body})"/>
<g clip-path="url(#mt-cp-${id})"><rect x="14" y="138" width="112" height="6" fill="${o.stripe}"/><rect x="14" y="149" width="112" height="6" fill="${o.stripe}"/><rect x="14" y="138" width="112" height="1.6" fill="#fff" fill-opacity=".55"/><rect x="14" y="149" width="112" height="1.6" fill="#fff" fill-opacity=".55"/><rect x="20" y="58" width="100" height="114" fill="url(#mt-ao)"/></g>
<rect x="21.5" y="59.5" width="97" height="111" rx="40.5" fill="none" stroke="url(#mt-rim)" stroke-width="3"/>
<ellipse cx="43" cy="104" rx="20" ry="9" transform="rotate(-62 43 104)" fill="url(#mt-gloss)"/>
<g class="mt-head">${eyes}${lids}<circle cx="38" cy="119" r="8" fill="#ff7f98" fill-opacity=".34"/><circle cx="102" cy="119" r="8" fill="#ff7f98" fill-opacity=".34"/>${o.mouth}
<path d="M15 66c0-1 .6-2.4 2-2.4h106c1.4 0 2 1.4 2 2.4v3.5c0 3.8-3.2 6.2-6.8 6.2H21.8C18.2 75.7 15 73.3 15 69.5Z" fill="${o.brim}"/>
<path d="M24 66C24 22 116 22 116 66Z" fill="url(#${o.hat})"/>
<path d="M62 33.5q8-3.4 16 0l1 32.5H61Z" fill="#fff" fill-opacity=".34"/><path d="M63.2 35.5q6.8-2.6 13.6 0" stroke="#fff" stroke-opacity=".6" stroke-width="1.4" fill="none"/>
<path d="M32 57c1-14 10-21 22-23" stroke="#fff" stroke-opacity=".62" stroke-width="4.2" stroke-linecap="round" fill="none"/>
<path d="M24 66C24 22 116 22 116 66" fill="none" stroke="#000" stroke-opacity=".12" stroke-width="1.2"/>${o.hatExtra || ''}
</g>
<g class="mt-arm ${o.armClass}">${o.arm2}</g>
</g>`;
}

const CREW = {
  bolt: { id: 'bolt', body: 'mt-gb', arm: 'mt-ab', hat: 'mt-hy', brim: '#b8862a', lid: '#3a65e2', stripe: '#f8e49e', look: [3.4, 3],
    mouth: '<path d="M58 125q13 11 26-2" fill="none" stroke="#0b1236" stroke-width="3.2" stroke-linecap="round"/>',
    hatExtra: '<circle cx="70" cy="46" r="5.4" fill="#fff8de"/><circle cx="70" cy="46" r="2.6" fill="#ffd25c"/>',
    armClass: 'mt-bolt-arm',
    // right arm holding the welding torch (the arm points down; the CSS turns it toward the beam)
    arm2: '<rect x="106" y="94" width="21" height="52" rx="10.5" fill="url(#mt-ab)"/><circle cx="116.5" cy="150" r="11.5" fill="url(#mt-gl)"/><rect x="112.5" y="155" width="8" height="24" rx="3.5" fill="#3b4670"/><rect x="110.5" y="176" width="12" height="9" rx="3" fill="url(#mt-st)"/><path d="M114 160v14" stroke="#fff" stroke-opacity=".35" stroke-width="1.6"/>' },
  tuck: { id: 'tuck', body: 'mt-gg', arm: 'mt-ag', hat: 'mt-hw', brim: '#98a6cb', lid: '#4aae5b', stripe: '#fff5c8', look: [3.4, 1.2],
    mouth: '<path d="M55 121q15 22 30 0Z" fill="#1a1236"/><ellipse cx="70" cy="132" rx="7" ry="3.8" fill="#ff708e"/>',
    hatExtra: '<path d="M62 35l16 0" stroke="#1e3a9e" stroke-width="2" stroke-opacity=".0"/><circle cx="70" cy="48" r="5" fill="#1e3a9e"/><path d="M67.5 48.5l2 2 3.6-4" stroke="#fff" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
    armClass: 'mt-tuck-arm',
    // right arm holding the hammer: handle and head carry on along the arm
    arm2: '<rect x="106" y="94" width="21" height="52" rx="10.5" fill="url(#mt-ag)"/><circle cx="116.5" cy="150" r="11.5" fill="url(#mt-gl)"/><rect x="112.6" y="156" width="7.8" height="34" rx="3.4" fill="url(#mt-wd)"/><rect x="100" y="186" width="33" height="17" rx="4.5" fill="url(#mt-st)"/><path d="M103 190h27" stroke="#fff" stroke-opacity=".6" stroke-width="2" stroke-linecap="round"/>' },
  dot: { id: 'dot', body: 'mt-gy', arm: 'mt-ay', hat: 'mt-hn', brim: '#0a1a60', lid: '#efd69b', stripe: '#1e3a9e', look: [0.4, 2],
    mouth: '<path d="M60 126q10 7 20 0" fill="none" stroke="#0b1236" stroke-width="3" stroke-linecap="round"/>',
    hatExtra: '<circle cx="70" cy="47" r="6" fill="#f1d9a2"/><circle cx="70" cy="47" r="2.8" fill="#1e3a9e"/>',
    armClass: 'mt-dot-arm',
    leftArm: '<g transform="rotate(34 23 100)"><rect x="12" y="94" width="21" height="50" rx="10.5" fill="url(#mt-ay)"/><circle cx="22.5" cy="148" r="11.5" fill="url(#mt-gl)"/></g>',
    // the blueprint, in both hands, and the right arm
    arm2: '<g transform="rotate(-34 117 100)"><rect x="106" y="94" width="21" height="50" rx="10.5" fill="url(#mt-ay)"/><circle cx="116.5" cy="148" r="11.5" fill="url(#mt-gl)"/></g>' },
};
// Dot's blueprint is not part of the arm: it is drawn after the body so both gloves hold it
const BLUEPRINT = '<g class="mt-bp"><rect x="26" y="126" width="88" height="46" rx="4" fill="#2a4fc4"/><rect x="26" y="126" width="88" height="46" rx="4" fill="none" stroke="#bcd0ff" stroke-width="1.6"/><path d="M26 138h88M26 150h88M26 162h88M44 126v46M62 126v46M80 126v46M98 126v46" stroke="#fff" stroke-opacity=".16" stroke-width="1"/><path d="M40 164v-18h20v-8h28v26Z" fill="none" stroke="#f1d9a2" stroke-width="2.2" stroke-linejoin="round"/><circle cx="26" cy="149" r="11" fill="url(#mt-gl)"/><circle cx="114" cy="149" r="11" fill="url(#mt-gl)"/></g>';

function charSvg(key, withBlueprint = true) {
  const o = CREW[key];
  let inner = crewChar(o);
  if (key === 'dot' && withBlueprint) inner = inner.replace('<g class="mt-arm', `${BLUEPRINT}<g class="mt-arm`);
  return inner;
}

/* ---------------------------------------------------------------------------- 5b. the layers */
const sym = (k, cls = '') => `<svg class="mt-bsvg${cls ? ' ' + cls : ''}" viewBox="0 0 80 58"><use href="#mt-blk-${k}"/></svg>`;

function zig(x0, x1, yTop, yBot, step) {
  let d = `M${x0} ${yBot}`;
  let up = true;
  for (let x = x0 + step; x <= x1 + 0.1; x += step) { d += `L${r1(x)} ${up ? yTop : yBot}`; up = !up; }
  return d;
}
function zigV(xa, xb, y0, y1, step) {
  let d = `M${xa} ${y0}`;
  let right = true;
  for (let y = y0 - step; y >= y1 - 0.1; y -= step) { d += `L${right ? xb : xa} ${r1(y)}`; right = !right; }
  return d;
}

function craneSvg() {
  const mx0 = 925, mx1 = 955, base = 470, top = 48;
  return `<svg class="mt-art" viewBox="0 0 1000 540" focusable="false">
<g class="mt-crane" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path class="mt-c2" d="M${mx0} ${base}V${top}M${mx1} ${base}V${top}" stroke-width="4.2"/>
<path class="mt-c1" d="${zigV(mx0, mx1, base, top, 26)}" stroke-width="2.4"/><path class="mt-c1" d="${Array.from({ length: 17 }, (_, i) => `M${mx0} ${base - 26 * i}H${mx1}`).join('')}" stroke-width="1.6" stroke-opacity=".7"/>
<path class="mt-c2" d="M380 ${top}H990M380 66H990" stroke-width="4"/><path class="mt-c1" d="${zig(380, 925, top, 66, 22)}" stroke-width="2.2"/><path class="mt-c1" d="M955 ${top}V66M990 ${top}V66M380 ${top}V66" stroke-width="2.2"/><path class="mt-c1" d="${zig(955, 990, top, 66, 17.5)}" stroke-width="2"/>
<path class="mt-c1" d="M925 ${top}L940 14 955 ${top}M940 14 520 ${top}M940 14 990 ${top}" stroke-width="1.8"/>
</g>
<rect class="mt-cw" x="958" y="66" width="34" height="20" rx="2.5"/><rect class="mt-cw mt-cw2" x="958" y="87" width="34" height="20" rx="2.5"/>
<rect class="mt-cab" x="882" y="66" width="40" height="32" rx="6"/><rect class="mt-cabwin" x="890" y="72" width="22" height="15" rx="3"/><path d="M892 76l12-3" stroke="#fff" stroke-opacity=".55" stroke-width="2" stroke-linecap="round"/>
<rect class="mt-c2f" x="910" y="470" width="62" height="11" rx="3"/>
<circle class="mt-lamp" cx="940" cy="12" r="4.4"/><circle class="mt-lamp mt-lamp2" cx="378" cy="57" r="3.6"/>
</svg>`;
}

function propsSvg() {
  const p = G.pile;
  return `<svg class="mt-art" viewBox="0 0 1000 540" focusable="false">
<rect x="${p.cx - 50}" y="468" width="100" height="9" rx="2" fill="url(#mt-wd)"/><rect x="${p.cx - 50}" y="468" width="100" height="2.4" fill="#fff" fill-opacity=".3"/>
<svg x="${p.cx - 40}" y="${p.base - 58}" width="80" height="58" viewBox="0 0 80 58"><use href="#mt-blk-y"/></svg>
<svg x="${p.cx - 40}" y="${p.base - 100}" width="80" height="58" viewBox="0 0 80 58"><use href="#mt-blk-b"/></svg>
<g class="mt-beam"><path d="M186 484 196 507M214 484 204 507M262 484 252 507M290 484 280 507" stroke="url(#mt-wd)" stroke-width="5" stroke-linecap="round"/><path d="M180 482h116" stroke="#8a5a2b" stroke-width="6" stroke-linecap="round"/>
<rect x="188" y="458" width="100" height="6.5" rx="2" fill="url(#mt-st)"/><rect x="198" y="464" width="80" height="12" fill="#8693b5"/><rect x="188" y="476" width="100" height="6.5" rx="2" fill="url(#mt-st)"/><path d="M190 459.5h96" stroke="#fff" stroke-opacity=".7" stroke-width="1.6" stroke-linecap="round"/><path d="M200 470h76" stroke="#fff" stroke-opacity=".25" stroke-width="1.4"/></g>
<g class="mt-sign" transform="translate(${SIGN_DX} 0)"><path d="M244 408v52" stroke="#7a5a33" stroke-width="5" stroke-linecap="round"/><rect class="mt-signb" x="196" y="346" width="96" height="62" rx="7"/><rect x="196" y="346" width="96" height="62" rx="7" fill="none" stroke="#1e3a9e" stroke-width="3"/>
<path d="M212 366c0-8 10-12 18-12s18 4 18 12Z" fill="#f4c752"/><rect x="208" y="365" width="46" height="5" rx="2.5" fill="#b8862a"/><path d="M262 360l8 6-8 6" fill="none" stroke="#1e3a9e" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
<rect class="mt-track" x="208" y="384" width="72" height="10" rx="5"/></g>
</svg>`;
}

function frontSvg() {
  const cone = (x, y, s = 1) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-17 0h34v6h-34z" fill="#1e3a9e"/><path d="M-12 0 -4 -46h8L12 0Z" fill="#ff8a3d"/><path d="M-9.2 -14h18.4l-1.7 8h-15z" fill="#fff"/><path d="M-5.6 -33h11.2l-1.4 7h-8.4z" fill="#fff"/><path d="M-3 -44l-1.2 10" stroke="#fff" stroke-opacity=".6" stroke-width="2"/></g>`;
  return `<svg class="mt-art" viewBox="0 0 1000 540" focusable="false">${cone(872, 506)}${cone(910, 514, 1.12)}</svg>`;
}

function groundSvg() {
  const lines = [];
  for (let k = -9; k <= 9; k++) lines.push(`M${700 + k * 78} 0V${GH}`);
  for (let v = 22; v < GH; v += 22) lines.push(`M0 ${v}H1400`);
  const pad = { x0: 392, x1: 668, y0: 452, y1: 498 }; // screen box of the foundation under the wall
  const a = gpt(pad.x0, pad.y0), b = gpt(pad.x1, pad.y0), c2 = gpt(pad.x1, pad.y1), d = gpt(pad.x0, pad.y1);
  const sh = [
    gShadow(G.chars.bolt.cx, G.chars.bolt.feet + 1, 52, 8), gShadow(G.chars.tuck.cx, G.chars.tuck.feet + 1, 52, 8), gShadow(G.chars.dot.cx, G.chars.dot.feet + 1, 50, 8),
    gShadow(G.pile.cx, 482, 58, 7), gShadow(940, 484, 44, 6), gShadow(238, 505, 70, 7), gShadow(872, 510, 20, 4, 'mt-shd mt-shd-s'), gShadow(910, 519, 22, 4, 'mt-shd mt-shd-s'),
  ].join('');
  return `<svg class="mt-art" viewBox="0 0 1400 ${GH}" preserveAspectRatio="none" focusable="false">
<path class="mt-grid" d="${lines.join('')}" fill="none" stroke-width="1.6"/>
<path class="mt-pad" d="M${a.u} ${a.v}L${b.u} ${b.v}L${c2.u} ${c2.v}L${d.u} ${d.v}Z"/><path class="mt-padline" d="M${a.u} ${a.v}L${b.u} ${b.v}L${c2.u} ${c2.v}L${d.u} ${d.v}Z" fill="none" stroke-width="3" stroke-dasharray="14 9" stroke-linecap="round"/>
${sh}
</svg>`;
}

function farSvg() {
  // buildings and two half-built frames at the horizon, then two lines of hills; the picture runs wider than the stage (x from -200 to 1200)
  const bld = (x, w, h) => `<rect class="mt-bld" x="${x}" y="${HZ - h}" width="${w}" height="${h + 3}" rx="1.5"/>`;
  const win = (x, w, h) => { let s = ''; for (let yy = HZ - h + 10; yy < HZ - 10; yy += 14) for (let xx = x + 6; xx < x + w - 6; xx += 12) s += `M${xx} ${yy}h4`; return s ? `<path class="mt-win" d="${s}" stroke-width="5" stroke-linecap="round"/>` : ''; };
  const B = [[-150, 44, 62], [-96, 36, 92], [-50, 52, 70], [10, 40, 112], [56, 34, 78], [100, 56, 58], [188, 38, 66], [236, 46, 100], [290, 34, 74], [660, 42, 84], [708, 54, 56], [770, 36, 104], [812, 48, 70], [1040, 40, 90], [1090, 52, 62], [1150, 44, 106]];
  const frame = (x, floors) => { let s = ''; for (let i = 0; i <= floors; i++) s += `M${x} ${HZ - i * 24}h60`; for (let i = 0; i < 4; i++) s += `M${x + i * 20} ${HZ}v${-floors * 24}`; return `<path class="mt-frame" d="${s}" fill="none" stroke-width="2.2"/>`; };
  return `<svg class="mt-art" viewBox="-200 0 1400 540" preserveAspectRatio="none" focusable="false">
<path class="mt-h1" d="M-200 ${HZ}V214C-110 196 -10 206 90 224C220 246 300 206 440 204C570 202 680 244 800 232C930 220 1040 192 1200 220V${HZ}Z"/>
${B.map(([x, w, h]) => bld(x, w, h) + win(x, w, h)).join('')}${frame(380, 4)}${frame(560, 3)}
<path class="mt-c1" d="M420 ${HZ - 96}V${HZ - 150}H500M470 ${HZ - 150}V${HZ - 96}" fill="none" stroke-width="3" opacity=".55"/>
<path class="mt-h2" d="M-200 ${HZ}V246C-60 232 80 246 200 250C330 254 420 236 560 242C720 250 840 232 960 242C1060 250 1130 240 1200 244V${HZ}Z"/>
</svg>`;
}

function skyHtml() {
  const stars = [[60, 40], [140, 90], [260, 30], [330, 120], [430, 58], [520, 24], [610, 100], [690, 40], [790, 78], [880, 30], [960, 110], [30, 140], [210, 150], [380, 20], [750, 140]];
  return `<div class="mt-sky"><svg class="mt-art" viewBox="0 0 1000 540" preserveAspectRatio="none" focusable="false"><g class="mt-stars">${stars.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${i % 3 ? 1.3 : 2}"/>`).join('')}</g><circle class="mt-sunhalo" cx="760" cy="150" r="120"/><circle class="mt-sun" cx="760" cy="150" r="44"/><path class="mt-moon" d="M772 112a40 40 0 1 0 22 64 34 34 0 0 1-22-64Z"/></svg></div>`;
}

function cloudsSvg() {
  // the outer group places the cloud (a transform attribute); the inner one is what the stylesheet moves (a CSS transform replaces the attribute)
  const cloud = (x, y, s, cls) => `<g transform="translate(${x} ${y}) scale(${s})"><g class="mt-cloud ${cls}"><path d="M0 40c-18 0-30-12-30-26s12-24 26-24c4-16 20-26 38-26 20 0 34 12 38 28 18 0 34 10 34 26 0 12-10 22-24 22Z"/></g></g>`;
  return `<svg class="mt-art" viewBox="0 0 1000 540" focusable="false">${cloud(140, 120, 0.9, 'mt-cl1')}${cloud(560, 70, 0.65, 'mt-cl2')}${cloud(860, 200, 0.55, 'mt-cl3')}</svg>`;
}

/* The pieces that move are plain boxes with a class; css/maintenance.css places and animates them (positions in cqw, written by timelineCss()). */
function workHtml() {
  const wall = G.slots.map((s, i) => `<div class="mt-wb mt-wb${i + 1}">${sym(s.c)}</div>`).join('');
  const puffs = G.slots.map((s, i) => `<i class="mt-puff mt-puff${i + 1}"></i>`).join('');
  return `${wall}${puffs}<i class="mt-hitfx"></i><div class="mt-weld"><i class="mt-wglow"></i>${Array.from({ length: 8 }, (_, i) => `<i class="mt-sp mt-sp${i + 1}"></i>`).join('')}</div><div class="mt-confetti">${Array.from({ length: 12 }, (_, i) => `<i class="mt-cf mt-cf${i + 1}"></i>`).join('')}</div><i class="mt-bar"></i>`;
}
function rigHtml() {
  return `<div class="mt-rig"><svg class="mt-art" viewBox="0 0 40 14" focusable="false"><rect class="mt-trolley" x="1" y="1" width="38" height="13" rx="3.5"/><path d="M5 5h30" stroke="#fff" stroke-opacity=".5" stroke-width="2" stroke-linecap="round"/></svg><i class="mt-cable"></i><div class="mt-hook"><svg class="mt-art" viewBox="0 0 40 20" focusable="false"><rect class="mt-pulley" x="10" y="0" width="20" height="12" rx="3.5"/><path d="M20 12v3a4 4 0 1 0 4 4" fill="none" class="mt-hookline" stroke-width="3" stroke-linecap="round"/></svg><div class="mt-ghost">${sym('b')}</div></div></div>`;
}
const layer = (cls, inner) => `<div class="mt-l ${cls}">${inner}</div>`;
const charHtml = (key) => `<div class="mt-char mt-${key}"><svg class="mt-art mt-csvg" viewBox="0 0 ${CHAR_BOX.w} ${CHAR_BOX.h}" focusable="false">${charSvg(key)}</svg></div>`;

/** The animated 3D scene (decoration: the page marks it aria-hidden). */
export function sceneHtml() {
  // Two 3D scenes with the same camera, one over the other. The ground plane lies back at an angle, so every upright layer would cut through it; the
  // browser then has to split the planes and, measured, drew the ground over parts of the wall. In their own scene the upright layers are all
  // parallel (sorted by depth, nothing to split) and the ground, sky and far buildings are the scene behind them. js/maintenance.js tilts both alike.
  return `<div class="mt-stage" aria-hidden="true" data-mt-stage><div class="mt-persp"><div class="mt-tilt" data-mt-tilt><div class="mt-drift">
${layer('mt-z-sky', skyHtml())}
${layer('mt-z-far', farSvg())}
${layer('mt-z-cloud', cloudsSvg())}
<div class="mt-ground">${groundSvg()}</div>
</div></div></div><div class="mt-persp"><div class="mt-tilt" data-mt-tilt><div class="mt-drift">
${layer('mt-z-props', propsSvg())}
${layer('mt-z-wall', workHtml())}
${layer('mt-z-crane', craneSvg() + rigHtml())}
${layer('mt-z-dot', charHtml('dot'))}
${layer('mt-z-tuck', charHtml('tuck'))}
${layer('mt-z-bolt', charHtml('bolt'))}
${layer('mt-z-front', frontSvg())}
</div></div></div></div>`;
}

/** The three builders in a row, small: the notice page's picture (same drawing, same classes; only blinking and breathing move). */
export function crewMiniHtml(state = 'updating') {
  const at = (key, x) => `<svg class="mt-mini-c mt-${key}" x="${x}" y="0" width="140" height="190" viewBox="0 0 140 190" overflow="visible">${charSvg(key)}</svg>`;
  return `<svg class="mt-mini" viewBox="-6 -4 452 204" aria-hidden="true" focusable="false" data-state="${state === 'review' ? 'review' : 'updating'}"><ellipse class="mt-shd" cx="75" cy="190" rx="52" ry="7"/><ellipse class="mt-shd" cx="225" cy="190" rx="52" ry="7"/><ellipse class="mt-shd" cx="375" cy="190" rx="52" ry="7"/>${at('bolt', 5)}${at('tuck', 155)}${at('dot', 305)}</svg>`;
}

/* ====================================================================================== 4. the two pages */
/**
 * The inside of <body> of the under-construction page: the words on one side, the crew on the other.
 * `socials` = [{ label, href, icon }], `icons` = { mail, clock } (svg strings), `contactHref` is a path or a mailto: address.
 */
export function maintenanceBodyHtml({ name, title, message, eta, logo, contactHref, socials = [], icons = {} }) {
  const href = /^[a-z0-9.+_-]+@[a-z0-9.-]+$/i.test(contactHref || '') ? `mailto:${contactHref}` : contactHref || '/contact/';
  const links = [`<a class="mt-btn mt-btn-main" href="${e(href)}">${icons.mail || ''}<span>${href.startsWith('mailto:') ? 'Email us' : 'Contact us'}</span></a>`]
    .concat(socials.map((s) => `<a class="mt-btn" href="${e(s.href)}" target="_blank" rel="noopener noreferrer">${s.icon || ''}<span>${e(s.label)}</span></a>`));
  return `${defsHtml()}
<main id="main" class="mt" data-mt>
  <div class="mt-copy">
    <img class="mt-logo" src="${e(logo)}" alt="${e(name)}" width="500" height="98">
    <h1 class="mt-title">${e(title)}</h1>
    <p class="mt-message">${e(message)}</p>
    ${eta ? `<p class="mt-eta">${icons.clock || ''}<span>Back by <strong>${e(eta)}</strong></span></p>` : ''}
    <nav class="mt-links" aria-label="Get in touch">${links.join('')}</nav>
  </div>
${sceneHtml()}
</main>`;
}

/** The inside of <main> of the notice page at an unpublished article's address (the site's own header and footer are around it). */
export function noticeBodyHtml({ state, heading, text, note, at, home, all, arrowRight = '', homeIcon = '' }) {
  return `${defsHtml()}
<section class="mt-n" data-mt-notice data-state="${state === 'review' ? 'review' : 'updating'}">
  <div class="wrap mt-n-in">
    <div class="mt-n-art">${crewMiniHtml(state)}</div>
    <h1 class="mt-n-title">${e(heading)}</h1>
    <p class="mt-n-text">${e(text)}</p>
    ${note ? `<p class="mt-n-note">${e(note)}</p>` : ''}
    ${at ? `<p class="mt-n-date">Not available since ${e(at)}</p>` : ''}
    <div class="mt-n-actions"><a class="btn btn-primary btn-lg" href="${e(home)}">${homeIcon} Go to the home page</a><a class="btn btn-outline btn-lg" href="${e(all)}">Browse all articles ${arrowRight}</a></div>
  </div>
</section>`;
}

/* ====================================================================================== 6. the story, as CSS */
const f2 = (n) => (Math.round(n * 100) / 100).toString();
const pc = (t) => `${f2((t / G.loop) * 100)}%`;
/** keyframes from stops [[seconds, declarations, easing?]]; the first stop is moved to 0% and the last to 100% when they are not there */
function kf(name, stops) {
  const list = stops.slice().sort((a, b) => a[0] - b[0]);
  if (list[0][0] > 0) list.unshift([0, list[0][1]]);
  if (list[list.length - 1][0] < G.loop) list.push([G.loop, list[list.length - 1][1]]);
  const merged = [];
  for (const s of list) {
    if (merged.length && merged[merged.length - 1][0] === s[0]) merged[merged.length - 1] = s; // the later stop at the same moment wins
    else merged.push(s);
  }
  return `@keyframes ${name}{${merged.map(([t, d, ez]) => `${pc(t)}{${d}${ez ? `animation-timing-function:${ez};` : ''}}`).join('')}}`;
}
const EASE = 'cubic-bezier(.45,0,.25,1)', EASE_IN = 'cubic-bezier(.55,0,.8,.4)', EASE_OUT = 'cubic-bezier(.2,.7,.2,1)';
const tr = (x, y = 0, sx = 1, sy = sx, rot = 0) => `transform:${x || y ? `translate(${cq(x)},${cq(y)})` : ''}${sx !== 1 || sy !== 1 ? `scale(${sx},${sy})` : ''}${rot ? `rotate(${rot}deg)` : ''}${!x && !y && sx === 1 && sy === 1 && !rot ? 'none' : ''};`;
const sT = (j) => G.start + G.cycle * j; // when delivery j begins

/** The geometry of the scene as CSS (positions and depths) and the 16 second story. Written between two markers of css/maintenance.css. */
export function timelineCss() {
  const out = [];
  const ln = (s) => out.push(s);
  const pile = G.pile;
  const slotCx = (s) => s.x + 40;
  const rest = REST_L;
  const lPick = G.slots[5].top - 80; // the hook stops where the top of the pile would be: 3 blocks high (2 standing and the one in the clamp)
  const landL = (s) => s.top - 80;

  ln('/* ---- depths: every flat layer stands at the depth of the ground where its feet are (see zAtY() in scripts/lib/maintenance.mjs) ---- */');
  const feet = { props: 472, wall: 472, crane: 476, dot: G.chars.dot.feet, tuck: G.chars.tuck.feet, bolt: G.chars.bolt.feet, front: 520 };
  let prev = -1e9;
  const zs = {};
  for (const [k, y] of Object.entries(feet)) { zs[k] = Math.max(Math.round(zAtY(y) + 14), prev + 7); prev = zs[k]; }
  ln(`.mt-z-sky{--z:-380}.mt-z-cloud{--z:-300}.mt-z-far{--z:-220}`);
  ln(Object.entries(zs).map(([k, z]) => `.mt-z-${k}{--z:${z}}`).join(''));
  const gTop = HZ;
  ln(`.mt-ground{top:${f2((gTop / H) * 100)}%;height:${f2((GH / H) * 100)}%;transform:rotateX(${TILT}deg)}`);

  ln('/* ---- where the pieces sit (cqw: 1 unit of the 1000 wide stage is 0.1cqw) ---- */');
  G.slots.forEach((s, i) => {
    ln(`.mt-wb${i + 1}{left:${cq(s.x)};top:${cq(s.top)}}`);
    ln(`.mt-puff${i + 1}{left:${cq(s.x + 32 - 34)};top:${cq(s.top + 58 - 15)}}`);
  });
  // where the hammer head is at the moment of a blow (arm turned to STRIKE) and where the torch tip is while welding (arm at about -50 degrees)
  const at = (key, x, y, deg) => { const c = G.chars[key], a = (deg * Math.PI) / 180, dx = x - 116.5, dy = y - 100; return { x: c.cx - 70 + 116.5 + dx * Math.cos(a) - dy * Math.sin(a), y: c.feet - CHAR_BOX.feet + 100 + dx * Math.sin(a) + dy * Math.cos(a) }; };
  const hitPt = at('tuck', 116.5, 194.5, -64);
  ln(`.mt-hitfx{left:${cq(hitPt.x - 16)};top:${cq(hitPt.y - 16)}}`);
  const weldPt = at('bolt', 116.5, 185, -50);
  for (const [k, c] of Object.entries(G.chars)) ln(`.mt-${k}.mt-char{left:${cq(c.cx - 70)};top:${cq(c.feet - CHAR_BOX.feet)}}`);
  ln(`.mt-rig{left:${cq(pile.cx - 20)};top:${cq(G.jibY - 14)}}`);
  ln(`.mt-weld{left:${cq(weldPt.x)};top:${cq(weldPt.y)}}`);
  ln(`.mt-confetti{left:${cq(538)};top:${cq(300)}}`);
  ln(`.mt-bar{left:${cq(208 + SIGN_DX)};top:${cq(384)};width:${cq(72)};height:${cq(10)}}`);

  const cycles = G.slots.map((s, j) => ({ s, j, t: sT(j) }));

  // ---- the crane: trolley (x), cable and hook (length), the block in the clamp
  const rigX = [[0, tr(0)]];
  const hookY = [[0, tr(0, rest)]];
  const cable = [[0, `transform:scaleY(${f2(rest / 100)});`]];
  const ghost = [[0, 'opacity:0;transform:scale(.8);']];
  for (const { s, t } of cycles) {
    const dx = slotCx(s) - pile.cx;
    rigX.push([t + 0.7, tr(0), EASE], [t + 1.2, tr(dx)], [t + 1.55, tr(dx), EASE], [t + G.cycle, tr(0)]);
    const L = (n) => [`${tr(0, n)}`, `transform:scaleY(${f2(n / 100)});`];
    hookY.push([t, L(rest)[0], EASE], [t + 0.3, L(lPick)[0]], [t + 0.4, L(lPick)[0], EASE], [t + 0.7, L(CARRY_L)[0]], [t + 1.2, L(CARRY_L)[0], EASE], [t + 1.55, L(landL(s))[0]], [t + 1.62, L(landL(s))[0], EASE], [t + 2.1, L(rest)[0]]);
    cable.push([t, L(rest)[1], EASE], [t + 0.3, L(lPick)[1]], [t + 0.4, L(lPick)[1], EASE], [t + 0.7, L(CARRY_L)[1]], [t + 1.2, L(CARRY_L)[1], EASE], [t + 1.55, L(landL(s))[1]], [t + 1.62, L(landL(s))[1], EASE], [t + 2.1, L(rest)[1]]);
    ghost.push([t + 0.26, 'opacity:0;transform:scale(.8);', EASE_OUT], [t + 0.36, 'opacity:1;transform:scale(1);'], [t + 1.5, 'opacity:1;transform:scale(1);'], [t + 1.56, 'opacity:1;transform:scale(1.05,.93);'], [t + 1.62, 'opacity:0;transform:scale(1.05,.93);']);
  }
  ln(kf('mt-rig-x', rigX));
  ln(kf('mt-hook-y', hookY));
  ln(kf('mt-cable-y', cable));
  ln(kf('mt-ghost', ghost));

  // ---- the wall grows, a puff of dust at every landing
  cycles.forEach(({ t }, j) => {
    const land = t + 1.55;
    ln(kf(`mt-wb${j + 1}`, [[0, 'opacity:0;transform:none;'], [land, 'opacity:0;transform:scale(1.05,.93);'], [land + 0.05, 'opacity:1;transform:scale(1.05,.93);', EASE_OUT], [land + 0.2, 'opacity:1;transform:none;'], [G.fadeFrom, 'opacity:1;transform:none;'], [G.fadeTo, 'opacity:0;transform:none;']]));
    ln(kf(`mt-puff${j + 1}`, [[0, 'opacity:0;transform:scale(.3);'], [land, 'opacity:0;transform:scale(.3);', EASE_OUT], [land + 0.12, 'opacity:.9;transform:scale(.85,.7);'], [land + 0.62, 'opacity:0;transform:scale(1.5,1.05);']]));
  });

  // ---- the progress sign fills a sixth for every block
  const bar = [[0, 'opacity:1;transform:scaleX(0);']];
  cycles.forEach(({ t }, j) => bar.push([t + 1.55, `opacity:1;transform:scaleX(${f2(j / 6)});`, EASE_OUT], [t + 1.9, `opacity:1;transform:scaleX(${f2((j + 1) / 6)});`]));
  bar.push([G.fadeFrom, 'opacity:1;transform:scaleX(1);'], [G.fadeTo, 'opacity:0;transform:scaleX(1);'], [G.loop - 0.05, 'opacity:0;transform:scaleX(0);'], [G.loop, 'opacity:1;transform:scaleX(0);']);
  ln(kf('mt-bar', bar));

  // ---- Tuck: seven hammer blows between the first block and the last; he cheers at the end
  const hits = [2.9, 4.4, 5.9, 7.4, 8.9, 10.4, 11.9];
  const REST = -28, UP = -142, STRIKE = -64;
  const arm = [[0, `transform:rotate(${REST}deg);`]];
  const sq = [[0, 'transform:none;']];
  const burst = [[0, 'opacity:0;transform:scale(.3);']];
  for (const h of hits) {
    arm.push([h - 0.62, `transform:rotate(${REST}deg);`, EASE], [h - 0.12, `transform:rotate(${UP}deg);`, EASE_IN], [h, `transform:rotate(${STRIKE}deg);`, EASE_OUT], [h + 0.22, `transform:rotate(${STRIKE - 14}deg);`, EASE], [h + 0.6, `transform:rotate(${REST}deg);`]);
    sq.push([h - 0.04, 'transform:none;', EASE_OUT], [h + 0.05, 'transform:scale(1.045,.945);'], [h + 0.2, 'transform:none;']);
    burst.push([h - 0.02, 'opacity:0;transform:scale(.3);', EASE_OUT], [h + 0.05, 'opacity:1;transform:scale(.9);'], [h + 0.35, 'opacity:0;transform:scale(1.35);']);
  }
  const cheer = 13.2;
  arm.push([cheer - 0.1, `transform:rotate(${REST}deg);`, EASE], [cheer + 0.25, `transform:rotate(-165deg);`], [cheer + 1.15, `transform:rotate(-150deg);`, EASE], [cheer + 1.8, `transform:rotate(${REST}deg);`]);
  const hop = (t0, a = 1) => [[t0, 'transform:none;', EASE_IN], [t0 + 0.1, 'transform:scale(1.07,.9);', EASE_OUT], [t0 + 0.3, `transform:translateY(${cq(-26 * a)}) scale(.95,1.07);`, EASE_IN], [t0 + 0.52, 'transform:scale(1.08,.9);', EASE], [t0 + 0.64, 'transform:none;'], [t0 + 0.82, 'transform:scale(1.05,.93);', EASE_OUT], [t0 + 0.98, `transform:translateY(${cq(-14 * a)}) scale(.97,1.04);`, EASE_IN], [t0 + 1.14, 'transform:scale(1.05,.93);', EASE], [t0 + 1.26, 'transform:none;']];
  ln(kf('mt-tuck-arm', arm));
  ln(kf('mt-tuck-sq', sq.concat(hop(13.2))));
  ln(kf('mt-hitfx', burst));
  ln(kf('mt-dot-sq', [[0, 'transform:none;'], ...hop(13.35, 0.85)]));
  ln(kf('mt-bolt-sq', [[0, 'transform:none;'], ...hop(13.5, 0.95)]));

  // ---- Bolt: welds a beam (sparks 1.3 s to 9.4 s), then cheers
  const bArm = [[0, 'transform:rotate(-22deg);']];
  bArm.push([0.9, 'transform:rotate(-22deg);', EASE], [1.3, 'transform:rotate(-50deg);']);
  for (let t = 1.3, k = 0; t < 9.2; t += 0.62, k++) bArm.push([t, `transform:rotate(${k % 2 ? -46 : -52}deg);`, 'ease-in-out']);
  bArm.push([9.8, 'transform:rotate(-22deg);', EASE], [13.5 - 0.1, 'transform:rotate(-22deg);', EASE], [13.9, 'transform:rotate(-160deg);'], [14.6, 'transform:rotate(-150deg);', EASE], [15.3, 'transform:rotate(-22deg);']);
  ln(kf('mt-bolt-arm', bArm));
  ln(kf('mt-weld', [[0, 'opacity:0;'], [1.1, 'opacity:0;', EASE], [1.35, 'opacity:1;'], [9.3, 'opacity:1;', EASE], [9.7, 'opacity:0;']]));
  ln(kf('mt-confetti', [[0, 'opacity:0;'], [13.2, 'opacity:0;', EASE], [13.35, 'opacity:1;'], [14.5, 'opacity:1;', EASE], [14.9, 'opacity:0;']]));

  // ---- Dot checks the blueprint and nods three times
  const nod = [[0, 'transform:none;']];
  for (const t of [3.3, 7.0, 10.7]) nod.push([t, 'transform:none;', EASE], [t + 0.16, 'transform:translateY(1.5px) rotate(4.5deg);', EASE], [t + 0.34, 'transform:none;', EASE], [t + 0.5, 'transform:translateY(1.5px) rotate(4.5deg);', EASE], [t + 0.7, 'transform:none;']);
  ln(kf('mt-dot-head', nod));
  ln(kf('mt-dot-bp', [[0, 'transform:none;'], [2.9, 'transform:none;', EASE], [3.3, 'transform:translateY(-2px) rotate(-1.6deg);'], [3.9, 'transform:none;'], [6.6, 'transform:none;', EASE], [7.0, 'transform:translateY(-2px) rotate(1.6deg);'], [7.6, 'transform:none;'], [10.3, 'transform:none;', EASE], [10.7, 'transform:translateY(-2px) rotate(-1.6deg);'], [11.3, 'transform:none;']]));

  ln('/* generated: the loop is one 16 s animation per moving piece, so the pieces cannot drift apart */');
  return out.join('\n');
}

const MARK0 = '/* mt:generated:start (written by `node scripts/lib/maintenance.mjs --write-css`; do not edit by hand) */';
const MARK1 = '/* mt:generated:end */';
/** The block css/maintenance.css must hold between its two markers. */
export const generatedBlock = () => `${MARK0}\n${timelineCss()}\n${MARK1}`;
/** Replaces the block in a stylesheet text. */
export function withGeneratedBlock(css) {
  const a = css.indexOf(MARK0.slice(0, 22)), b = css.indexOf(MARK1);
  if (a < 0 || b < 0) throw new Error('css/maintenance.css has no mt:generated markers');
  return css.slice(0, a) + generatedBlock() + css.slice(b + MARK1.length);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--write-css')) {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'css', 'maintenance.css');
  fs.writeFileSync(file, withGeneratedBlock(fs.readFileSync(file, 'utf8')));
  console.log(`wrote the generated block of ${path.relative(process.cwd(), file)}`);
}
