// The site's list of past paper solutions, /data/solutions.json (written by scripts/build.mjs with every build), read by the newsletter for ONE
// thing: the solutions announcement (SOLUTIONS_KEY in newsletter.js). Its shape, version 1:
//   { v: 1, updated: 'YYYY-MM-DD', total, exams: [{ exam: 'csee', solutions, years: [{ year: 2025, solutions, url: '/post/.../necta-csee-past-papers-2025/' }] }] }
// Every number and link of the email comes from it, so it is checked strictly: one wrong part refuses the whole file, and then nothing is
// queued or sent. Pure apart from liveSolutions(); the owner's scripts read a local file with cleanSolutions() too.
import { PAPERS_EXAMS } from './mail-templates.js';

export const SOLUTIONS_KEY = 'solutions-digest-announcement';
const FILE = '/data/solutions.json';
const MAX_CHARS = 200000; // about 5 KB today
const TIMEOUT_MS = 10000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const count = (n) => Number.isInteger(n) && n > 0 && n < 1e6;
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// The checked list { total, updated, years: [{ exam, year, solutions, path }] }, or { error } with the reason in plain words.
export function cleanSolutions(file) {
  const no = (error) => ({ error });
  if (!isObject(file) || file.v !== 1 || !Array.isArray(file.exams)) return no('it is not a version 1 list of solutions');
  if (typeof file.updated !== 'string' || !DATE_RE.test(file.updated)) return no('it has no date');
  if (file.total === 0 || !file.exams.length) return no('it lists no solutions');
  const years = [];
  const seen = new Set();
  for (const x of file.exams) {
    if (!isObject(x) || !PAPERS_EXAMS.includes(x.exam) || seen.has(x.exam)) return no('it names an unknown exam, or one exam twice');
    seen.add(x.exam);
    if (!Array.isArray(x.years) || !x.years.length) return no(`${x.exam} has no years`);
    let sum = 0;
    for (const y of x.years) {
      if (!isObject(y) || !Number.isInteger(y.year) || y.year < 1980 || y.year > 2100 || seen.has(`${x.exam} ${y.year}`)) return no(`${x.exam} has a wrong year, or one year twice`);
      seen.add(`${x.exam} ${y.year}`);
      if (!count(y.solutions)) return no(`${x.exam} ${y.year} has a wrong number of solutions`);
      // a path on our own site, and the page of this very exam and year (so a link can never lead somewhere else than its label says)
      if (typeof y.url !== 'string' || y.url.length > 300 || !/^\/post\/(?:[a-z0-9-]+\/)*$/.test(y.url) || !y.url.endsWith(`/necta-${x.exam}-past-papers-${y.year}/`)) return no(`${x.exam} ${y.year} has a wrong address`);
      sum += y.solutions;
      years.push({ exam: x.exam, year: y.year, solutions: y.solutions, path: y.url });
    }
    if (x.solutions !== sum) return no(`${x.exam} does not add up`);
  }
  const total = years.reduce((n, y) => n + y.solutions, 0);
  if (file.total !== total) return no('its total does not add up');
  return { total, updated: file.updated, years };
}

// The list on the live site now, or { error }. One fetch, never throws. A missing page, an HTML answer and a site that is down are all errors.
export async function liveSolutions(origin) {
  let text;
  try {
    const r = await fetch(`${origin}${FILE}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) return { error: `the site answered HTTP ${r.status}` };
    text = await r.text();
  } catch {
    return { error: 'the site did not answer' };
  }
  if (text.length > MAX_CHARS) return { error: 'it is far too large' };
  try { return cleanSolutions(JSON.parse(text)); } catch { return { error: 'it is not JSON' }; }
}

// What solutionsDigestEmail() takes.
export const solutionsMailPosts = (list, origin) => list.years.map((y) => ({ exam: y.exam, year: y.year, solutions: y.solutions, url: `${origin}${y.path}` }));
