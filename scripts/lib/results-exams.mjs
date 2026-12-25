// An exam the website did not know when it was built: the owner adds its label under Results in the app (NECTA Results). Pure, no files: the site
// build, the preparation on GitHub and the Workers use the same rules. One record: { cat, reads, name, about }.
//   reads  the known exam whose pages it is like (READS): it is read, packed and worded the same way
//   name   NECTA's full name of the exam; about = the description of its label
// The record is kept in D1 (necta_labels), in content/results-exams.json + content/categories.json, and in the exam's entry of the live exam list
// (registry.json, `label`), from which the results Worker learns it (results-worker/src/exams.js).

/** Only exams whose list is one page: dsee and dpee are teachers' colleges (two layouts), csee and ftna are schools and centres. */
export const READS = ['dsee', 'dpee', 'csee', 'ftna'];
export const isCollege = (reads) => reads === 'dsee' || reads === 'dpee';
export const EXAMS_FILE = 'content/results-exams.json', CATEGORIES_FILE = 'content/categories.json';
export const heroOf = (cat) => `assets/img/heroes/results-${cat}.webp`;
export const labelCard = (cat) => `label-educational-results-${cat}`;
export const labelPage = (cat) => `/category/educational/results/${cat}/`;

const NAME = /^[A-Za-z][A-Za-z0-9 '’(),.&/-]*$/, ABOUT = /^[A-Za-z0-9][A-Za-z0-9 '’(),.&/:;-]*$/;
export const LIMITS = { name: [8, 90], about: [40, 180] };
const fits = (v, [min, max], ok) => typeof v === 'string' && v.length >= min && v.length <= max && ok.test(v) && v === v.trim() && !v.includes('  ');
export const okName = (v) => fits(v, LIMITS.name, NAME);
export const okAbout = (v) => fits(v, LIMITS.about, ABOUT);
/** The record itself when it is complete and safe to put on the website, otherwise an Error. */
export function okLabel(l) {
  if (!l || !/^[a-z]{2,8}$/.test(l.cat) || l.cat === 'guides' || !READS.includes(l.reads) || !okName(l.name) || !okAbout(l.about)) throw new Error('The label of the exam is not complete');
  return l;
}

// NECTA's own names, from www.necta.go.tz/results/view/<exam> (read on 2026-12-25). Another exam: the owner writes the name.
const NAMES = { gatce: 'Grade A Teachers Certificate Examination', gatscce: 'Grade A Teachers Special Course Certificate Examination' };
/** What the form in the app begins with. */
export function suggestLabel(cat, reads) {
  const CAT = cat.toUpperCase(), name = NAMES[cat] || '';
  return { name, about: `${name ? `${name} (${CAT})` : CAT} results${isCollege(reads) ? ' of teachers’ colleges' : ''} from the National Examinations Council of Tanzania (NECTA).` };
}

export const examEntry = (l) => ({ reads: l.reads, name: l.name });
export const sectionOf = (l) => ({ name: `NECTA ${l.cat.toUpperCase()} Results`, short: l.cat.toUpperCase(), slug: l.cat, description: l.about, image: heroOf(l.cat) });

const again = (text, o) => JSON.stringify(o, null, 2) + (text.endsWith('\n') ? '\n' : '');
export function resultsLabel(categories) {
  const r = categories.find((c) => c.slug === 'educational')?.labels.find((l) => l.slug === 'results');
  if (!Array.isArray(r?.sections)) throw new Error('content/categories.json has no Results label');
  return r;
}
/** content/categories.json with the exam's label under Results, before the guides. The same text when a label with this address is there already. */
export function addSection(text, label) {
  okLabel(label);
  const o = JSON.parse(text), { sections } = resultsLabel(o);
  if (sections.some((s) => s.slug === label.cat)) return text;
  const at = sections.findIndex((s) => s.slug === 'guides');
  sections.splice(at < 0 ? sections.length : at, 0, sectionOf(label));
  return again(text, o);
}
/** content/results-exams.json with the exam. The same text when it is there already. */
export function addExam(text, label) {
  okLabel(label);
  const o = JSON.parse(text);
  if (o[label.cat]) return text;
  return again(text, Object.fromEntries(Object.entries({ ...o, [label.cat]: examEntry(label) }).sort(([a], [b]) => (a < b ? -1 : 1))));
}
/** Is `after` exactly `before` with nothing but this label added? */
export const onlySection = (before, after, label) => JSON.stringify(JSON.parse(after)) === JSON.stringify(JSON.parse(addSection(before, label)));
export const onlyExam = (before, after, label) => JSON.stringify(JSON.parse(after)) === JSON.stringify(JSON.parse(addExam(before, label)));

/** The small line of words on the post's cover. */
export const levelOf = (name) => (/diploma/i.test(name) ? 'DIPLOMA' : /certificate/i.test(name) ? 'CERTIFICATE' : 'EXAMINATION');
/** The label's picture in docs/image-sources.md. */
export const heroRow = (cat) => `- \`${heroOf(cat)}\`: drawn in code by \`scripts/tools/hero-res-art.html\` (scene \`added\`, key \`${cat}\`), label added in NECTA Results`;
