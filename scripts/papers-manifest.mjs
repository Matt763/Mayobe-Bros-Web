#!/usr/bin/env node
// Writes content/papers-manifest.json (format v2, see docs/past-papers-publishing.md): for every exam + year, the subjects and the retyped papers
// that are published, as names, page counts, file ids (the 16-character hash of the STAMPED pdf) and the facts read from each paper's own text.
// It READS the publishing work folder (never changes it, never copies a PDF):
//   <site>/data/catalog.json            the owner's catalog (level, subject slug and name, year, variant, session)
//   <site>/data/stamped.json            written by the stamper: hash, pages, bytes and `view` of every stamped file
//   <site>/data/retyped/published.json  the retyped papers that may be shown (id -> { date })
//   <site>/facts.json                   facts read from each paper's text (optional; a paper without facts is still listed)
//   <site>/dist/pdf, <site>/dist/view   the files the host serves (a paper whose file is missing is left out and reported)
// <site> = the PAPERS_SITE environment variable, else ~/papers-site.
//   node scripts/papers-manifest.mjs [--dry] [--out <file>]   (--out writes somewhere else, for tests and previews; the default is content/papers-manifest.json)
// The page builder (scripts/build.mjs) reads only the manifest, so a build never needs the work folder.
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
const facts = read(path.join(SITE, 'facts.json'), {});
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
let kept = 0;
for (const d of catalog.docs) {
  if (d.kind !== 'paper' || !published[d.id] || !EXAMS.has(d.level)) continue;
  const rec = stamped.docs?.[`${d.id}:served`];
  if (!rec) { problems.push(`${d.id}: published but not stamped yet`); continue; }
  if (!/^[0-9a-f]{16}$/.test(rec.file)) { problems.push(`${d.id}: bad file name ${rec.file}`); continue; }
  if (!fs.existsSync(path.join(PDF, `${rec.file}.pdf`))) { problems.push(`${d.id}: ${rec.file}.pdf is missing in ${PDF}`); continue; }
  const view = rec.view && fs.existsSync(path.join(VIEW, `${rec.file}.mbv`)) ? 1 : 0;
  if (!view) problems.push(`${d.id}: no view patch (the reader would show the watermark)`);
  const key = `${d.level}-${d.year}`;
  const ex = (years[key] ||= new Map());
  const slug = d.subject;
  const name = subjectDisplay(d.subjectName);
  subjects[`${d.level}/${slug}`] = name;
  if (!ex.has(slug)) ex.set(slug, { slug, name, papers: [] });
  const chip = `${d.variantName || 'Paper'}${d.session ? ` (${sessionName(d.session)})` : ''}`;
  const paper = { id: d.id, chip, file: rec.file, pages: rec.pages || 0, bytes: rec.bytes || 0, view };
  if (published[d.id].date) paper.date = published[d.id].date;
  if (facts[d.id] && Object.keys(facts[d.id]).length) paper.facts = facts[d.id];
  ex.get(slug).papers.push(paper);
  kept++;
}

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
console.log(`${nYears} exam years, ${nSubjectYears} subject-year pages, ${nHubs} subject hubs, ${kept} papers (site folder ${SITE})`);
for (const p of problems.slice(0, 15)) console.warn(`  ! ${p}`);
if (problems.length > 15) console.warn(`  ! ... and ${problems.length - 15} more`);
if (dry) process.exit(0);
const outArg = process.argv.indexOf('--out');
const target = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : path.join(ROOT, 'content/papers-manifest.json');
fs.writeFileSync(target, `${JSON.stringify(out)}\n`);
console.log(`wrote ${target.startsWith(ROOT) ? path.relative(ROOT, target) : target} (${Math.round(fs.statSync(target).size / 1024)} KB)`);
