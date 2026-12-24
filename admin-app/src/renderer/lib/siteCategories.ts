// Categories and labels of the first website (the settings group "categories"; the server side is
// site/cms-worker/src/site-categories.js and categories-schema.js). What can change here: the description of a category, label
// or section, the short menu name of an entry that already has one, and a NEW label at the end of a category. A name and an
// address never change: articles' addresses are made of them. This file reads the answers, keeps the form, counts what
// changed and applies the server's own text rules before anything is sent (the server checks again and decides).
// Pure, so the unit tests run in Node. Wording rules apply.
import { slugify } from '@site/markdown.mjs';

export interface Section { slug: string; name: string; description: string; short?: string }
/** A label the website has carries its address (`slug`); one added in the form has only its name and description. */
export interface Label { slug?: string; name: string; description: string; short?: string; sections: Section[] }
export interface Category { slug: string; name: string; description: string; labels: Label[] }
export interface CategoryValues { categories: Category[] }
export interface CategoryLimits { description: [number, number]; short: [number, number]; name: [number, number]; labelsPerCategory: number; addPerSave: number }
export interface CategoriesGroup { values: CategoryValues; rev: string; limits: CategoryLimits; counts: Record<string, number> }

/** categories-schema.js CATEGORY_LIMITS, used until the server's own answer says. */
export const DEFAULT_LIMITS: CategoryLimits = Object.freeze({ description: [20, 200], short: [2, 24], name: [2, 40], labelsPerCategory: 12, addPerSave: 5 }) as CategoryLimits;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SLUG_MAX = 40;
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const FIELD_LABEL = { description: 'Description', short: 'Short name', name: 'Name' } as const;
export type TextKey = keyof typeof FIELD_LABEL;

export const CATEGORIES_TEXT = Object.freeze({
  tab: 'Categories and labels',
  title: 'Categories and labels',
  lead: 'What each category, label and section says about itself on its page and in search results.',
  fixed: 'Names and addresses cannot change here: the addresses of articles are made of them.',
  labels: 'Labels',
  sections: 'Sections',
  noLabels: 'No labels yet.',
  addLabel: 'Add label',
  add: 'Add',
  cancel: 'Cancel',
  newTag: 'New',
  changedTag: 'Changed',
  newName: 'Label name',
  newDescription: 'Description',
  addHint: 'Enter adds the label to this form. Escape cancels. Nothing is published until you save.',
  willBe: (path: string) => `Its address will be ${path}`,
  newNote: 'A new label is offered in the editor as soon as it is published. Its page appears with its first article.',
  description: 'Description',
  short: 'Short name in the menu',
  notShown: 'Not shown yet: no articles',
  save: 'Save and publish',
  saving: 'Saving…',
  noChanges: 'No changes yet',
  changes: (n: number) => `${n} change${n === 1 ? '' : 's'} not published`,
  unchanged: 'Nothing changed. The website already has these values.',
  useLive: 'Use the live values',
  conflict: 'The categories changed on the website after you opened them. Take the live values, then make your changes again.',
  added: (names: string[]) => (names.length === 1 ? `The label ${names[0]} was added.` : `${names.length} labels were added: ${names.join(', ')}.`),
});

const isObj = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const tidy = (s: string): string => s.normalize('NFKC').replace(/\s+/g, ' ').trim();
const chars = (s: string): number => [...s].length;

/** The address part a label's name gives, by the website's own rule (categories-schema.js labelSlug); '' when it gives none. */
export const labelSlug = (name: string): string => (typeof name === 'string' ? (slugify(tidy(name)) as string) : '');

/** Where an entry's page is on the website: /category/<category>/, /category/<category>/<label>/ and so on. */
export const pathOf = (...slugs: string[]): string => `/category/${slugs.join('/')}/`;
/** The key of an entry in `counts` ("educational", "educational/study-tips"). */
export const addrOf = (...slugs: string[]): string => slugs.join('/');

/** "12 articles", "1 article", or the line for a page the website does not show yet. */
export function countLine(counts: Record<string, number>, addr: string): string {
  const n = Object.hasOwn(counts, addr) ? counts[addr] : 0;
  if (!n) return CATEGORIES_TEXT.notShown;
  return n === 1 ? '1 article' : `${n.toLocaleString('en-US')} articles`;
}

function asSection(v: Record<string, unknown>): Section | null {
  if (typeof v.slug !== 'string' || !SLUG_RE.test(v.slug)) return null;
  const out: Section = { slug: v.slug, name: str(v.name) || v.slug, description: str(v.description) };
  if (typeof v.short === 'string') out.short = v.short;
  return out;
}

/** The values as the server sends them, read defensively; an entry without an address is left out. */
export function asValues(v: unknown): CategoryValues | null {
  if (!isObj(v) || !Array.isArray(v.categories)) return null;
  const categories: Category[] = [];
  for (const c of list(v.categories)) {
    const head = asSection(c);
    if (!head) continue;
    const labels: Label[] = [];
    for (const l of list(c.labels)) {
      const lh = asSection(l);
      if (lh) labels.push({ ...lh, sections: list(l.sections).map(asSection).filter((s): s is Section => s !== null) });
    }
    categories.push({ slug: head.slug, name: head.name, description: head.description, labels });
  }
  return { categories };
}

function asLimits(v: unknown): CategoryLimits {
  if (!isObj(v)) return DEFAULT_LIMITS;
  const pair = (x: unknown, d: [number, number]): [number, number] =>
    Array.isArray(x) && x.length === 2 && x.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 2000) && x[0] <= x[1] ? [x[0], x[1]] : d;
  const whole = (x: unknown, d: number): number => (typeof x === 'number' && Number.isSafeInteger(x) && x > 0 && x <= 100 ? x : d);
  return {
    description: pair(v.description, DEFAULT_LIMITS.description), short: pair(v.short, DEFAULT_LIMITS.short), name: pair(v.name, DEFAULT_LIMITS.name),
    labelsPerCategory: whole(v.labelsPerCategory, DEFAULT_LIMITS.labelsPerCategory), addPerSave: whole(v.addPerSave, DEFAULT_LIMITS.addPerSave),
  };
}

/** The group "categories" of GET /v1/site/settings, or null when the server did not offer it (another role, an older server). */
export function asCategoriesGroup(data: unknown): CategoriesGroup | null {
  const g = isObj(data) && isObj(data.groups) ? data.groups.categories : null;
  if (!isObj(g) || typeof g.rev !== 'string' || !/^[0-9a-f]{8,64}$/.test(g.rev)) return null;
  const values = asValues(g.values);
  if (!values) return null;
  const counts: Record<string, number> = {};
  if (isObj(g.counts)) for (const [k, n] of Object.entries(g.counts)) if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && /^[a-z0-9/-]{1,200}$/.test(k)) counts[k] = n;
  return { values, rev: g.rev, limits: asLimits(g.limits), counts };
}

/** The form's own copy of the values (texts and lists only, so it is copied as such: the page's own state cannot be cloned). */
export const formOf = (values: CategoryValues): CategoryValues => JSON.parse(JSON.stringify(values)) as CategoryValues;

const texts = (e: { description: string; short?: string }): Record<string, string> => (typeof e.short === 'string' ? { description: e.description, short: e.short } : { description: e.description });

/** What a save sends: every entry by its address with its texts (a short name only where there is one), and each new label as
 * its name and description. The position of every entry is the form's, so the server's field errors point back into the form. */
export function valuesOf(form: CategoryValues): { categories: unknown[] } {
  return {
    categories: form.categories.map((c) => ({
      slug: c.slug,
      description: c.description,
      labels: c.labels.map((l) =>
        l.slug
          ? { slug: l.slug, ...texts(l), sections: l.sections.map((s) => ({ slug: s.slug, ...texts(s) })) }
          : { name: tidy(l.name), description: tidy(l.description) }),
    })),
  };
}

/** Why this text cannot be saved ('' when it can): the server's own rule (categories-schema.js `text`). */
export function textProblem(key: TextKey, value: string, limits: CategoryLimits = DEFAULT_LIMITS): string {
  const label = FIELD_LABEL[key];
  const [min, max] = limits[key];
  if (HIDDEN.test(value.replace(/[\n\t]/g, ' '))) return `${label} has hidden characters.`;
  const t = tidy(value);
  if (/[<>]/.test(t)) return `${label} cannot hold < or >.`;
  if (chars(t) < min) return `${label} needs at least ${min} characters.`;
  if (chars(t) > max) return `${label} can have at most ${max} characters.`;
  return '';
}

/** How long the text is as the server counts it. */
export const lengthOf = (value: string): number => chars(tidy(value));

type Entry = { slug?: string; description: string; short?: string };
type Visit = (was: Entry | null, now: Entry, at: string) => void;
// every entry of the form beside the one the website has (null for a new label), with the place the server names it by
function walk(saved: CategoryValues, form: CategoryValues, visit: Visit): void {
  form.categories.forEach((c, i) => {
    const wc = saved.categories.find((x) => x.slug === c.slug) ?? null;
    visit(wc, c, `categories.${i}`);
    c.labels.forEach((l, j) => {
      const wl = l.slug ? wc?.labels.find((x) => x.slug === l.slug) ?? null : null;
      visit(wl, l, `categories.${i}.labels.${j}`);
      l.sections.forEach((s, k) => visit(wl?.sections.find((x) => x.slug === s.slug) ?? null, s, `categories.${i}.labels.${j}.sections.${k}`));
    });
  });
}

/** Whether this text differs from the website's. */
const differs = (was: Entry | null, now: Entry, key: 'description' | 'short'): boolean => !!was && typeof was[key] === 'string' && now[key] !== was[key];

/** How many things a save would change: each changed text, and each new label. */
export function categoryChanges(saved: CategoryValues, form: CategoryValues): number {
  let n = 0;
  walk(saved, form, (was, now) => {
    if (!now.slug) n += 1;
    else n += (differs(was, now, 'description') ? 1 : 0) + (differs(was, now, 'short') ? 1 : 0);
  });
  return n;
}

/** The places that changed (the same names as the server's field errors, without the text's key): a row shows its mark from this. */
export function changedPlaces(saved: CategoryValues, form: CategoryValues): Set<string> {
  const out = new Set<string>();
  walk(saved, form, (was, now, at) => {
    if (!now.slug || differs(was, now, 'description') || differs(was, now, 'short')) out.add(at);
  });
  return out;
}

/** What would be refused, by the place the server names it ("categories.0.description", "categories.1.labels.2.short",
 * "categories.0.labels"). A text that is as the website has it is never judged, as on the server. */
export function categoryProblems(saved: CategoryValues, form: CategoryValues, limits: CategoryLimits = DEFAULT_LIMITS): Record<string, string> {
  const out: Record<string, string> = {};
  walk(saved, form, (was, now, at) => {
    if (!now.slug) return; // a new label was checked when it was added
    for (const key of ['description', 'short'] as const) {
      if (!differs(was, now, key)) continue;
      const p = textProblem(key, now[key] ?? '', limits);
      if (p) out[`${at}.${key}`] = p;
    }
  });
  let added = 0;
  form.categories.forEach((c, i) => {
    const fresh = c.labels.filter((l) => !l.slug).length;
    added += fresh;
    if (fresh && c.labels.length > limits.labelsPerCategory) out[`categories.${i}.labels`] = `A category can have at most ${limits.labelsPerCategory} labels.`;
  });
  if (added > limits.addPerSave) out.categories = `Add at most ${limits.addPerSave} labels at a time.`;
  return out;
}

/** Every address part the form holds (categories, labels, sections, and the new labels' own). */
export function slugsOf(form: CategoryValues): Set<string> {
  const out = new Set<string>();
  for (const c of form.categories) {
    out.add(c.slug);
    for (const l of c.labels) {
      out.add(l.slug || labelSlug(l.name));
      for (const s of l.sections) out.add(s.slug);
    }
  }
  return out;
}

/** Why this new label cannot be added to category `i` of the form ({} when it can): the server's own rules, as far as the app
 * can know them (an address a live article or a page of the website already has is refused by the server alone). */
export function newLabelProblems(name: string, description: string, form: CategoryValues, i: number, limits: CategoryLimits = DEFAULT_LIMITS): { name?: string; description?: string } {
  const out: { name?: string; description?: string } = {};
  const cat = form.categories[i];
  const d = textProblem('description', description, limits);
  if (d) out.description = d;
  const n = textProblem('name', name, limits);
  const slug = labelSlug(name);
  const added = form.categories.reduce((sum, c) => sum + c.labels.filter((l) => !l.slug).length, 0);
  if (n) out.name = n;
  else if (!slug || !SLUG_RE.test(slug)) out.name = 'Name needs letters or numbers.';
  else if (chars(slug) > SLUG_MAX) out.name = 'Name is too long for an address.';
  else if (cat?.labels.some((l) => tidy(l.name).toLowerCase() === tidy(name).toLowerCase())) out.name = 'This category already has a label with that name.';
  else if (slugsOf(form).has(slug)) out.name = 'That name is already used on the site.';
  else if (slug === 'page') out.name = 'That name cannot be used: the site keeps its address for itself.';
  else if (cat && cat.labels.length >= limits.labelsPerCategory) out.name = `A category can have at most ${limits.labelsPerCategory} labels.`;
  else if (added >= limits.addPerSave) out.name = `Add at most ${limits.addPerSave} labels at a time. Save these first.`;
  return out;
}

/** The label as the form keeps it until it is published. */
export const newLabel = (name: string, description: string): Label => ({ name: tidy(name), description: tidy(description), sections: [] });

export type CategoriesSaved = { state: 'unchanged' } | { state: 'published'; commit: string; added: string[] };

/** The save's answer, or null when it is not one. `added`: the names of the labels the website now has. */
export function asCategoriesSaved(data: unknown): CategoriesSaved | null {
  if (!isObj(data) || data.group !== 'categories') return null;
  if (data.state === 'unchanged') return { state: 'unchanged' };
  if (data.state !== 'published' || typeof data.commit !== 'string' || !/^[0-9a-f]{40}$/.test(data.commit)) return null;
  return { state: 'published', commit: data.commit, added: list(data.added).map((a) => str(a.name).slice(0, 80)).filter(Boolean) };
}
