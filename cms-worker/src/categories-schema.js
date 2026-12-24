// What the app may change in content/categories.json beside its pictures (those are site-pictures.js): the DESCRIPTION of a
// category, label or section, the SHORT menu name of a label or section that already has one, and a NEW LABEL at the end of a
// category. Pure (no Worker imports), so guards.js (the last line of defence before a commit) and site-categories.js (the
// routes) read the same rules.
//
// Never from here, because each is an address or decides one: a slug (/category/<category>/<label>/, a post's "category:" and
// "label:" front matter, /post/<category>/<label>/<slug>/), a name (the menus, page titles and link previews print it, and the
// posts list finds a live post's category by the name in data/search.json), a picture, the order (the file's own order is the
// menu's), "search", a new category (needs a picture and an icon in the templates) and a new section (the build refuses one
// without its own picture file). Nothing is ever removed: a label or category that posts name would stop the build.
import { slugify } from '../../scripts/lib/markdown.mjs';

const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const chars = (s) => [...s].length;
const isPlain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const tidy = (s) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();

export const CATEGORY_LIMITS = Object.freeze({
  description: Object.freeze([20, 200]), // shortest and longest, in characters
  short: Object.freeze([2, 24]),
  name: Object.freeze([2, 40]),
  labelsPerCategory: 12,
  addPerSave: 5,
});
const SLUG_MAX = 40;
const TEXT_LABEL = { description: 'Description', short: 'Short name', name: 'Name' };
export const TEXT_KEYS = Object.freeze(['description', 'short']);
/** The keys of a label this route writes, in the file's own order. */
export const NEW_LABEL_KEYS = Object.freeze(['name', 'slug', 'description']);
const CHILD = ['labels', 'sections']; // the list under an entry of depth 0 and of depth 1

/** The address part a label's name gives, by the site's own rule (scripts/lib/markdown.mjs slugify); '' when it gives none. */
export const labelSlug = (name) => (typeof name === 'string' ? slugify(tidy(name)) : '');

function text(raw, key, fields, at) {
  const label = TEXT_LABEL[key];
  const [min, max] = CATEGORY_LIMITS[key];
  if (typeof raw !== 'string') return (fields[at] = `${label} must be text.`), null;
  if (HIDDEN.test(raw.replace(/[\n\t]/g, ' '))) return (fields[at] = `${label} has hidden characters.`), null;
  const t = tidy(raw);
  if (/[<>]/.test(t)) return (fields[at] = `${label} cannot hold < or >.`), null;
  if (chars(t) < min) return (fields[at] = `${label} needs at least ${min} characters.`), null;
  if (chars(t) > max) return (fields[at] = `${label} can have at most ${max} characters.`), null;
  return t;
}

const entries = (list) => (Array.isArray(list) ? list.filter((e) => isPlain(e) && typeof e.slug === 'string') : []);

/** Every slug of the file (categories, labels, sections): a new label's slug is none of them. */
export function allSlugs(list) {
  const out = new Set();
  const walk = (l) => { for (const e of entries(l)) { out.add(e.slug); walk(e.labels); walk(e.sections); } };
  walk(list);
  return out;
}

// One entry as the form shows it: the slug and name (never changed here), the description, the short name when the file has one.
function shown(e, depth) {
  const out = { slug: e.slug, name: String(e.name ?? e.slug), description: typeof e.description === 'string' ? e.description : '' };
  if (typeof e.short === 'string') out.short = e.short;
  if (depth < 2) out[CHILD[depth]] = entries(e[CHILD[depth]]).map((x) => shown(x, depth + 1));
  return out;
}

/** What GET shows and what `rev` fingerprints: { categories: [{ slug, name, description, labels: [{ slug, name, description,
 * short?, sections: [{ slug, name, description, short? }] }] }] }. */
export const readCategories = (list) => ({ categories: entries(list).map((c) => shown(c, 0)) });

/** Checks what the form sent against the parsed file. ctx: { reserved: Set of addresses a label may never take, taken: Set of
 * slugs in use elsewhere (live posts and their old addresses) }. Entries are found by their slug; one that is not sent stays as
 * it is; a text equal to the file's is never judged. Returns { texts: [{ addr, key, value }], labels: [{ category, entry }],
 * fields } where fields names every refusal by the place it was sent at ("categories.0.labels.2.description"). */
export function checkCategories(input, list, ctx = {}) {
  const fields = {};
  const texts = [];
  const labels = [];
  if (!isPlain(input) || !Array.isArray(input.categories) || input.categories.length > 100) return { texts, labels, fields: { categories: 'The list could not be read.' } };
  const used = allSlugs(list);

  const oneText = (sent, cur, key, addr, at) => {
    if (!Object.hasOwn(sent, key) || sent[key] === cur[key]) return;
    if (typeof cur[key] !== 'string') {
      // the file has no such text for this entry: nothing to change (an empty value asks for nothing)
      if (sent[key] !== '' && sent[key] != null) fields[`${at}.${key}`] = key === 'short' ? 'This entry has no short name.' : 'This entry has no description.';
      return;
    }
    const t = text(sent[key], key, fields, `${at}.${key}`);
    if (t !== null && t !== cur[key]) texts.push({ addr, key, value: t });
  };

  // existing entries of one list, by slug; `fresh(sent, k, at)` takes an entry that names no slug (a new one), when the list allows it
  const walk = (sentList, curList, prefix, depth, at, fresh) => {
    const seen = new Set();
    sentList.forEach((sent, k) => {
      const here = `${at}.${k}`;
      const what = ['category', 'label', 'section'][depth];
      if (!isPlain(sent)) { fields[here] = `This ${what} could not be read.`; return; }
      if (sent.slug === undefined || sent.slug === null || sent.slug === '') {
        if (fresh) fresh(sent, k, here);
        else fields[here] = `This ${what} is not on the site.`;
        return;
      }
      const cur = entries(curList).find((e) => e.slug === sent.slug);
      if (!cur) { fields[here] = `This ${what} is not on the site.`; return; }
      if (seen.has(cur.slug)) { fields[here] = `This ${what} is listed twice.`; return; }
      seen.add(cur.slug);
      const addr = prefix ? `${prefix}/${cur.slug}` : cur.slug;
      for (const key of TEXT_KEYS) oneText(sent, cur, key, addr, here);
      if (depth >= 2 || !Object.hasOwn(sent, CHILD[depth])) return;
      const child = sent[CHILD[depth]];
      if (!Array.isArray(child) || child.length > 100) { fields[`${here}.${CHILD[depth]}`] = 'The list could not be read.'; return; }
      if (depth === 0) {
        const names = new Set(entries(cur.labels).map((l) => tidy(String(l.name ?? '')).toLowerCase()));
        let count = entries(cur.labels).length;
        walk(child, cur.labels, addr, 1, `${here}.labels`, (nl, j, where) => {
          const name = text(nl.name ?? '', 'name', fields, `${where}.name`);
          const description = text(nl.description ?? '', 'description', fields, `${where}.description`);
          if (name === null) return;
          const slug = labelSlug(name);
          if (!slug || !SLUG.test(slug)) { fields[`${where}.name`] = 'Name needs letters or numbers.'; return; }
          if (chars(slug) > SLUG_MAX) { fields[`${where}.name`] = 'Name is too long for an address.'; return; }
          if (names.has(name.toLowerCase())) { fields[`${where}.name`] = 'This category already has a label with that name.'; return; }
          if (used.has(slug) || ctx.taken?.has(slug)) { fields[`${where}.name`] = 'That name is already used on the site.'; return; }
          if (slug === 'page' || ctx.reserved?.has(slug)) { fields[`${where}.name`] = 'That name cannot be used: the site keeps its address for itself.'; return; }
          names.add(name.toLowerCase());
          used.add(slug);
          count += 1;
          if (count > CATEGORY_LIMITS.labelsPerCategory) { fields[`${here}.labels`] = `A category can have at most ${CATEGORY_LIMITS.labelsPerCategory} labels.`; return; }
          if (description !== null) labels.push({ category: cur.slug, entry: { name, slug, description } });
        });
      } else {
        walk(child, cur.sections, addr, 2, `${here}.sections`, null);
      }
    });
  };
  walk(input.categories, list, '', 0, 'categories', null);
  if (labels.length > CATEGORY_LIMITS.addPerSave) fields.categories = `Add at most ${CATEGORY_LIMITS.addPerSave} labels at a time.`;
  return { texts, labels, fields };
}

// ---------- the guard's own, separate check (shape only; the route ran checkCategories first) ----------

/** A text a commit may write for "description" or "short". */
export const textShapeOk = (key, v) => TEXT_KEYS.includes(key) && typeof v === 'string' && v.length >= 1 && v.length <= 600 && !/[<>]/.test(v) && !HIDDEN.test(v);

/** A label a commit may add: exactly name, slug and description, the slug being the name's own, and not "page". */
export function newLabelShapeOk(e) {
  if (!isPlain(e)) return false;
  const keys = Object.keys(e);
  if (keys.length !== NEW_LABEL_KEYS.length || !NEW_LABEL_KEYS.every((k, i) => keys[i] === k)) return false;
  if (typeof e.name !== 'string' || typeof e.slug !== 'string' || !textShapeOk('description', e.description)) return false;
  if (e.name.length < 1 || e.name.length > 120 || /[<>]/.test(e.name) || HIDDEN.test(e.name)) return false;
  return SLUG.test(e.slug) && e.slug.length <= SLUG_MAX && e.slug !== 'page' && labelSlug(e.name) === e.slug;
}

/** What changed from `was` to `now` (two parsed files), when it is only what this module allows: { texts, labels } in the
 * shape applyCategoryEdits takes, or null for anything else (a slug, name, picture, order, key, removal, new category or section). */
export function categoryDiff(was, now) {
  if (!Array.isArray(was) || !Array.isArray(now)) return null;
  const texts = [];
  const labels = [];
  const used = allSlugs(was);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const walk = (a, b, prefix, depth, owner) => {
    if (!Array.isArray(a) || !Array.isArray(b) || b.length < a.length) return false;
    if (b.length > a.length && depth !== 1) return false;
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      const y = b[i];
      if (!isPlain(x) || !isPlain(y) || typeof x.slug !== 'string') return false;
      const kx = Object.keys(x);
      const ky = Object.keys(y);
      if (kx.length !== ky.length || !kx.every((k, n) => ky[n] === k)) return false;
      const addr = prefix ? `${prefix}/${x.slug}` : x.slug;
      for (const k of kx) {
        if (depth < 2 && k === CHILD[depth] && Array.isArray(x[k])) {
          if (!walk(x[k], y[k], addr, depth + 1, x.slug)) return false;
        } else if (!same(x[k], y[k])) {
          if (!TEXT_KEYS.includes(k) || typeof x[k] !== 'string' || !textShapeOk(k, y[k])) return false;
          texts.push({ addr, key: k, value: y[k] });
        }
      }
    }
    for (let i = a.length; i < b.length; i++) {
      const e = b[i];
      if (!newLabelShapeOk(e) || used.has(e.slug)) return false;
      used.add(e.slug);
      labels.push({ category: owner, entry: { name: e.name, slug: e.slug, description: e.description } });
    }
    return depth !== 1 || b.length <= Math.max(a.length, CATEGORY_LIMITS.labelsPerCategory);
  };
  return walk(was, now, '', 0, null) ? { texts, labels } : null;
}
