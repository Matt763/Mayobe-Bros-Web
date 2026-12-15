// data/post-index.json: for every post file, its git blob id, its aliases and the pictures it uses. Written by the build
// (scripts/build.mjs); read by the admin CMS to check aliases and picture ownership without reading every post file.
// Shape: {"<slug>": {"b": "<git blob sha1>", "a": [aliases], "p": [picture paths], "u": "<author as written>"}}, slugs sorted,
// "a" and "p" left out when empty. No dependencies, no file access (the caller gives the parsed front matter and body).

const FIELDS = ['image', 'emailImage', 'heroImage'];
const BODY_PICTURE_RE = /assets\/posts\/([a-z0-9]+(?:-[a-z0-9]+)*\.webp)/g;
const local = (p) => String(p).replace(/^\//, '');

/** { a, p, u }: the author as written in the front matter ('' when none), the aliases (as the build reads them) and the local pictures a post uses (picture fields under assets/,
 * and every assets/posts/<name>.webp in the body), each sorted and without repeats. */
export function postRefs(data, body) {
  const raw = Array.isArray(data.aliases) ? data.aliases.map(String) : data.aliases ? [String(data.aliases)] : [];
  const a = [...new Set(raw.filter((x) => x !== ''))].sort();
  const p = new Set();
  for (const k of FIELDS) {
    const v = data[k] ? local(data[k]) : '';
    if (/^assets\//.test(v)) p.add(v);
  }
  for (const m of String(body ?? '').matchAll(BODY_PICTURE_RE)) p.add(`assets/posts/${m[1]}`);
  const u = typeof data.author === 'string' ? data.author.trim() : '';
  return { a, p: [...p].sort(), u };
}

/** The file's text: entries is [[slug, { b, a, p }], ...] in any order. */
export function postIndexJson(entries) {
  const out = {};
  for (const [slug, e] of [...entries].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))) {
    const v = { b: e.b };
    if (e.a?.length) v.a = e.a;
    if (e.p?.length) v.p = e.p;
    if (typeof e.u === 'string') v.u = e.u; // always written when known (even ''), so a file without it is an older build
    out[slug] = v;
  }
  return `${JSON.stringify(out)}\n`;
}
