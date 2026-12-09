// The editor's quality panel: the build's own checks (scripts/lib/validate.mjs checkPost and scripts/lib/lint.mjs
// lintPost on lintable(), exactly as scripts/build.mjs calls them, with the build's own messages) plus the writing
// guide's extras (docs/writing-guide.md: the three required sections, excerpt 120 to 160 characters, 3 to 5 tags,
// 1,200 to 2,200 words). Errors would stop the build; warnings must be fixed or justified. Saving is never blocked:
// a draft may be unfinished.
import { checkPost, lintable } from '@site/validate.mjs';
import { lintPost } from '@site/lint.mjs';

export const REQUIRED_SECTIONS = ['Common questions', 'What to do next', 'Sources and further reading'] as const;

/**
 * How many checks runChecks makes on an ordinary post (the "M" of "N of M checks passed"), counted rule by rule:
 * checkPost (scripts/lib/validate.mjs) 21: draft/featured flags, slug form, slug unique, title, date, category,
 * known category, known label, section, valid date, valid updated, date not in the future, excerpt there, excerpt
 * length, cover there, cover file, hero picture, hero alt, email picture, email alt, imageFocus;
 * lintPost (scripts/lib/lint.mjs) 18: too few words, too many words, reading grade, sentence length, AI phrases,
 * em dashes, sources section, external links, absolute links, picture alt missing, alt too long, cover alt,
 * percentages, story claims, income wording, old version, H2 headings, long paragraphs;
 * the writing guide 5: "Common questions", "What to do next", excerpt 120 to 160, 3 to 5 tags, 1,200 to 2,200 words.
 * Change it with those files.
 */
export const CHECK_TOTAL = 44;

export interface CheckSite {
  /** The draft's slug (the post file is <slug>.md). */
  slug: string;
  /** content/categories.json (GET /v1/site categories). */
  categories: unknown[];
  /** File names in assets/posts on the site (GET /v1/site assetNames). */
  assetNames: Iterable<string>;
  /** File names of this draft's own pictures (they become assets/posts/<name> at publish). */
  media: Iterable<string>;
  /** Slugs of every other post and open draft (a slug used twice is the build's error). */
  otherSlugs: Iterable<string>;
  now?: number;
}

export interface CheckResult {
  errors: string[];
  warnings: string[];
}

/** The fields of the form a message can point at; 'body' is the text editor. */
export type CheckField =
  | 'title' | 'slug' | 'date' | 'updated' | 'category' | 'label' | 'section' | 'excerpt' | 'metaTitle' | 'metaDescription'
  | 'image' | 'imageAlt' | 'imageFocus' | 'heroImage' | 'heroImageAlt' | 'emailImage' | 'emailImageAlt' | 'tags' | 'featured' | 'body';

export function runChecks(data: Record<string, unknown>, body: string, site: CheckSite): CheckResult {
  const assets = new Set(site.assetNames);
  for (const m of site.media) assets.add(m);
  // checkPost asks only about pictures in assets/; the catalog lists assets/posts, so other folders (assets/img/...)
  // are taken as present here and checked by the build itself.
  const exists = (rel: string) => {
    const m = /^assets\/posts\/([^/]+)$/.exec(rel);
    return m ? assets.has(m[1]) : true;
  };
  const seen = new Map<string, string>();
  for (const s of site.otherSlugs) seen.set(s, `${s}.md`);
  // the slug lives beside the front matter in a draft; checkPost reads it from data.slug or the file name
  const checked = checkPost({ ...data }, body, {
    file: `${site.slug}.md`,
    categories: site.categories,
    seen,
    exists,
    now: site.now ?? Date.now(),
    papersYears: {},
    resultsDataset: () => null,
    config: { resultsData: { datasets: {}, unavailable: [] } },
  }) as CheckResult;
  const errors = [...checked.errors];
  const warnings = [...checked.warnings];
  const post = lintable(data, body);
  for (const w of lintPost(post) as string[]) warnings.push(w);

  const add = (w: string) => {
    if (!warnings.includes(w)) warnings.push(w);
  };
  const headings = new Set([...body.matchAll(/^#{2}\s+(.+?)\s*#*\s*$/gm)].map((m) => m[1].trim().toLowerCase()));
  for (const s of REQUIRED_SECTIONS) if (!headings.has(s.toLowerCase())) add(`no "${s}" section`);
  if (data.excerpt) {
    const n = String(data.excerpt).length;
    if (n < 120 || n > 160) add(`excerpt is ${n} characters; aim for 120 to 160`);
  }
  const tags = post.tags as string[];
  if (tags.length < 3 || tags.length > 5) add(`${tags.length} ${tags.length === 1 ? 'tag' : 'tags'}; use 3 to 5`);
  const words = post.words as number;
  if (words >= 900 && words < 1200) add(`${words} words; the writing guide asks for 1,200 to 2,200`);
  else if (words > 2200 && words <= 3800) add(`${words} words; the writing guide asks for 1,200 to 2,200`);
  return { errors, warnings };
}

const FIELD_WORDS: [RegExp, CheckField][] = [
  [/^slug "/, 'slug'],
  [/"(?:draft|featured)" must be true or false/, 'featured'],
  [/"section"|unknown section/, 'section'],
  [/unknown label|"label"/, 'label'],
  [/unknown category|missing "category"/, 'category'],
  [/missing "title"/, 'title'],
  [/^"updated: /, 'updated'],
  [/missing "date"|^"date: |^date /, 'date'],
  [/heroImageAlt/, 'heroImageAlt'],
  [/heroImage/, 'heroImage'],
  [/emailImageAlt/, 'emailImageAlt'],
  [/emailImage/, 'emailImage'],
  [/imageFocus/, 'imageFocus'],
  [/"imageAlt"/, 'imageAlt'],
  [/^no "image"|^image file not found/, 'image'],
  [/excerpt/, 'excerpt'],
  [/\btags?; use 3 to 5/, 'tags'],
];

/** A check message with the field (and text line) it belongs to. */
export type CheckItem = { m: string; field: CheckField; line?: number };

/** What the panel and the publish dialog call each field. */
export const FIELD_NAMES: Record<CheckField, string> = {
  title: 'Title', slug: 'Slug', date: 'Date', updated: 'Updated', category: 'Category', label: 'Label', section: 'Section',
  excerpt: 'Excerpt', metaTitle: 'Search title', metaDescription: 'Search description', image: 'Cover picture', imageAlt: 'Cover alt text',
  imageFocus: 'Link preview focus', heroImage: 'Hero picture', heroImageAlt: 'Hero alt text', emailImage: 'Email picture',
  emailImageAlt: 'Email alt text', tags: 'Tags', featured: "Editor's pick", body: 'Text',
};

/** The field a message belongs to and, for the body, the line (1-based) when it can be found. */
export function locate(message: string, body: string): { field: CheckField; line?: number } {
  for (const [re, field] of FIELD_WORDS) if (re.test(message)) return { field };
  const lines = body.split('\n');
  const lineOf = (needle: string, ci = false) => {
    const n = ci ? needle.toLowerCase() : needle;
    const i = lines.findIndex((l) => (ci ? l.toLowerCase() : l).includes(n));
    return i >= 0 ? i + 1 : undefined;
  };
  let line: number | undefined;
  const alt = /^image with missing\/short alt text: (.+)$/.exec(message);
  const ai = /^AI-sounding phrases found: (.+)$/.exec(message);
  const promise = /^income\/guarantee wording: "…(.+?)…"/.exec(message);
  if (alt) line = lineOf(alt[1].replace(/^\//, ''));
  else if (ai) line = lineOf(ai[1].split(', ')[0], true);
  else if (promise) line = lineOf(promise[1].trim().split(/\s+/).slice(0, 3).join(' '));
  else if (/em dashes/.test(message)) line = lineOf('—');
  return line ? { field: 'body', line } : { field: 'body' };
}
