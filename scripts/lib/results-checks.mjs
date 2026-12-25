// The checks one exam must pass before anybody may see a preview of it (scripts/necta-run.mjs), and the closed list of files its post may
// change. Pure functions: { name, ok, warn, text }, with one plain sentence. No text ever holds a name, a PREM number or a candidate number.
import { CATEGORIES_FILE, EXAMS_FILE, heroOf, labelCard } from './results-exams.mjs';

const n = (x) => Number(x).toLocaleString('en');
const check = (name, ok, text, warn = false) => ({ name, ok, warn, text });
export const LOOK_GAP_MS = 10 * 60e3;

/** `looks` = [{ at, total }]: how many schools NECTA's list held each time it was read. */
/** `accepted` = the number of schools the owner said is right after this check stopped a run for it; it holds for exactly that number. */
export function checkCounts({ looks, total, last, accepted = null }) {
  const name = 'Number of schools';
  const a = looks[0], b = looks[looks.length - 1];
  if (looks.length < 2 || b.at - a.at < LOOK_GAP_MS) return check(name, false, 'NECTA\'s list was not read twice, 10 minutes apart.');
  if (a.total !== b.total || b.total !== total) return check(name, false, `NECTA's list is still changing: ${n(a.total)} schools, then ${n(b.total)}. Try again later.`);
  if (last && Math.abs(total - last.total) > 0.15 * last.total) {
    if (accepted !== total) return { ...check(name, false, `NECTA lists ${n(total)} schools, but ${n(last.total)} in ${last.year}. The difference is too big.`), ask: 'number' };
    return { ...check(name, true, `${n(total)} schools, confirmed by you. ${last.year} had ${n(last.total)}.`), warn: true };
  }
  return check(name, true, last ? `${n(total)} schools. ${last.year} had ${n(last.total)}.` : `${n(total)} schools. There is no earlier year to compare with.`);
}

export function checkDownload({ total, done, missing }) {
  const name = 'Schools downloaded';
  const by = (w) => missing.filter((m) => m.why === w).length;
  if (by('unknown layout')) return { ...check(name, false, `NECTA changed its page layout. ${n(by('unknown layout'))} school pages could not be read.`), ask: 'pages' };
  const told = by('blank') + by('not found');
  if (done + told !== total) return { ...check(name, false, `${n(total - done - told)} schools could not be downloaded. Try again.`), ask: 'pages' };
  if (total <= 0 || done / total < 0.97) return { ...check(name, false, `Only ${n(done)} of ${n(total)} schools have results.`), ask: 'pages' };
  return check(name, true, told ? `${n(done)} of ${n(total)} schools. At NECTA, ${n(by('blank'))} ${by('blank') === 1 ? 'page is' : 'pages are'} blank and ${n(by('not found'))} not found.` : `All ${n(total)} schools.`);
}

export function checkRecheck({ pupils, schools, allSchools, wrong, why }) {
  const name = 'Compared with NECTA\'s pages';
  if (wrong) return check(name, false, `${n(wrong)} results differ from NECTA's pages: ${why}.`);
  if (!pupils || (schools < allSchools && (pupils < 2000 || schools < 100))) return check(name, false, 'Too few pupils could be compared with NECTA\'s pages.');
  return check(name, true, `${n(pupils)} pupils from ${n(schools)} schools are the same as on NECTA's pages.`);
}

/**
 * Totals of each division or grade column, and pupils with a real grade in each subject (`listed` = pupils who have the subject at all).
 * A zero alone proves nothing: Form Two has had no division 0 since NECTA calls it REFERRED, and a college exam may have no DISTINCTION. It stops
 * the run when last year's share would have meant 20 pupils or more, or when 20 pupils have a subject and none of them has a grade in it.
 */
export function checkColumns({ columns, subjects, listed }, last) {
  const name = 'Divisions and subjects';
  const sum = (o) => Object.values(o).reduce((x, y) => x + y, 0);
  const all = sum(columns);
  if (!all && !sum(subjects)) return check(name, false, 'No divisions and no subjects were found.');
  const gone = Object.entries(columns).filter(([k, v]) => !v && last && ((last.columns[k] || 0) / (sum(last.columns) || 1)) * all >= 20).map(([k]) => k);
  const empty = Object.entries(subjects).filter(([k, v]) => !v && listed[k] >= 20).map(([k]) => k);
  if (gone.length) return check(name, false, `These are zero in every school, but were not last year: ${gone.join(', ')}.`);
  if (empty.length) return check(name, false, `No pupil has a grade in: ${empty.join(', ')}.`);
  const zero = Object.keys(columns).filter((k) => !columns[k]);
  const say = !zero.length ? 'Every division and every subject has results.' : last ? `Every subject has results. No pupil has ${zero.join(' or ')}, and few or none had it last year.` : `Every subject has results. No pupil has ${zero.join(' or ')}. There is no earlier year to compare with.`;
  return check(name, true, say, zero.length > 0 && !last);
}

export function checkPass({ now, last, year }) {
  const name = 'Pass rate';
  const p = (x) => `${(x * 100).toFixed(1)}%`;
  if (now === null || !Number.isFinite(now)) return check(name, false, 'The pass rate could not be worked out.');
  if (last === null || last === undefined) return check(name, true, `${p(now)}. There is no earlier year to compare with.`);
  const big = Math.abs(now - last) > 0.1;
  return check(name, true, `${p(now)}. ${year} was ${p(last)}.${big ? ' This is a big change. Compare it with NECTA\'s own announcement.' : ''}`, big);
}

// The address of a school's year (/results/ftna/s0101/2025/) and the example in the search box (its number is all 9s, so it is nobody's) look like a candidate number.
const NOT_A_PUPIL = /\/results\/[a-z]+\/[a-z]{1,2}\d{3,9}\/(?:19|20)\d\d\/|placeholder=\\?"e\.g\. [A-Z]{1,2}\d{3,9}[/-]9{3,4}\\?"/g;
/**
 * files: [name, text, the names and PREM numbers on that school's raw page]; pages: [name, text, the same of the school the page is about] made
 * for search engines. `schools` = how many schools must have a page: a check of nothing is not a pass.
 */
export function checkPrivacy({ files, pages, schools = 0 }) {
  const name = 'Privacy';
  let nf = 0, np = 0;
  for (const [, text, secret] of files) { nf++; if (secret.some((s) => s.length > 5 && text.includes(s))) return check(name, false, 'A pupil\'s name or PREM number was found in a results file.'); }
  const about = new Set();
  for (const [school, text, secret = []] of pages) {
    np++; about.add(school);
    if (secret.some((s) => s.length > 5 && text.includes(s))) return check(name, false, 'A pupil\'s name or PREM number was found in a page made for search engines.');
    if (/\b[A-Z]{1,2}\d{3,9}[/-]\d{3,4}\b/i.test(text.replace(NOT_A_PUPIL, ' '))) return check(name, false, 'A candidate number was found in a page made for search engines.');
  }
  if (about.size < schools) return check(name, false, `Pages were made for only ${n(about.size)} of ${n(schools)} schools.`);
  return check(name, true, `No names or PREM numbers in ${n(nf)} results files, and no candidate numbers in ${n(np)} pages.`);
}

/** The cover is a 1400 x 788 WebP under 250 KB, and the post names this exam and year. That nothing is cut off is for the owner's eye in the preview. */
export function checkCover(webp, post, cat, year) {
  const name = 'Cover and post';
  const b = Buffer.from(webp), kind = b.toString('latin1', 12, 16);
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return check(name, false, 'The cover is not a WebP picture.');
  const [w, h] = kind === 'VP8X' ? [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1] : kind === 'VP8 ' ? [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff] : [(b.readUInt32LE(21) & 0x3fff) + 1, ((b.readUInt32LE(21) >> 14) & 0x3fff) + 1];
  if (w !== 1400 || h !== 788) return check(name, false, `The cover is ${w} x ${h}. It must be 1400 x 788.`);
  if (b.length >= 250 * 1024) return check(name, false, `The cover is ${n(Math.round(b.length / 1024))} KB. The limit is 250 KB.`);
  const words = `NECTA ${cat.toUpperCase()} RESULTS ${year}`;
  if (!post.includes(`title: ${words} `) || !post.toUpperCase().split('IMAGEALT:')[1]?.split('\n')[0].includes(words)) return check(name, false, 'The post or its cover names another exam or year.');
  return check(name, true, `${words}, cover ${n(Math.round(b.length / 1024))} KB.`);
}
export const checkTests = ({ pass, fail, skipped }) => check('Site tests', pass > 0 && fail === 0, pass > 0 && fail === 0 ? `${n(pass)} tests passed.${skipped > 0 ? ` ${n(skipped)} did not apply on this machine.` : ''}` : pass > 0 ? `${n(fail)} tests failed.` : 'The tests did not run.');

// ---- the post's files ----
/** The files of a label the website did not have (scripts/lib/results-exams.mjs). */
export const labelFiles = (cat) => [CATEGORIES_FILE, EXAMS_FILE, heroOf(cat), `assets/share/${labelCard(cat)}.jpg`];
/** Splits what a site build changed into what this exam's commit may hold and what it must leave behind. `label` = this run adds the exam's label. */
export function siteFiles(id, changed, label = false) {
  const [cat, year] = id.split('-');
  const slug = `necta-${cat}-results-${year}`;
  const may = new Set([`content/posts/${slug}.md`, `assets/posts/${slug}.webp`, `assets/share/post-${slug}.jpg`, `assets/email/post-${slug}.jpg`, `assets/email/thumb-${slug}.jpg`,
    '.share-cards.json', '.email-images.json', 'content/results-manifest.json', 'site.config.json', 'docs/image-sources.md', ...(label ? labelFiles(cat) : [])]);
  return { send: changed.filter((f) => may.has(f)), left: changed.filter((f) => !may.has(f)) };
}

/** `before` with only the named entries of `after` added, in the order and the spacing the file has. `inside` = the entries sit under that key. */
export function onlyNew(before, after, keys, inside = '') {
  const a = JSON.parse(before), b = JSON.parse(after);
  const from = inside ? a[inside] : a, to = inside ? b[inside] : b;
  for (const k of keys) if (!to || !(k in to)) throw new Error(`the entry ${k} is missing`);
  const out = {};
  for (const k of Object.keys(to)) if (keys.includes(k)) out[k] = to[k]; else if (k in from) out[k] = from[k];
  for (const k of Object.keys(from)) if (!(k in out)) out[k] = from[k];
  if (inside) a[inside] = out;
  return JSON.stringify(inside ? a : out, null, /^\{\r?\n( +)/.exec(before)?.[1].length ?? 1) + (before.endsWith('\n') ? '\n' : '');
}

/** A palette and layout this exam has not used (docs/image-sources.md), never last year's of either. `skip` = "Try another cover". */
export function pickCover(cat, year, doc, palettes, layouts, skip = 0) {
  const used = [...doc.matchAll(/^\| ([a-z]+) (\d{4}) \| luxe ([a-z-]+) \| ([a-z-]+)/gm)].filter((m) => m[1] === cat).map((m) => ({ year: +m[2], layout: m[3], palette: m[4] }));
  const last = used.find((u) => u.year === year - 1) || {};
  const rare = (list, key) => list.filter((x) => x !== last[key]).map((x, i) => [x, used.filter((u) => u[key] === x).length, i]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map((x) => x[0]);
  const pairs = [];
  for (const palette of rare(palettes, 'palette')) for (const layout of rare(layouts, 'layout')) if (!used.some((u) => u.palette === palette && u.layout === layout)) pairs.push({ palette, layout });
  if (!pairs.length) throw new Error('No unused cover is left for this exam');
  return pairs[skip % pairs.length];
}
