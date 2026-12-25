// The checks every post must pass, shared by the build (scripts/build.mjs) and the admin CMS.
// Messages are the build's own; the build adds the "content/posts/<file>: " prefix. No dependencies (only the pure markdown.mjs and papers-count.mjs), no file access:
// the caller passes `exists(relPath)` and the site's data in `ctx`.

import { markdown, addHeadingIds, plainText } from './markdown.mjs';
import { papersDataset } from './papers-count.mjs';

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function parseDate(value, field, errors) {
  if (!value) return null;
  const s = String(value).trim();
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : new Date(s);
  if (Number.isNaN(d.getTime())) {
    errors.push(`"${field}: ${s}" is not a valid date (use YYYY-MM-DD)`);
    return null;
  }
  return d;
}

const local = (p) => String(p).replace(/^\//, '');

/**
 * Check one post's front matter (and, for app posts, that the body is empty).
 * ctx = { file, categories, seen (Map slug -> file, updated here), exists(relPath), now (ms), papersYears, resultsDataset(id), config }
 * Returns { errors, warnings, slug, cat, label, sectionSlugs, date, updated, imageFocus, app }.
 * `app` and `imageFocus` are worked out only when the post has a known category and a valid date (as the build always did).
 */
export function checkPost(data, body, ctx) {
  const errors = [];
  const warnings = [];
  const fail = (m) => errors.push(m);
  const warn = (m) => warnings.push(m);
  const { file, categories, seen, exists, now, papersYears, resultsDataset, config } = ctx;

  // a draft or featured flag that is not a real true/false (for example "True") would be ignored and the post published
  for (const k of ['draft', 'featured']) {
    if (data[k] !== undefined && typeof data[k] !== 'boolean') fail(`"${k}" must be true or false (found "${data[k]}"); a post with any other value would be published`);
  }

  const slug = String(data.slug || file.replace(/\.[^.]+$/, ''));
  if (!SLUG_RE.test(slug)) fail(`slug "${slug}" must be lowercase letters, numbers and hyphens`);
  if (seen.has(slug)) fail(`slug "${slug}" is already used by ${seen.get(slug)}`);
  seen.set(slug, file);
  if (!data.title) fail('missing "title"');
  if (!data.date) fail('missing "date" (YYYY-MM-DD)');
  if (!data.category) fail('missing "category"');
  const cat = categories.find((c) => c.slug === data.category) || null;
  if (data.category && !cat) fail(`unknown category "${data.category}". Known: ${[...new Set(categories.map((c) => c.slug))].join(', ')}`);
  let label = null;
  if (data.label) {
    label = (cat?.labels || []).find((l) => l.slug === data.label) || null;
    if (cat && !label) fail(`unknown label "${data.label}" in category "${cat.slug}". Known: ${(cat.labels || []).map((l) => l.slug).join(', ') || '(none)'}`);
  }
  // section: one or more sub-sections of the label (a list, or words separated by commas); see "sections" in content/categories.json
  const sectionSlugs = Array.isArray(data.section) ? data.section.map(String) : data.section ? String(data.section).split(',').map((t) => t.trim()).filter(Boolean) : [];
  if (sectionSlugs.length) {
    if (!label) fail('"section" needs a "label" (sections sit under a label)');
    else for (const s of sectionSlugs) if (!(label.sections || []).some((x) => x.slug === s)) fail(`unknown section "${s}" in label "${label.slug}". Known: ${(label.sections || []).map((x) => x.slug).join(', ') || '(none)'}`);
  }
  const date = parseDate(data.date, 'date', errors);
  const updated = parseDate(data.updated, 'updated', errors);
  if (date && date.getTime() > now + 86400000) warn(`date ${data.date} is in the future; it is still published by this build`);

  if (!data.excerpt) warn('no "excerpt"; using the first sentence of the post');
  else if (String(data.excerpt).length > 190) warn(`excerpt is ${String(data.excerpt).length} characters; search engines cut it near 160`);
  if (!data.image) warn('no "image"; the category picture is shown instead');
  else if (/^\/?assets\//.test(String(data.image)) && !exists(local(data.image))) fail(`image file not found: ${data.image}`);
  // heroImage: a different picture for the article's own hero (the cover in `image` stays what cards, search, link previews and emails use);
  // used by the combination guides, whose cover carries a badge that would sit under the title in the hero. A local file like image:
  if (data.heroImage) {
    if (!/^\/?assets\//.test(String(data.heroImage))) fail(`heroImage must be a picture in assets/ (got ${data.heroImage})`);
    else if (!exists(local(data.heroImage))) fail(`heroImage file not found: ${data.heroImage}`);
    if (!data.heroImageAlt) warn('heroImage has no "heroImageAlt"; the hero picture is shown without a description');
  }
  // emailImage: only when the cover cannot be used in email (for example it shows real company logos); a local file like image:
  if (data.emailImage) {
    if (!/^\/?assets\//.test(String(data.emailImage))) fail(`emailImage must be a picture in assets/ (got ${data.emailImage})`);
    else if (!exists(local(data.emailImage))) fail(`emailImage file not found: ${data.emailImage}`);
    if (!data.emailImageAlt) warn('emailImage has no "emailImageAlt"; emails show the picture without a description');
  }
  const out = { errors, warnings, slug, cat, label, sectionSlugs, date, updated, imageFocus: undefined, app: null };
  if (!cat || !date) return out;

  // imageFocus: 0 to 100, how far down the cover the link-preview picture looks (0 = top edge, 100 = bottom edge; default 40)
  if (data.imageFocus !== undefined && data.imageFocus !== '') {
    const f = Number(data.imageFocus);
    if (!Number.isFinite(f) || f < 0 || f > 100) warn(`"imageFocus: ${data.imageFocus}" must be a number from 0 to 100; using the default`);
    else out.imageFocus = f;
  }
  // app: results turns the post into the results search page; it must be one of the NECTA results posts. app: papers = a past papers year page
  if (String(data.app) === 'papers') {
    const pm = /^necta-(csee|acsee|psle|ftna|qt|gatce|dsee|dtee)-past-papers-(\d{4})$/.exec(slug);
    if (!pm || data.label !== 'examination-past-papers') fail('"app: papers" is only for necta-<csee|acsee|psle|ftna|qt|gatce|dsee|dtee>-past-papers-<year> posts with label: examination-past-papers');
    else {
      const entry = papersYears[`${pm[1]}-${pm[2]}`];
      if (!entry) fail(`no papers and no solutions for ${pm[1]}-${pm[2]} in content/papers-manifest.json (run scripts/papers-manifest.mjs)`);
      else {
        out.app = { type: 'papers', cat: pm[1], year: Number(pm[2]), exam: `${pm[1]}-${pm[2]}`, dataset: papersDataset(entry) }; // subjects, papers, solutions, pages (papers-count.mjs)
      }
      if (body.trim()) fail('a past papers post has no body text: the page is made from the papers list');
    }
  } else if (data.app !== undefined) {
    const m = /^necta-([a-z]{2,8})-results-(\d{4})$/.exec(slug); // which exams exist: the label's sections say it
    if (String(data.app) !== 'results') fail(`unknown "app: ${data.app}" (only "results" and "papers" exist)`);
    else if (!m || data.label !== 'results' || !sectionSlugs.includes(m[1])) fail('"app: results" is only for necta-<exam>-results-<year> posts with label: results and the matching section');
    else {
      const ds = resultsDataset(`${m[1]}-${m[2]}`);
      out.app = { type: 'results', cat: m[1], year: Number(m[2]), exam: `${m[1]}-${m[2]}`, kind: m[1] === 'psle' || m[1] === 'sfna' ? 'primary' : 'secondary', dataset: ds ? { total: ds.total, online: ds.online, verified: ds.verified, key: ds.key || '', mirror: !!ds.mirror, archive: !!ds.archive, letters: ds.letters || null } : null, pending: !ds && !(config.resultsData.unavailable || []).includes(`${m[1]}-${m[2]}`), official: ds?.official || config.resultsData.datasets?.[`${m[1]}-${m[2]}`]?.official || '' };
      if (body.trim()) fail('a results search post has no body text: the page is made by the app');
    }
  }
  return out;
}

/** The warning for a post whose author has no entry in site.config.json "authors" (null when there is none). */
export function checkAuthor(author, config) {
  if (author !== config.author && !(config.authors || []).some((a) => a.name === author)) return `author "${author}" has no entry in site.config.json "authors" (no author page or bio)`;
  return null;
}

/** A written text can never hold a slot of the ads manager: js/ads.js fills whatever carries these attributes, and only the build prints them. */
export const noOwnSlots = (html) => html.replace(/data-ads-/gi, 'data-x-');

/**
 * What the build works out from a post's body: the HTML (h1 turned into h2, ids on h2/h3), the table of contents, the plain text and the word count.
 * `localize(html)` is the build's localizeHtml (picture sizes, base path); it needs file access, so the build passes it in and the CMS leaves the default.
 */
export function bodyFacts(body, isHtml, localize = (h) => h) {
  let html = isHtml ? String(body) : markdown(body);
  html = html.replace(/<(\/?)h1\b/gi, '<$1h2'); // the page title is the only <h1>
  html = noOwnSlots(html);
  const withIds = addHeadingIds(html);
  withIds.html = localize(withIds.html);
  const text = plainText(withIds.html);
  const words = text ? text.split(/\s+/).length : 0;
  return { html: withIds.html, toc: withIds.toc, text, words };
}

/** The excerpt the build uses: the front-matter one, or the start of the text. */
export function excerptOf(data, text) {
  if (data.excerpt) return String(data.excerpt);
  return text.length > 155 ? `${text.slice(0, 155).replace(/\s+\S*$/, '')}…` : text;
}

/** A tags value (a list, or words separated by commas) as a list, as the build reads it. */
export function tagsOf(value) {
  return Array.isArray(value) ? value : value ? String(value).split(',').map((t) => t.trim()).filter(Boolean) : [];
}

/**
 * A post-like object that lintPost (scripts/lib/lint.mjs) accepts, built the way the build builds its posts, so the CMS shows the same warnings.
 * opts.isHtml: the body is HTML (a .html post), opts.localize: see bodyFacts.
 */
export function lintable(data, body, { isHtml = false, localize } = {}) {
  const f = bodyFacts(body, isHtml, localize);
  return {
    title: String(data.title || ''),
    excerpt: excerptOf(data, f.text),
    image: data.image ? String(data.image) : '',
    imageAlt: data.imageAlt ? String(data.imageAlt) : '',
    tags: tagsOf(data.tags),
    html: f.html, toc: f.toc, text: f.text, words: f.words,
  };
}
