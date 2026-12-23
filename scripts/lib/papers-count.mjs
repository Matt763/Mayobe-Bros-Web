// Counting papers and solutions: the one place that says what "a paper" and "a solution" is, for the pages, the titles, the checks and the tests.
// A row of content/papers-manifest.json has `file` (the question paper), `sol` (its solution) or both. Pure, no imports: validate.mjs, which also runs in
// the CMS Worker and the admin app, uses it without pulling in the page templates.

const sum = (list, f) => list.reduce((n, x) => n + (f(x) || 0), 0);

/** What a list of rows holds: papers (rows with a question paper), solutions (rows with a solution), unsolved (papers that have no solution). */
export const countRows = (rows) => ({ papers: rows.filter((p) => p.file).length, solutions: rows.filter((p) => p.sol).length, unsolved: rows.filter((p) => p.file && !p.sol).length });

/** What a page may say about itself: 'papers' (no solution), 'full' (every paper has its solution), 'part' (some have), 'solutions' (no question paper here). */
export const kindOf = (c) => (!c.solutions ? 'papers' : !c.papers ? 'solutions' : c.unsolved ? 'part' : 'full');

/** The newest date among papers and solutions ('' when none is known). */
export const newestDate = (rows) => rows.flatMap((p) => [p.date, p.sol && p.sol.date]).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '')).sort().pop() || '';

/** The facts of one exam year (an entry of the manifest's `years`): what the year post, its title and its description count. */
export function papersDataset(entry) {
  const rows = entry.subjects.flatMap((s) => s.papers);
  return { subjects: entry.subjects, nSubjects: entry.subjects.length, ...countRows(rows), pages: sum(rows, (p) => p.pages), solutionPages: sum(rows, (p) => p.sol && p.sol.pages), updated: newestDate(rows) };
}
