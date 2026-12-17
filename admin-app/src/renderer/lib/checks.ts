// The editor's quality panel: the build's own checks (scripts/lib/validate.mjs checkPost and scripts/lib/lint.mjs
// lintPost on lintable(), exactly as scripts/build.mjs calls them, with the build's own messages) plus the writing
// guide's extras (docs/writing-guide.md: the three required sections, excerpt 120 to 160 characters, 3 to 5 tags,
// 1,200 to 2,200 words). Errors would stop the build; warnings must be fixed or justified. Saving is never blocked:
// a draft may be unfinished.
import { isReservedName } from '../../shared/reserved';
import { checkPost, lintable } from '@site/validate.mjs';
import { lintPost } from '@site/lint.mjs';

export const REQUIRED_SECTIONS = ['Common questions', 'What to do next', 'Sources and further reading'] as const;

/**
 * One entry per check runChecks makes: every fail()/warn() of checkPost (scripts/lib/validate.mjs, plus its date and
 * updated date checks), every w.push() of lintPost (scripts/lib/lint.mjs) and every writing-guide check below (its
 * "Sources and further reading" check gives lintPost's own message, so it is lintPost's rule). `match` knows every
 * message the rule can give; one rule may give several messages (one per bad flag, picture or section) and still
 * fails once. `counted: false`: only for results and past-papers posts (app:), outside the count unless they fail.
 * test/checkrules.test.ts fails when a check is added to those files without an entry here.
 */
export const RULES: readonly { id: string; match: RegExp; counted?: false }[] = Object.freeze([
  // checkPost
  { id: 'flags', match: /^"(?:draft|featured)" must be true or false/ },
  { id: 'slug-form', match: /^slug ".*" must be lowercase/ },
  { id: 'slug-unique', match: /^slug ".*" is already used by / },
  // the app's own check (not the build's): a name Windows keeps for itself would break every Windows checkout of the repository
  { id: 'slug-reserved', match: /^slug ".*" is a name Windows keeps for itself/ },
  { id: 'title', match: /^missing "title"/ },
  { id: 'date', match: /^missing "date"/ },
  { id: 'category', match: /^missing "category"/ },
  { id: 'category-known', match: /^unknown category / },
  { id: 'label-known', match: /^unknown label / },
  { id: 'section-label', match: /^"section" needs a "label"/ },
  { id: 'section-known', match: /^unknown section / },
  { id: 'date-valid', match: /^"date: .*" is not a valid date/ },
  { id: 'updated-valid', match: /^"updated: .*" is not a valid date/ },
  { id: 'date-future', match: /^date .* is in the future/ },
  { id: 'excerpt', match: /^no "excerpt"/ },
  { id: 'excerpt-long', match: /^excerpt is \d+ characters; search engines cut it/ },
  { id: 'image', match: /^no "image"/ },
  { id: 'image-file', match: /^image file not found: / },
  { id: 'hero-place', match: /^heroImage must be a picture in assets\// },
  { id: 'hero-file', match: /^heroImage file not found: / },
  { id: 'hero-alt', match: /^heroImage has no "heroImageAlt"/ },
  { id: 'email-place', match: /^emailImage must be a picture in assets\// },
  { id: 'email-file', match: /^emailImage file not found: / },
  { id: 'email-alt', match: /^emailImage has no "emailImageAlt"/ },
  { id: 'focus', match: /^"imageFocus: .*" must be a number/ },
  { id: 'app-papers', match: /^"app: papers" is only for /, counted: false },
  { id: 'app-papers-data', match: /^no papers for .* in content\/papers-manifest\.json/, counted: false },
  { id: 'app-papers-body', match: /^a past papers post has no body text/, counted: false },
  { id: 'app-unknown', match: /^unknown "app: /, counted: false },
  { id: 'app-results', match: /^"app: results" is only for /, counted: false },
  { id: 'app-results-body', match: /^a results search post has no body text/, counted: false },
  // lintPost
  { id: 'words-few', match: /^only \d+ words; aim for 1,200/ },
  { id: 'words-many', match: /^\d+ words is very long/ },
  { id: 'grade', match: /^reading grade .* is high/ },
  { id: 'sentence-length', match: /^sentences average / },
  { id: 'ai-phrases', match: /^AI-sounding phrases found: / },
  { id: 'em-dashes', match: /^\d+ em dashes; / },
  { id: 'sources', match: /^no "Sources and further reading" section/ },
  { id: 'external-links', match: /^no external source links/ },
  { id: 'absolute-links', match: /^absolute links to mayobebros\.com posts/ },
  { id: 'alt-missing', match: /^image with missing\/short alt text: / },
  { id: 'alt-long', match: /^alt text is long / },
  { id: 'cover-alt', match: /^missing "imageAlt" for the featured image/ },
  { id: 'percentages', match: /^\d+ percentages: / },
  { id: 'story-claims', match: /^contains story\/study claims/ },
  { id: 'income', match: /^income\/guarantee wording: / },
  { id: 'old-version', match: /^mentions an "old version"/ },
  { id: 'h2', match: /^no H2 headings/ },
  { id: 'long-paragraphs', match: /^\d+ very long paragraphs/ },
  // the writing guide
  { id: 'guide-questions', match: /^no "Common questions" section/ },
  { id: 'guide-next', match: /^no "What to do next" section/ },
  { id: 'guide-excerpt', match: /^excerpt is \d+ characters; aim for 120 to 160/ },
  { id: 'guide-tags', match: /^\d+ tags?; use 3 to 5/ },
  { id: 'guide-words', match: /^\d+ words; the writing guide asks for 1,200 to 2,200/ },
]);

/** The "M" of "N of M checks passed": the rules that apply to an ordinary post. */
export const CHECK_TOTAL = RULES.filter((r) => r.counted !== false).length;

/** The rule a message comes from; a message no rule knows is its own check (its text). */
export function ruleOf(message: string): string {
  return RULES.find((r) => r.match.test(message))?.id ?? `?${message}`;
}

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
  | 'image' | 'imageAlt' | 'imageFocus' | 'heroImage' | 'heroImageAlt' | 'emailImage' | 'emailImageAlt' | 'tags' | 'featured' | 'author' | 'aliases' | 'imageSource' | 'body';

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
  if (isReservedName(site.slug)) errors.push(`slug "${site.slug}" is a name Windows keeps for itself (con, prn, aux, nul, com1 to com9, lpt1 to lpt9); choose another`);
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
  emailImageAlt: 'Email alt text', tags: 'Tags', featured: "Editor's pick", author: 'Author', aliases: 'Old addresses', imageSource: 'Picture source', body: 'Text',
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
