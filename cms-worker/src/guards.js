// The last line of defence before any commit: guardChange() refuses every path the CMS may not touch, and
// site.config.json changes outside its "authors" array. Also the text-level authors merge used by publish, which keeps
// every other byte of site.config.json as it is (the file is hand-formatted, with blank lines between sections).
import { parseFrontMatter } from '../../scripts/lib/frontmatter.mjs';
import { pathReserved } from './reserved.js';

const SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*';
const ADD_OK = [
  new RegExp(`^content/posts/${SLUG}\\.md$`),
  new RegExp(`^assets/posts/${SLUG}\\.webp$`),
  new RegExp(`^assets/img/authors/${SLUG}\\.webp$`),
  /^site\.config\.json$/,
];
const DELETE_OK = ADD_OK.slice(0, 3); // site.config.json is never deleted
const CONFIG = 'site.config.json';

const blocked = (path) => new Error(`blocked: ${path}`);

function decode(b64) {
  try {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// Where the top-level "authors" array sits in a JSON text: { start, end, indent } with text.slice(start, end) being
// "[ ... ]" and indent the leading whitespace of the line that holds the key. null when there is none or the text is
// not one JSON object.
export function authorsSpan(text) {
  if (typeof text !== 'string') return null;
  let depth = 0;
  let i = 0;
  const n = text.length;
  const skipString = (k) => {
    for (let j = k + 1; j < n; j++) {
      if (text[j] === '\\') j++;
      else if (text[j] === '"') return j + 1;
    }
    return -1;
  };
  while (i < n) {
    const ch = text[i];
    if (ch === '"') {
      const end = skipString(i);
      if (end < 0) return null;
      if (depth === 1 && text.slice(i, end) === '"authors"') {
        let j = end;
        while (j < n && /\s/.test(text[j])) j++;
        if (text[j] !== ':') { i = end; continue; }
        j++;
        while (j < n && /\s/.test(text[j])) j++;
        if (text[j] !== '[') return null;
        const start = j;
        let d = 0;
        for (; j < n; j++) {
          if (text[j] === '"') {
            const e = skipString(j);
            if (e < 0) return null;
            j = e - 1;
          } else if (text[j] === '[' || text[j] === '{') d++;
          else if (text[j] === ']' || text[j] === '}') {
            d--;
            if (d === 0) {
              const lineStart = text.lastIndexOf('\n', i) + 1;
              const indent = /^[ \t]*/.exec(text.slice(lineStart, i))[0];
              return { start, end: j + 1, indent };
            }
          }
        }
        return null;
      }
      i = end;
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    i++;
  }
  return null;
}

// The array as the file writes it: two spaces per level, starting at the key's own indentation.
function formatAuthors(list, indent) {
  return JSON.stringify(list, null, 2).split('\n').map((l, k) => (k ? indent + l : l)).join('\n');
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Keys authorEntry() manages that may be absent from it: absent means the profile no longer has them, so they go.
const REMOVABLE = ['photo', 'photoAlt', 'social'];

// Merges `entry` (authorEntry) into the "authors" list of a site.config.json text. The entry it updates is the one
// whose slug is matchSlug (the user's linked author), else entry.slug; that entry keeps every key it has and their
// order, its slug NEVER changes (the author page address), only the keys entry carries are overwritten, photo,
// photoAlt and social are dropped when entry has none, and the photo path is built from the entry's own slug. With no
// such entry, entry is added at the end. Nothing else in the text changes; when the merge changes nothing the SAME
// text is returned (zero diff). Returns { text, photo } (photo: the path the author's picture lives at, or null).
// THROWS when the file has no authors list.
export function resolveAuthor(text, entry, matchSlug = null) {
  const span = authorsSpan(text);
  if (!span) throw new Error('site.config.json has no "authors" list.');
  const list = JSON.parse(text.slice(span.start, span.end));
  if (!Array.isArray(list)) throw new Error('site.config.json "authors" is not a list.');
  const clean = Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined));
  const key = matchSlug || clean.slug;
  const at = list.findIndex((a) => a && typeof a === 'object' && a.slug === key);
  const next = list.slice();
  let merged;
  if (at >= 0) {
    merged = { ...list[at], ...clean, slug: list[at].slug };
    for (const k of REMOVABLE) if (!Object.hasOwn(clean, k)) delete merged[k];
    next[at] = merged;
  } else {
    merged = clean;
    next.push(merged);
  }
  if (merged.photo) merged.photo = `assets/img/authors/${merged.slug}.webp`;
  const photo = merged.photo ?? null;
  if (same(next, list)) return { text, photo };
  return { text: text.slice(0, span.start) + formatAuthors(next, span.indent) + text.slice(span.end), photo };
}

export const mergeAuthor = (text, entry, matchSlug = null) => resolveAuthor(text, entry, matchSlug).text;

function configOk(before, after) {
  if (typeof before !== 'string' || typeof after !== 'string') return false;
  const a = authorsSpan(before);
  const b = authorsSpan(after);
  if (!a || !b) return false;
  if (before.slice(0, a.start) !== after.slice(0, b.start) || before.slice(a.end) !== after.slice(b.end)) return false;
  try {
    const parsed = JSON.parse(after);
    const list = JSON.parse(after.slice(b.start, b.end));
    if (!Array.isArray(list) || !list.every((x) => x && typeof x === 'object' && !Array.isArray(x)) || !Array.isArray(parsed.authors)) return false;
    // no author page disappears or is renamed, and no slug appears twice
    const slugs = list.map((x) => x.slug);
    if (new Set(slugs).size !== slugs.length) return false;
    const was = JSON.parse(before.slice(a.start, a.end));
    return Array.isArray(was) && was.every((x) => !x || typeof x !== 'object' || slugs.includes(x.slug));
  } catch {
    return false;
  }
}

const hasApp = (text) => typeof text === 'string' && parseFrontMatter(text).data.app !== undefined;

// THROWS Error('blocked: <path>') for any addition or deletion outside the allowed paths, a post file whose front
// matter has app: (as written, or as it is now: before.files maps a path to its current text), a post file deleted
// without its current text in before.files, or a site.config.json that differs from before.siteConfig outside
// "authors" (or renames, drops or repeats an author slug).
export function guardChange(additions, deletions, before = {}) {
  const pre = (p) => (before.files instanceof Map ? before.files.get(p) : before.files?.[p]);
  for (const a of additions) {
    const path = a?.path;
    if (typeof path !== 'string' || !ADD_OK.some((re) => re.test(path)) || pathReserved(path)) throw blocked(path);
    if (path === CONFIG) {
      if (!configOk(before.siteConfig, decode(a.contents))) throw blocked(path);
    } else if (path.endsWith('.md')) {
      const text = decode(a.contents);
      if (text === null || hasApp(text) || hasApp(pre(path))) throw blocked(path);
    }
  }
  for (const path of deletions) {
    if (typeof path !== 'string' || !DELETE_OK.some((re) => re.test(path)) || pathReserved(path)) throw blocked(path);
    if (path.endsWith('.md') && (typeof pre(path) !== 'string' || hasApp(pre(path)))) throw blocked(path);
  }
}

// ---------- the one system-only path: the budget guard's sample rate ----------
// The budget guard (src/stats/guard.js) may change content/stats-rate.json and nothing else, alone in its commit. This
// allowance is NOT part of guardChange (the user routes): a user publish of that path is still blocked there.
export const STATS_RATE_PATH = 'content/stats-rate.json';
export const STATS_RATES = Object.freeze([0, 1, 2, 4]);
const RATE_REASON_MAX = 200;

// The Task A5 shape, as the site builder checks it (statsSetting() in scripts/lib/render.mjs), a little stricter:
// exactly { rate: 0 | 1 | 2 | 4, set: 'YYYY-MM-DD' (a real date), reason: a short one-line text }.
export function statsRateOk(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  if (keys.length !== 3 || !['rate', 'set', 'reason'].every((k) => keys.includes(k))) return false;
  if (!STATS_RATES.includes(v.rate)) return false;
  if (typeof v.set !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.set)) return false;
  const t = Date.parse(`${v.set}T00:00:00Z`);
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== v.set) return false;
  return typeof v.reason === 'string' && v.reason.length >= 1 && v.reason.length <= RATE_REASON_MAX && !/[\u0000-\u001f\u007f]/.test(v.reason);
}

// THROWS Error('blocked: <path>') unless the change is exactly ONE addition of content/stats-rate.json holding a valid
// rate file, and no deletion.
export function guardSystemChange(additions, deletions) {
  if (!Array.isArray(additions) || !Array.isArray(deletions)) throw blocked('(none)');
  if (deletions.length) throw blocked(String(deletions[0]));
  if (additions.length !== 1) throw blocked(additions.map((a) => a?.path).join(', ') || '(none)');
  const a = additions[0];
  if (a?.path !== STATS_RATE_PATH) throw blocked(a?.path);
  const text = decode(a.contents);
  let v = null;
  try {
    v = text === null ? null : JSON.parse(text);
  } catch {
    v = null;
  }
  if (!statsRateOk(v)) throw blocked(STATS_RATE_PATH);
}
