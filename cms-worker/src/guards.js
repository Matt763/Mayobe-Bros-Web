// The last line of defence before any commit: guardChange() refuses every path the CMS may not touch, and
// site.config.json changes outside its "authors" array. Also the text-level authors merge used by publish, which keeps
// every other byte of site.config.json as it is (the file is hand-formatted, with blank lines between sections).
import { parseFrontMatter } from '../../scripts/lib/frontmatter.mjs';
import { pathReserved } from './reserved.js';
import { SETTING_KEYS, settingShapeOk } from './settings-schema.js';
import { kindOfPath, checkMedia, HERO_PATH_RE } from './media-spec.js';
import { pageSlugOfPath, editableSlug, splitPage, checkPageBody } from './pages-schema.js';
import { categoryDiff } from './categories-schema.js';

const SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*';
const ADD_OK = [
  new RegExp(`^content/posts/${SLUG}\\.md$`),
  new RegExp(`^assets/posts/${SLUG}\\.webp$`),
  new RegExp(`^assets/img/authors/${SLUG}\\.webp$`),
  /^site\.config\.json$/,
  // Phase D: site pictures and a post's video files; their bytes are checked below (media-spec.js) and a path of these kinds is
  // accepted only with bytes that are what the name says
  new RegExp(`^assets/img/(?:heroes|pages)/${SLUG}\\.webp$`),
  new RegExp(`^assets/video/${SLUG}\\.(?:mp4|webm|vtt)$`),
  /^content\/categories\.json$/,
  // Phase E: the body of an editable page (pages-schema.js); the guard below reads the file as it is now and the file as it will be
  new RegExp(`^content/pages/${SLUG}\\.html$`),
];
const DELETE_OK = ADD_OK.slice(0, 3); // site.config.json is never deleted
const CONFIG = 'site.config.json';
const CATEGORIES = 'content/categories.json';

const blocked = (path) => new Error(`blocked: ${path}`);

function decodeBytes(b64) {
  if (typeof b64 !== 'string') return null;
  try {
    return Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
}

function decode(b64) {
  try {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// Where the value of a top-level key sits in a JSON text: { start, end, indent } with text.slice(start, end) being the value
// (an object, array, string or bare scalar) and indent the leading whitespace of the line that holds the key. null when
// the key is absent or the text is not one JSON object.
export function keySpan(text, key) {
  if (typeof text !== 'string') return null;
  const quoted = JSON.stringify(key);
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
      if (depth === 1 && text.slice(i, end) === quoted) {
        let j = end;
        while (j < n && /\s/.test(text[j])) j++;
        if (text[j] !== ':') { i = end; continue; }
        j++;
        while (j < n && /\s/.test(text[j])) j++;
        const start = j;
        const lineStart = text.lastIndexOf('\n', i) + 1;
        const indent = /^[ \t]*/.exec(text.slice(lineStart, i))[0];
        if (text[j] === '"') {
          const e = skipString(j);
          return e < 0 ? null : { start, end: e, indent };
        }
        if (text[j] !== '[' && text[j] !== '{') {
          let k = j;
          while (k < n && !/[,}\s]/.test(text[k])) k++;
          return k > j ? { start, end: k, indent } : null;
        }
        let d = 0;
        for (; j < n; j++) {
          if (text[j] === '"') {
            const e = skipString(j);
            if (e < 0) return null;
            j = e - 1;
          } else if (text[j] === '[' || text[j] === '{') d++;
          else if (text[j] === ']' || text[j] === '}') {
            d--;
            if (d === 0) return { start, end: j + 1, indent };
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

// Where the top-level "authors" array sits: { start, end, indent }, or null when there is none or it is not an array.
export function authorsSpan(text) {
  const span = keySpan(text, 'authors');
  return span && text[span.start] === '[' ? span : null;
}

// The value of one key as the file writes it: a value that sat on one line stays on one line, anything else is
// two-space JSON starting at the key's own indentation.
function formatValue(value, was, indent) {
  if (!was.includes('\n') && !Array.isArray(value)) {
    if (value && typeof value === 'object') {
      const parts = Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);
      return parts.length ? `{ ${parts.join(', ')} }` : '{}';
    }
    return JSON.stringify(value);
  }
  return JSON.stringify(value, null, 2).split('\n').map((l, k) => (k ? indent + l : l)).join('\n');
}

// Replaces the value of each key in `changes` ({key: value}) in a JSON text, every other byte as it was. THROWS when a key is
// not in the file (the app edits settings that exist; it never adds a key).
export function setKeys(text, changes) {
  const spans = Object.keys(changes).map((k) => {
    const sp = keySpan(text, k);
    if (!sp) throw new Error(`site.config.json has no "${k}".`);
    return { k, ...sp };
  }).sort((x, y) => y.start - x.start);
  let out = text;
  for (const sp of spans) out = out.slice(0, sp.start) + formatValue(changes[sp.k], out.slice(sp.start, sp.end), sp.indent) + out.slice(sp.end);
  return out;
}

// The text with the value of every allowed key cut out: two texts that differ only inside those values have equal skeletons.
function skeleton(text, keys) {
  const spans = keys.map((k) => keySpan(text, k)).filter(Boolean).sort((x, y) => y.start - x.start);
  let out = text;
  for (const sp of spans) out = out.slice(0, sp.start) + out.slice(sp.end);
  return out;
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
export function resolveAuthor(text, entry, matchSlug = null, { keepPhoto = false } = {}) {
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
    // keepPhoto: the entry has no picture of its own (the person never uploaded one), so the site's stays
    for (const k of REMOVABLE) if (!Object.hasOwn(clean, k) && !(keepPhoto && (k === 'photo' || k === 'photoAlt'))) delete merged[k];
    next[at] = merged;
  } else {
    merged = clean;
    next.push(merged);
  }
  if (merged.photo) merged.photo = `assets/img/authors/${merged.slug}.webp`;
  const photo = merged.photo ?? null;
  if (same(next, list)) return { text, photo, slug: merged.slug };
  return { text: text.slice(0, span.start) + formatAuthors(next, span.indent) + text.slice(span.end), photo, slug: merged.slug };
}

export const mergeAuthor = (text, entry, matchSlug = null) => resolveAuthor(text, entry, matchSlug).text;

// ---------- content/categories.json: only the pictures of its entries ----------
// A position-aware reader of one JSON text (the file is hand-formatted, so a change is made in the text, not by writing the
// parsed value back). Nodes: { t: 'o' | 'a' | 's' | 'x', start, end, props? (objects: [{ key, node }]), items? (arrays) }.
const MAX_DEPTH = 12;
function scanJson(text) {
  let i = 0;
  const n = text.length;
  const bad = () => new Error('json');
  const ws = () => { while (i < n && /\s/.test(text[i])) i++; };
  const str = () => {
    const start = i;
    i++;
    while (i < n && text[i] !== '"') { if (text[i] === '\\') i++; i++; }
    if (i >= n) throw bad();
    i++;
    return { start, end: i };
  };
  const val = (depth) => {
    if (depth > MAX_DEPTH) throw bad();
    ws();
    const start = i;
    const c = text[i];
    if (c === '{') {
      i++;
      const props = [];
      ws();
      if (text[i] === '}') { i++; return { t: 'o', start, end: i, props }; }
      for (;;) {
        ws();
        if (text[i] !== '"') throw bad();
        const k = str();
        ws();
        if (text[i] !== ':') throw bad();
        i++;
        props.push({ key: JSON.parse(text.slice(k.start, k.end)), node: val(depth + 1) });
        ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === '}') { i++; break; }
        throw bad();
      }
      return { t: 'o', start, end: i, props };
    }
    if (c === '[') {
      i++;
      const items = [];
      ws();
      if (text[i] === ']') { i++; return { t: 'a', start, end: i, items }; }
      for (;;) {
        items.push(val(depth + 1));
        ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ']') { i++; break; }
        throw bad();
      }
      return { t: 'a', start, end: i, items };
    }
    if (c === '"') return { t: 's', ...str() };
    while (i < n && !/[,}\]\s]/.test(text[i])) i++;
    if (i === start) throw bad();
    return { t: 'x', start, end: i };
  };
  const root = val(0);
  ws();
  if (i !== n) throw bad();
  return root;
}

// Every entry of categories.json (categories, their labels, their sections) that has a string "image": a Map from its address
// ("educational", "educational/results", "educational/results/csee") to { value, start, end } (the string's span in the text).
// THROWS when the text is not the expected list of objects.
export function categoryImages(text) {
  const root = scanJson(text);
  if (root.t !== 'a') throw new Error('categories');
  const out = new Map();
  const walk = (arr, prefix) => {
    for (const node of arr.items) {
      if (node.t !== 'o') throw new Error('categories');
      const prop = (k) => node.props.find((p) => p.key === k)?.node;
      const slugNode = prop('slug');
      if (!slugNode || slugNode.t !== 's') throw new Error('categories');
      const slug = JSON.parse(text.slice(slugNode.start, slugNode.end));
      const path = prefix ? `${prefix}/${slug}` : slug;
      const img = prop('image');
      if (img && img.t === 's') out.set(path, { value: JSON.parse(text.slice(img.start, img.end)), start: img.start, end: img.end });
      for (const k of ['labels', 'sections']) {
        const child = prop(k);
        if (child && child.t === 'a') walk(child, path);
      }
    }
  };
  walk(root, '');
  return out;
}

// The text with the given entries' pictures replaced ({ address: new path }); every other byte as it was. THROWS when an
// address has no picture.
export function setCategoryImages(text, changes) {
  const found = categoryImages(text);
  const spans = Object.keys(changes).map((a) => {
    const f = found.get(a);
    if (!f) throw new Error(`categories.json has no picture at "${a}".`);
    return { ...f, to: changes[a] };
  }).sort((x, y) => y.start - x.start);
  let out = text;
  for (const sp of spans) out = out.slice(0, sp.start) + JSON.stringify(sp.to) + out.slice(sp.end);
  return out;
}

// The text with ONE string inside a top-level object replaced (obj[sub] = value), every other byte as it was, whatever the
// file's own indentation. THROWS when the object or its string is not there.
export function setObjectString(text, key, sub, value) {
  const root = scanJson(text);
  const obj = root.t === 'o' ? root.props.find((p) => p.key === key)?.node : null;
  const str = obj && obj.t === 'o' ? obj.props.find((p) => p.key === sub)?.node : null;
  if (!str || str.t !== 's') throw new Error(`site.config.json has no "${key}.${sub}".`);
  return text.slice(0, str.start) + JSON.stringify(value) + text.slice(str.end);
}

// The text with every "image" string of every entry cut out.
function categoriesSkeleton(text) {
  const spans = [...categoryImages(text).values()].sort((x, y) => y.start - x.start);
  let out = text;
  for (const sp of spans) out = out.slice(0, sp.start) + out.slice(sp.end);
  return out;
}

// categories.json may change only the pictures of existing entries: the file outside those strings is byte for byte as it was,
// and each picture that changed is a hero or page WebP added in this same commit.
function categoriesOk(before, after, added) {
  if (typeof before !== 'string' || typeof after !== 'string') return false;
  try {
    if (categoriesSkeleton(before) !== categoriesSkeleton(after)) return false;
    JSON.parse(after);
    const was = categoryImages(before);
    const now = categoryImages(after);
    if (was.size !== now.size) return false;
    for (const [addr, v] of now) {
      const old = was.get(addr);
      if (!old) return false;
      if (v.value !== old.value && !(HERO_PATH_RE.test(v.value) && added.has(v.value))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

// ---------- content/categories.json: descriptions, short names and new labels (the "categories" settings group) ----------

// Every entry of the file by its address, as a node of the text: Map address -> object node. THROWS like categoryImages.
function categoryNodes(text) {
  const root = scanJson(text);
  if (root.t !== 'a') throw new Error('categories');
  const out = new Map();
  const walk = (arr, prefix) => {
    for (const node of arr.items) {
      if (node.t !== 'o') throw new Error('categories');
      const slugNode = node.props.find((p) => p.key === 'slug')?.node;
      if (!slugNode || slugNode.t !== 's') throw new Error('categories');
      const addr = (prefix ? `${prefix}/` : '') + JSON.parse(text.slice(slugNode.start, slugNode.end));
      if (out.has(addr)) throw new Error('categories');
      out.set(addr, node);
      for (const k of ['labels', 'sections']) {
        const child = node.props.find((p) => p.key === k)?.node;
        if (child && child.t === 'a') walk(child, addr);
      }
    }
  };
  walk(root, '');
  return out;
}

// The text with the given edits made, every other byte as it was (the file is hand-formatted):
//   texts:  [{ addr, key, value }]  the string `key` ("description", "short") of the entry at `addr` becomes `value`;
//   labels: [{ category, entry }]   `entry` is written as the last label of that category, in the file's own layout (two more
//                                   spaces than the line that opens the list, one key a line).
// THROWS when an entry, its string or a category's "labels" list is not there.
export function applyCategoryEdits(text, { texts = [], labels = [] } = {}) {
  let out = text;
  if (texts.length) {
    const nodes = categoryNodes(out);
    const spans = texts.map((t) => {
      const str = nodes.get(t.addr)?.props.find((p) => p.key === t.key)?.node;
      if (!str || str.t !== 's') throw new Error(`categories.json has no "${t.key}" at "${t.addr}".`);
      return { start: str.start, end: str.end, to: JSON.stringify(t.value) };
    }).sort((x, y) => y.start - x.start);
    for (let i = 1; i < spans.length; i++) if (spans[i].start === spans[i - 1].start) throw new Error('categories.json: one text changed twice.');
    for (const sp of spans) out = out.slice(0, sp.start) + sp.to + out.slice(sp.end);
  }
  const nl = out.includes('\r\n') ? '\r\n' : '\n';
  for (const { category, entry } of labels) {
    const arr = categoryNodes(out).get(category)?.props.find((p) => p.key === 'labels')?.node;
    if (!arr || arr.t !== 'a' || category.includes('/')) throw new Error(`categories.json has no "labels" list at "${category}".`);
    const lineStart = out.lastIndexOf('\n', arr.start) + 1;
    const indent = /^[ \t]*/.exec(out.slice(lineStart, arr.start))[0];
    const body = JSON.stringify(entry, null, 2).split('\n').map((l) => `${indent}  ${l}`).join(nl);
    if (arr.items.length) {
      const last = arr.items[arr.items.length - 1];
      out = `${out.slice(0, last.end)},${nl}${body}${out.slice(last.end)}`;
    } else {
      out = `${out.slice(0, arr.start)}[${nl}${body}${nl}${indent}]${out.slice(arr.end)}`;
    }
  }
  return out;
}

// The "categories" settings group: the new file is the old one with ONLY descriptions and short names of existing entries
// changed and labels added at the end of a category (categoryDiff: no slug, name, picture, order or key moves, nothing is
// removed), and it is byte for byte what applyCategoryEdits writes for exactly those changes (so no other byte moved).
function categoriesEditOk(before, after) {
  if (typeof before !== 'string' || typeof after !== 'string') return false;
  try {
    const diff = categoryDiff(JSON.parse(before), JSON.parse(after));
    return Boolean(diff) && applyCategoryEdits(before, diff) === after;
  } catch {
    return false;
  }
}

// pageHeroes: the same keys as before, and each value that changed is a hero or page WebP added in this same commit.
function heroesOk(was, now, added) {
  if (!was || typeof was !== 'object' || Array.isArray(was) || !now || typeof now !== 'object' || Array.isArray(now)) return false;
  const a = Object.keys(was);
  const b = Object.keys(now);
  if (a.length !== b.length || !a.every((k) => Object.hasOwn(now, k))) return false;
  return b.every((k) => now[k] === was[k] || (typeof now[k] === 'string' && HERO_PATH_RE.test(now[k]) && added.has(now[k])));
}

function configOk(before, after, added = new Set()) {
  if (typeof before !== 'string' || typeof after !== 'string') return false;
  const allowed = ['authors', ...SETTING_KEYS];
  const a = authorsSpan(before);
  const b = authorsSpan(after);
  if (!a || !b) return false;
  // outside the allowed keys' values the file is byte for byte as it was, and the same keys are present
  if (skeleton(before, allowed) !== skeleton(after, allowed)) return false;
  if (allowed.some((k) => Boolean(keySpan(before, k)) !== Boolean(keySpan(after, k)))) return false;
  try {
    const parsed = JSON.parse(after);
    const was0 = JSON.parse(before);
    for (const k of SETTING_KEYS) {
      if (Object.hasOwn(parsed, k) && JSON.stringify(parsed[k]) !== JSON.stringify(was0[k])) {
        if (!settingShapeOk(k, parsed[k])) return false;
        if (k === 'pageHeroes' && !heroesOk(was0[k], parsed[k], added)) return false;
      }
    }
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

// A page change: the slug is in the editable set, both files have a front matter block and the two blocks are the same bytes, and
// the new body passes the page rules against the old one (tokens, tags, addresses, ids).
function pageOk(slug, before, after) {
  if (!editableSlug(slug) || typeof before !== 'string' || typeof after !== 'string') return false;
  const was = splitPage(before);
  const now = splitPage(after);
  return Boolean(was && now && was.head === now.head && checkPageBody(was.body, now.body).ok);
}

const hasApp = (text) => typeof text === 'string' && parseFrontMatter(text).data.app !== undefined;

// THROWS Error('blocked: <path>') for any addition or deletion outside the allowed paths, a post file whose front
// matter has app: (as written, or as it is now: before.files maps a path to its current text), a post file deleted
// without its current text in before.files, or a site.config.json that differs from before.siteConfig outside
// "authors" (or renames, drops or repeats an author slug).
// content/categories.json: only the pictures of its entries (with their bytes in the same commit), or, with
// before.categoriesEdit === true, only its texts and new labels, alone in the commit (see categoriesEditOk).
export function guardChange(additions, deletions, before = {}) {
  const pre = (p) => (before.files instanceof Map ? before.files.get(p) : before.files?.[p]);
  const added = new Set(additions.map((a) => a?.path).filter((p) => typeof p === 'string'));
  for (const a of additions) {
    const path = a?.path;
    if (typeof path !== 'string' || !ADD_OK.some((re) => re.test(path)) || pathReserved(path)) throw blocked(path);
    const kind = kindOfPath(path);
    if (kind) {
      // a site picture or video file: its bytes must be what the name says, within its ceiling (the Worker's own check, not the app's)
      const bytes = decodeBytes(a.contents);
      if (!bytes || !checkMedia(kind, bytes).ok) throw blocked(path);
    } else if (path === CONFIG) {
      if (!configOk(before.siteConfig, decode(a.contents), added)) throw blocked(path);
    } else if (path === CATEGORIES) {
      // before.categoriesEdit: set only by the categories settings route (site-categories.js). Then the file is alone in its commit
      // and may change its texts and gain labels; from every other route it may change nothing but an entry's picture.
      const ok = before.categoriesEdit === true
        ? additions.length === 1 && deletions.length === 0 && categoriesEditOk(before.categoriesText, decode(a.contents))
        : categoriesOk(before.categoriesText, decode(a.contents), added);
      if (!ok) throw blocked(path);
    } else if (pageSlugOfPath(path)) {
      if (!pageOk(pageSlugOfPath(path), pre(path), decode(a.contents))) throw blocked(path);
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
