#!/usr/bin/env node
// Writes content/papers-manifest.json (format v2, see docs/past-papers-publishing.md): for every exam + year, the subjects, the retyped papers and the
// owner's own solutions that are published, as names, page counts, file ids (the 16-character hash of the STAMPED pdf) and the facts read from each paper's own text.
// A row has `file` (the paper), `sol` (its solution) or both; a solution whose paper is not retyped yet is a row with `sol` only.
// Only the owner's own solutions are taken: listed in data/solved/published.json, whose clean file is byte for byte the one that was stamped.
// It READS the publishing work folder (never changes it, never copies a PDF):
//   <site>/data/catalog.json            the owner's catalog (level, subject slug and name, year, variant, session)
//   <site>/data/stamped.json            written by the stamper: hash, pages, bytes and `view` of every stamped file
//   <site>/data/retyped/published.json  the retyped papers that may be shown (id -> { date })
//   <site>/data/solved/published.json   the owner's solutions that passed their check (id -> { date })
//   <site>/facts-solutions.json         the same facts read from a solution's own copy of the paper's heading (used only for a row without a paper)
//   <site>/facts.json                   facts read from each paper's text (optional; a paper without facts is still listed)
//   <site>/dist/pdf, <site>/dist/view   the files the host serves (a paper whose file is missing is left out and reported)
// <site> = the PAPERS_SITE environment variable, else ~/papers-site.
//   node scripts/papers-manifest.mjs [--dry] [--out <file>]   (--out writes somewhere else, for tests and previews; the default is content/papers-manifest.json)
// The page builder (scripts/build.mjs) reads only the manifest, so a build never needs the work folder.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = process.env.PAPERS_SITE || path.join(os.homedir(), 'papers-site');
const dry = process.argv.includes('--dry');

const read = (f, fallback) => {
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (fallback !== undefined && e.code === 'ENOENT') return fallback; throw new Error(`${f}: ${e.message}`); }
};
const catalog = read(path.join(SITE, 'data/catalog.json'));
const stamped = read(path.join(SITE, 'data/stamped.json'));
const published = read(path.join(SITE, 'data/retyped/published.json')).docs || {};
const solved = read(path.join(SITE, 'data/solved/published.json'), { docs: {} }).docs || {};
// passed the owner's check but held back from the site, with the reason (a wrong year on the cover, a mixed scan): see the file's note
const hold = read(path.join(ROOT, 'content/papers-solutions-hold.json'), { hold: {} }).hold || {};
for (const id of Object.keys(hold)) delete solved[id];
const facts = read(path.join(SITE, 'facts.json'), {});
const solFacts = read(path.join(SITE, 'facts-solutions.json'), {});
// the page prints `ins` as "Instructions printed on the paper": a solution that reworded any of them (compared with the original paper by tools/facts-solutions-checks.mjs) loses the list
const insCheck = read(path.join(SITE, 'tools/facts-solutions-checks.json'), {}).againstOriginalPaper || {};
for (const [id, f] of Object.entries(solFacts)) if (!insCheck.compared?.includes(id) || insCheck.insDifferences?.[id]) delete f.ins;
const dirOf = (name) => [path.join(SITE, 'dist', name), path.join(SITE, name)].find((d) => fs.existsSync(d)) || path.join(SITE, 'dist', name);
const PDF = dirOf('pdf');
const VIEW = dirOf('view');

const EXAMS = new Set(['psle', 'ftna', 'csee', 'acsee', 'gatce', 'dsee', 'dtee', 'qt']);
const SESSION = { nov: 'Nov', jan: 'Jan' };
const sessionName = (s) => (s ? SESSION[s] || s.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '');
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const cmp = (a, b) => collator.compare(a, b);
// the printed names are short in the catalog ("Basic Maths"); pages and titles use the words people search for
export const subjectDisplay = (name) => String(name).replace(/\bMaths?\b/g, 'Mathematics').replace(/\s+/g, ' ').trim();

const problems = [];
const years = {};
const subjects = {};
const day = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : '');
/** The stamped file of a document, or null (and the reason in `problems`): { file, pages, bytes, view }. */
function servedFile(id) {
  const rec = stamped.docs?.[`${id}:served`];
  if (!rec) { problems.push(`${id}: published but not stamped yet`); return null; }
  if (!/^[0-9a-f]{16}$/.test(rec.file)) { problems.push(`${id}: bad file name ${rec.file}`); return null; }
  if (!fs.existsSync(path.join(PDF, `${rec.file}.pdf`))) { problems.push(`${id}: ${rec.file}.pdf is missing in ${PDF}`); return null; }
  const view = rec.view && fs.existsSync(path.join(VIEW, `${rec.file}.mbv`)) ? 1 : 0;
  if (!view) problems.push(`${id}: no view patch (the reader would show the watermark)`);
  return { file: rec.file, pages: rec.pages || 0, bytes: rec.bytes || 0, view };
}
/** The owner's own solution of a paper, or null. The stamped base must be the hash of data/solved/<id>/<id>.pdf, so a file from anywhere else can never be listed. */
function solutionOf(paperId) {
  const id = paperId.replace(/-paper$/, '-solution');
  if (!solved[id]) return null;
  const src = path.join(SITE, 'data/solved', id, `${id}.pdf`);
  const base = fs.existsSync(src) ? crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex').slice(0, 16) : '';
  if (!base || stamped.docs?.[`${id}:served`]?.base !== base) { problems.push(`${id}: the stamped file was not made from the owner's own solution (stamp again)`); return null; }
  const f = servedFile(id);
  return f && { id, ...f, ...(day(solved[id].date) ? { date: solved[id].date } : {}) };
}
let kept = 0, solutions = 0, alone = 0;
const usedSolutions = new Set();
for (const d of catalog.docs) {
  if (d.kind !== 'paper' || !EXAMS.has(d.level)) continue;
  const paperFile = published[d.id] ? servedFile(d.id) : null;
  const sol = solutionOf(d.id);
  if (!paperFile && !sol) continue;
  const key = `${d.level}-${d.year}`;
  const ex = (years[key] ||= new Map());
  const slug = d.subject;
  const name = subjectDisplay(d.subjectName);
  subjects[`${d.level}/${slug}`] = name;
  if (!ex.has(slug)) ex.set(slug, { slug, name, papers: [] });
  const chip = `${d.variantName || 'Paper'}${d.session ? ` (${sessionName(d.session)})` : ''}`;
  const paper = { id: d.id, chip, ...(paperFile || { pages: 0 }) };
  if (paperFile && published[d.id].date) paper.date = published[d.id].date;
  const f = paperFile ? facts[d.id] : solFacts[sol.id];
  if (f && Object.keys(f).length) paper.facts = f;
  if (sol) { paper.sol = sol; solutions++; usedSolutions.add(sol.id); if (!paperFile) alone++; }
  if (paperFile) kept++;
  ex.get(slug).papers.push(paper);
}
for (const id of Object.keys(solved)) if (!usedSolutions.has(id) && !problems.some((p) => p.startsWith(`${id}:`))) problems.push(`${id}: no paper of this name in the catalog`);

const out = { v: 2, subjects: {}, years: {} };
for (const k of Object.keys(subjects).sort(cmp)) out.subjects[k] = subjects[k];
for (const key of Object.keys(years).sort((a, b) => {
  const [la, ya] = a.split('-'), [lb, yb] = b.split('-');
  return la === lb ? Number(yb) - Number(ya) : cmp(la, lb);
})) {
  out.years[key] = {
    subjects: [...years[key].values()].sort((a, b) => cmp(a.name, b.name)).map((s) => ({
      ...s,
      papers: s.papers.sort((a, b) => cmp(a.chip, b.chip) || cmp(a.id, b.id)),
    })),
  };
}

const nYears = Object.keys(out.years).length;
const nSubjectYears = Object.values(out.years).reduce((n, y) => n + y.subjects.length, 0);
const nHubs = Object.keys(out.subjects).length;
console.log(`${nYears} exam years, ${nSubjectYears} subject-year pages, ${nHubs} subject hubs, ${kept} papers, ${solutions} solutions (${alone} of them without their paper) (site folder ${SITE})`);
for (const p of problems.slice(0, 15)) console.warn(`  ! ${p}`);
if (problems.length > 15) console.warn(`  ! ... and ${problems.length - 15} more`);
if (dry) process.exit(0);
// a published document that is missing, or a paper without its view patch, would silently leave the site: stop unless told otherwise
if (problems.length && !process.argv.includes('--allow-missing')) { console.error(`${problems.length} problem(s): nothing was written (--allow-missing writes anyway)`); process.exit(1); }
const outArg = process.argv.indexOf('--out');
const target = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : path.join(ROOT, 'content/papers-manifest.json');
fs.writeFileSync(target, `${JSON.stringify(out)}\n`);
console.log(`wrote ${target.startsWith(ROOT) ? path.relative(ROOT, target) : target} (${Math.round(fs.statSync(target).size / 1024)} KB)`);
