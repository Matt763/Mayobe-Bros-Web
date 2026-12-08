// The last line of defence before any commit: guardChange() refuses every path the CMS may not touch, and
// site.config.json changes outside its "authors" array. Also the text-level authors merge used by publish, which keeps
// every other byte of site.config.json as it is (the file is hand-formatted, with blank lines between sections).
import { parseFrontMatter } from '../../scripts/lib/frontmatter.mjs';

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

// site.config.json text with `entry` merged into "authors": the existing entry for that slug (matchSlug, else
// entry.slug) keeps every key and its order, and only the keys entry carries are overwritten; with no such entry,
// entry is added at the end. Nothing else in the text changes; when the merge changes nothing the SAME text is
// returned (zero diff). THROWS when the file has no authors array.
export function mergeAuthor(text, entry, matchSlug = null) {
  const span = authorsSpan(text);
  if (!span) throw new Error('site.config.json has no "authors" list.');
  const list = JSON.parse(text.slice(span.start, span.end));
  if (!Array.isArray(list)) throw new Error('site.config.json "authors" is not a list.');
  const clean = Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined));
  const key = matchSlug || clean.slug;
  const at = list.findIndex((a) => a && typeof a === 'object' && a.slug === key);
  const next = list.slice();
  if (at >= 0) next[at] = { ...list[at], ...clean };
  else next.push(clean);
  if (same(next, list)) return text;
  return text.slice(0, span.start) + formatAuthors(next, span.indent) + text.slice(span.end);
}

function configOk(before, after) {
  if (typeof before !== 'string' || typeof after !== 'string') return false;
  const a = authorsSpan(before);
  const b = authorsSpan(after);
  if (!a || !b) return false;
  if (before.slice(0, a.start) !== after.slice(0, b.start) || before.slice(a.end) !== after.slice(b.end)) return false;
  try {
    const parsed = JSON.parse(after);
    const list = JSON.parse(after.slice(b.start, b.end));
    return Array.isArray(list) && list.every((x) => x && typeof x === 'object' && !Array.isArray(x)) && Array.isArray(parsed.authors);
  } catch {
    return false;
  }
}

// THROWS Error('blocked: <path>') for any addition or deletion outside the allowed paths, a post file whose front
// matter has app:, or a site.config.json that differs from before.siteConfig outside "authors".
export function guardChange(additions, deletions, before = {}) {
  for (const a of additions) {
    const path = a?.path;
    if (typeof path !== 'string' || !ADD_OK.some((re) => re.test(path))) throw blocked(path);
    if (path === CONFIG) {
      if (!configOk(before.siteConfig, decode(a.contents))) throw blocked(path);
    } else if (path.endsWith('.md')) {
      const text = decode(a.contents);
      if (text === null || parseFrontMatter(text).data.app !== undefined) throw blocked(path);
    }
  }
  for (const path of deletions) {
    if (typeof path !== 'string' || !DELETE_OK.some((re) => re.test(path))) throw blocked(path);
  }
}
