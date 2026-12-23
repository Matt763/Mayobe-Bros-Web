// The pages under /past-papers/: one page for every exam + subject + year (the QR code on each paper and on each solution leads to it) and one hub for every
// exam + subject (all its years). Pure functions: no file or network access, everything inserted is escaped. The data is content/papers-manifest.json (format v2,
// docs/past-papers-publishing.md); every sentence on these pages comes from that data (page counts, and the time, sections and instructions read from
// the paper's own text). Solutions (2026-12-23, docs/superpowers/specs/2026-12-23-past-paper-solutions-design.md) are named only on a page that has one, and a
// page where some papers have none says how many there are. They are ours: never "official", never a marking scheme, never NECTA's.
//
//   buildPaperPages(manifest) -> { hubs: [...], pages: [...], byExamYear: Map }
//   subjectYearHtml(page, ctx) / subjectHubHtml(hub, ctx) -> string for inside <main id="main">
//   subjectYearMeta(page) / subjectHubMeta(hub) -> { title, h1, description, indexable, ... }
//   solutionsIndex(manifest, urlOf) -> data/solutions.json (read by the newsletter Worker)
//
// ctx: { u, e, pdfBase, viewBase, trust, siblingsHref, yearPostHref, sectionHref, labelHref, categoryHref, contactHref }
import { EXAMS, SEARCH_ORDER, SOLUTIONS_LINE, ic, countText, noteHtml, paperRows, yearH1 } from './papers-app.mjs';
import { countRows, kindOf, newestDate } from './papers-count.mjs';

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
export const SECTION_OF = (exam) => (['gatce', 'dsee', 'dtee'].includes(exam) ? 'teachers-education' : exam);
export const hubPath = (exam, slug) => `/past-papers/${exam}/${slug}/`;
export const pagePath = (exam, slug, year) => `/past-papers/${exam}/${slug}/${year}/`;
export const yearPostSlug = (exam, year) => `necta-${exam}-past-papers-${year}`;

/** "Uraia na Maadili / Civic and Moral Education" -> candidates for a title, longest first. */
export const nameForms = (name) => {
  const parts = String(name).split(' / ').map((s) => s.trim()).filter(Boolean);
  return parts.length > 1 ? [name, parts[1], parts[0]] : [name];
};
const joinList = (a) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
const longDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
/** [2025, 2024, 2023, 2021] -> "2021 and 2023 to 2025": runs of three or more are joined, gaps are kept. */
export function yearsText(list) {
  const runs = [];
  for (const y of [...new Set(list)].sort((a, b) => a - b)) { const r = runs[runs.length - 1]; if (r && y === r[1] + 1) r[1] = y; else runs.push([y, y]); }
  return joinList(runs.flatMap(([a, b]) => (b - a >= 2 ? [`${a} to ${b}`] : a === b ? [`${a}`] : [`${a}`, `${b}`])));
}

/** Everything the pages need, from the manifest. Subject-year pages are sorted by year (newest first inside a hub). */
export function buildPaperPages(manifest) {
  const subjects = new Map(); // "exam/slug" -> hub
  const pages = [];
  const byExamYear = new Map(); // "exam-year" -> [page]
  for (const [key, entry] of Object.entries(manifest.years || {})) {
    const [exam, y] = key.split('-');
    const year = Number(y);
    for (const s of entry.subjects) {
      const hk = `${exam}/${s.slug}`;
      if (!subjects.has(hk)) subjects.set(hk, { exam, slug: s.slug, name: s.name, path: hubPath(exam, s.slug), years: [] });
      const page = {
        exam, slug: s.slug, name: s.name, year, path: pagePath(exam, s.slug, year), papers: s.papers, count: countRows(s.papers), // papers = the rows, count.papers = rows with a question paper
        pages: s.papers.reduce((n, p) => n + (p.pages || 0), 0),
        solutionPages: s.papers.reduce((n, p) => n + (p.sol?.pages || 0), 0),
        updated: newestDate(s.papers),
      };
      subjects.get(hk).years.push(page);
      pages.push(page);
      (byExamYear.get(key) || byExamYear.set(key, []).get(key)).push(page);
    }
  }
  for (const h of subjects.values()) {
    h.years.sort((a, b) => b.year - a.year);
    h.first = h.years[h.years.length - 1].year; h.last = h.years[0].year;
    h.count = countRows(h.years.flatMap((p) => p.papers));
    h.papers = h.count.papers;
    h.paperYears = h.years.filter((p) => p.count.papers).map((p) => p.year); // newest first
    h.solutionYears = h.years.filter((p) => p.count.solutions).map((p) => p.year);
    h.updated = h.years.map((p) => p.updated).filter(Boolean).sort().pop() || '';
  }
  for (const list of byExamYear.values()) list.sort((a, b) => collator.compare(a.name, b.name));
  return { hubs: [...subjects.values()].sort((a, b) => collator.compare(a.exam + a.name, b.exam + b.name)), pages, byExamYear };
}

/* ---------------------------------------------------------------- facts read from the papers */
const times = (page) => [...new Set(page.papers.map((p) => p.facts?.time).filter(Boolean))];
const insOf = (p) => (p.facts?.ins || []).filter((x) => typeof x === 'string' && x.length >= 12);
/** How many different things a row tells us: the paper itself (pages, language, time, date, code, sections, question count, marks, printed instructions), and its solution. */
export const factCount = (p) => {
  const f = p.facts || {};
  return [p.pages, f.lang, f.time, f.date, f.code, f.sections && f.sections.length, f.questions, f.marks, insOf(p).length >= 2, p.sol].filter(Boolean).length;
};
/**
 * A subject-year page is worth indexing when its best paper gives at least four facts, one of them the time or the printed instructions (SEO research
 * 2026-11-29: a page that only repeats its siblings is a thin page; it stays noindex, follow and out of the sitemap until the facts arrive). The facts of a row
 * without a paper were read from the solution's own copy of the paper's heading and count the same way. `indexFrom`
 * (site.config.json pastPapers.indexFrom) lets the owner start with the newest years: older years are noindex until it is lowered.
 */
export const isRich = (page, indexFrom = 0) => page.year >= (Number(indexFrom) || 0) && page.papers.some((p) => factCount(p) >= 4 && (p.facts?.time || insOf(p).length >= 2));

/* ---------------------------------------------------------------- titles and descriptions
   Patterns from the SEO research (docs/past-papers-publishing.md, "Search engines"): the subject leads on a subject page, the exam leads on a hub or a year,
   the year comes last, the level is said in words (Form Four). A page without a solution says "no answers". A page with solutions says so in English and Swahili
   ("solutions", "majibu": people search "csee 2023 physics past paper with solutions"): "with Solutions" when every paper has one, else the number of solutions. */
// Swahili words people search with (owner's request 2026-11-29: Swahili and English keywords in the titles)
export const SW = { csee: 'Kidato cha Nne', acsee: 'Kidato cha Sita', ftna: 'Kidato cha Pili', psle: 'Darasa la Saba', qt: 'Qualifying Test', gatce: 'Ualimu', dsee: 'Ualimu', dtee: 'Ualimu' };
export const SOURCE_LINE = 'Source: examination paper set by the National Examinations Council of Tanzania (NECTA), retyped by Mayobe Bros. Copyright NECTA.';
const firstFit = (cands, max) => cands.find((c) => c.length <= max) || cands[cands.length - 1];
/** The first form of the name whose title fits in 60 characters; the shortest title of the last form is used even when longer (head() then drops the brand). */
const titleFor = (forms, make, shortest) => { for (const f of forms) for (const c of make(f)) if (c.length <= 60) return c; const last = make(forms[forms.length - 1]); return last[shortest ?? last.length - 1]; };
const fits = (tries) => tries.find((d) => d.length >= 70 && d.length <= 160);
const PRIORITY = ['Physics', 'Chemistry', 'Biology', 'Basic Mathematics', 'Mathematics', 'English', 'Kiswahili', 'History', 'Geography'];

/** Title, heading, description and excerpt of an exam-year post (its name in lists stays "NECTA CSEE PAST PAPERS 2025 | MAYOBE BROS"). dataset = papersDataset() in papers-count.mjs */
export function yearPostMeta(exam, year, dataset) {
  const ex = EXAMS[exam], kind = kindOf(dataset), h1 = yearH1(exam, year, dataset);
  const what = `${ex.abbr} ${year} Past Paper`;
  const title = kind === 'solutions' ? firstFit([`${what} Solutions | Majibu ya Mitihani ${SW[exam]}`, `${what} Solutions | Majibu ${SW[exam]}`, `${what} Solutions`], 60)
    : kind !== 'papers' ? firstFit([...(kind === 'full' ? [`${what}s with Solutions | Majibu ${SW[exam]}`] : []), `${what}s and Solutions | Majibu ${SW[exam]}`, `${what}s & Solutions | Majibu ${SW[exam]}`, `${what}s & Solutions | Majibu`, `${what}s & Solutions`], 60)
      : firstFit([`${ex.abbr} ${year} Past Papers | Mitihani ya Zamani ${SW[exam]}`, `${ex.abbr} ${year} Past Papers | Mitihani ya Zamani`, `${ex.abbr} ${year} Past Papers: All Subjects (${ex.who}, NECTA)`, `${ex.abbr} ${year} Past Papers: All Subjects (${ex.who})`, `${ex.abbr} ${year} Past Papers: All Subjects`, `${ex.abbr} ${year} Past Papers`], 60);
  const names = dataset.subjects.map((s) => nameForms(s.name).slice(-1)[0]);
  const lead = PRIORITY.filter((n) => names.includes(n)).slice(0, 2);
  const eg = (lead.length === 2 ? lead : names.slice(0, 2));
  const inc = eg.length === 2 ? `, including ${eg[0]} and ${eg[1]}` : eg.length === 1 ? `, including ${eg[0]}` : '';
  const sub = plural(dataset.nSubjects, 'subject', 'subjects');
  if (kind !== 'papers') {
    const sols = plural(dataset.solutions, 'solution', 'solutions'), papers = plural(dataset.papers, 'NECTA question paper', 'NECTA question papers');
    const list = kind === 'solutions'
      ? [`${sols} by Mayobe Bros to the NECTA ${ex.abbr} ${year} papers in ${sub}${inc}, question by question. Soma majibu mtandaoni.`, `${sols} by Mayobe Bros to the NECTA ${ex.abbr} ${year} papers in ${sub}, question by question. Soma majibu mtandaoni.`]
      : [`${papers} for ${ex.abbr} ${year} and ${sols} by Mayobe Bros, in ${sub}${inc}. Soma mitihani na majibu mtandaoni.`, `${papers} for ${ex.abbr} ${year} and ${sols} by Mayobe Bros, in ${sub}. Soma mitihani na majibu mtandaoni.`];
    const text = fits(list) || list[1];
    return { title, h1, description: text, excerpt: text };
  }
  const tries = [
    `${plural(dataset.papers, 'NECTA question paper', 'NECTA question papers')} for ${ex.abbr} ${year} in ${sub}${inc}. Soma mtandaoni. Questions only, no answers.`,
    `${plural(dataset.papers, 'NECTA question paper', 'NECTA question papers')} for ${ex.abbr} ${year} in ${sub}. Open each online. Questions only, no answers.`,
    `NECTA ${ex.abbr} ${year} question papers in ${sub}. Open each paper online. Questions only, no answers.`,
  ];
  const description = fits(tries) || tries[2];
  return { title, h1, description, excerpt: description };
}

export function subjectYearMeta(page, opts = {}) {
  const ex = EXAMS[page.exam];
  const forms = nameForms(page.name);
  if (page.count.solutions) return solvedYearMeta(page, ex, forms, opts);
  const make = (name) => [`${name} ${page.year} Past Paper | Mtihani wa Zamani ${ex.abbr} ${SW[page.exam]}`, `${name} ${page.year} Past Paper | Mtihani ${ex.abbr} ${SW[page.exam]}`, `${name} ${page.year} Past Paper: ${ex.abbr} ${ex.who} (NECTA)`, `${name} ${page.year} Past Paper: ${ex.abbr} ${ex.who}`, `${name} ${page.year} Past Paper: ${ex.abbr}`, `${name} ${page.year} Past Paper`];
  const title = titleFor(forms, make, 3);
  const shown = forms[forms.length - 1];
  const h1 = `${page.name} ${page.year} Past Paper (${ex.abbr}, ${ex.who}) | Mtihani wa Zamani ${SW[page.exam]}`;
  const one = page.papers.length === 1 ? page.papers[0] : null;
  const what = one ? `${one.chip && one.chip !== 'Paper' ? `${shown} ${one.chip}` : shown} paper` : `${shown} papers (${page.papers.map((p) => p.chip).join(', ')})`;
  const bits = factBits(page);
  const tail = 'Soma mtandaoni. Question paper only, no answers.';
  const tries = [
    `Read the ${page.year} ${ex.abbr} ${what} online${bits.length ? `: ${bits.join(', ')}` : ''}. ${tail}`,
    `Read the ${page.year} ${ex.abbr} ${what} online. ${tail}`,
    `Read the ${page.year} ${ex.abbr} ${shown} paper online. ${tail}`,
  ];
  const description = fits(tries) || tries[2].slice(0, 160);
  return { title, h1, description, indexable: isRich(page, opts.indexFrom) };
}
// what a description says after the colon: the time, then the questions (one row) or the pages of the papers
function factBits(page, withPages = true) {
  const tm = times(page), f = (page.papers.length === 1 && page.papers[0].facts) || {}, bits = [];
  if (tm.length === 1) bits.push(tm[0].toLowerCase());
  if (f.questions) bits.push(`${f.questions} questions${f.sections?.length > 1 ? ` in Sections ${f.sections[0]} to ${f.sections[f.sections.length - 1]}` : ''}`);
  else if (withPages && page.pages) bits.push(plural(page.pages, 'page', 'pages'));
  return bits;
}
/** The same for a page that has a solution: "with Solutions" when every paper on it has one, the number of solutions when some have none, "Past Paper Solutions" when no paper is here. */
function solvedYearMeta(page, ex, forms, opts) {
  const kind = kindOf(page.count), { papers, solutions } = page.count, y = page.year, A = ex.abbr, sw = SW[page.exam];
  const shown = forms[forms.length - 1], PP = papers === 1 ? 'Past Paper' : 'Past Papers', S = plural(solutions, 'Solution', 'Solutions'), sols = S.toLowerCase();
  const chipsOf = (rows) => (rows.length === 1 && rows[0].chip === 'Paper' ? '' : ` (${rows.map((p) => p.chip).join(', ')})`);
  const phrase = kind === 'full' ? ['with Solutions', '& Solutions'] : [`and ${S}`, `& ${S}`];
  const title = titleFor(forms, kind === 'solutions'
    ? (n) => [`${n} ${y} Past Paper Solutions | Majibu ${A} ${sw}`, `${n} ${y} Past Paper Solutions | Majibu ya Mtihani ${A}`, `${n} ${y} Past Paper Solutions | Majibu ${A}`, `${n} ${y} Past Paper Solutions: ${A}`, `${A} ${n} ${y} Paper Solutions`, `${A} ${n} ${y} Solutions`]
    : (n) => [...phrase.map((w) => `${n} ${y} ${PP} ${w} | Majibu ${A}`), ...phrase.map((w) => `${n} ${y} ${PP} ${w}: ${A}`), `${A} ${n} ${y} ${papers === 1 ? 'Paper' : 'Papers'} ${phrase[1]}`, `${A} ${n} ${y} ${phrase[0]}`]);
  const h1 = kind === 'solutions' ? `${page.name} ${y} Past Paper Solutions (${A}, ${ex.who}) | Majibu ya Mtihani ${sw}`
    : `${page.name} ${y} ${PP} ${phrase[0]} (${A}, ${ex.who}) | ${papers === 1 ? 'Mtihani' : 'Mitihani'} na Majibu ${sw}`;
  const bits = factBits(page, false), more = bits.length ? `: ${bits.join(', ')}` : '';
  const read = papers === 1 ? 'Soma mtihani na majibu mtandaoni.' : 'Soma mitihani na majibu mtandaoni.', noun = papers === 1 ? 'paper' : 'papers', withFile = page.papers.filter((p) => p.file);
  let tries;
  if (kind === 'solutions') {
    const its = page.papers.length === 1 ? 'paper' : 'papers';
    const by = `${solutions === 1 ? 'Solution' : sols} by Mayobe Bros to the ${y} ${A} ${shown} past ${its}`;
    const about = page.papers.length === 1 && bits.length ? [`${by} (${[...(page.papers[0].chip === 'Paper' ? [] : [page.papers[0].chip]), ...bits].join(', ')}), question by question. Soma majibu mtandaoni.`] : [];
    tries = [...about, `${by}${chipsOf(page.papers)}, question by question. Soma majibu mtandaoni.`, `${by}, question by question. Soma majibu mtandaoni.`];
  } else if (kind === 'full' && solutions === papers) {
    tries = [`Read the ${y} ${A} ${shown} past ${noun} with solutions online${chipsOf(withFile)}${more}. ${read}`, `Read the ${y} ${A} ${shown} past ${noun} with solutions online${more}. ${read}`, `Read the ${y} ${A} ${shown} past ${noun} with solutions online. ${read}`];
  } else { // some papers have no solution, or some solutions have no paper: the numbers say it
    const counts = `${plural(papers, 'question paper', 'question papers')} and ${sols} by Mayobe Bros`;
    tries = [`Read the ${y} ${A} ${shown} past ${noun} online: ${counts}${bits.length && times(page).length === 1 ? `, ${bits[0]}` : ''}. ${read}`, `Read the ${y} ${A} ${shown} past ${noun} online: ${counts}. ${read}`];
  }
  return { title, h1, description: fits(tries) || tries[tries.length - 1].slice(0, 160), indexable: isRich(page, opts.indexFrom) };
}
export function subjectHubMeta(hub) {
  const ex = EXAMS[hub.exam];
  const forms = nameForms(hub.name);
  const span = hub.first === hub.last ? `${hub.first}` : `${hub.first} to ${hub.last}`;
  if (hub.count.solutions) return solvedHubMeta(hub, ex, forms, span);
  const make = (name) => [`${ex.abbr} ${name} Past Papers ${span} | Mitihani ya Zamani ${SW[hub.exam]}`, `${ex.abbr} ${name} Past Papers | Mitihani ya Zamani ${SW[hub.exam]}`, `${ex.abbr} ${name} Past Papers ${span} (${ex.who}, NECTA)`, `${ex.abbr} ${name} Past Papers ${span} (${ex.who})`, `${ex.abbr} ${name} Past Papers ${span}`, `${ex.abbr} ${name} Past Papers`];
  const title = titleFor(forms, make, 3);
  const shown = forms[forms.length - 1];
  const h1 = `${ex.abbr} ${hub.name} Past Papers, ${span} | Mitihani ya Zamani ${SW[hub.exam]}`;
  const tries = [
    `All ${ex.abbr} ${shown} papers from ${span} in one list (${plural(hub.papers, 'paper', 'papers')}), each linked to its own page. Soma mtandaoni. Question papers only, no answers.`,
    `All ${ex.abbr} ${shown} papers from ${span}, each linked to its own page. Soma mtandaoni. Question papers only, no answers.`,
    `${ex.abbr} ${shown} past papers, each linked to its own page. Soma mtandaoni. Question papers only, no answers.`,
  ];
  const description = fits(tries) || tries[2];
  return { title, h1, description, indexable: hub.years.length >= 3 };
}
/** A subject with solutions: which years have them is always said (they start in 2020, the papers often much earlier). */
function solvedHubMeta(hub, ex, forms, span) {
  const A = ex.abbr, sw = SW[hub.exam], shown = forms[forms.length - 1], sols = plural(hub.count.solutions, 'solution', 'solutions'), solved = yearsText(hub.solutionYears);
  const indexable = hub.years.length >= 3, apart = hub.years.length > 1 ? ', each year on its own page' : '';
  if (!hub.count.papers) {
    const title = titleFor(forms, (n) => [`${A} ${n} Past Paper Solutions ${span} | Majibu ${sw}`, `${A} ${n} Past Paper Solutions | Majibu ${sw}`, `${A} ${n} Past Paper Solutions ${span}`, `${A} ${n} Past Paper Solutions`, `${A} ${n} Solutions`]);
    const tries = [`${sols} by Mayobe Bros to the ${A} ${shown} papers of ${solved}, question by question${apart}. Soma majibu mtandaoni.`, `${sols} by Mayobe Bros to the ${A} ${shown} papers of ${solved}, question by question. Soma majibu mtandaoni.`];
    return { title, h1: `${A} ${hub.name} Past Paper Solutions, ${span} | Majibu ya Mitihani ${sw}`, description: fits(tries) || tries[1], indexable };
  }
  const title = titleFor(forms, (n) => [`${A} ${n} Past Papers and Solutions | Majibu ${sw}`, `${A} ${n} Past Papers & Solutions | Majibu ${sw}`, `${A} ${n} Past Papers and Solutions | Majibu`, `${A} ${n} Past Papers & Solutions | Majibu`, `${A} ${n} Past Papers & Solutions`, `${A} ${n} Papers & Solutions`]);
  const from = `${hub.paperYears.length > 1 ? 'from' : 'of'} ${spanOf(hub.paperYears)}`, papers = plural(hub.papers, 'paper', 'papers');
  const tries = [
    `${A} ${shown} past papers ${from} (${papers}) and solutions for ${solved}${apart}. Soma mitihani na majibu mtandaoni.`,
    `${A} ${shown} past papers ${from} and solutions for ${solved}${apart}. Soma mitihani na majibu.`,
    `${A} ${shown} past papers and solutions for ${solved}. Soma mitihani na majibu mtandaoni.`,
  ];
  return { title, h1: `${A} ${hub.name} Past Papers and Solutions, ${span} | Mitihani na Majibu ${sw}`, description: fits(tries) || tries[2], indexable };
}
/** years (newest first) -> "1991 to 2025" */
const spanOf = (years) => (years.length > 1 ? `${years[years.length - 1]} to ${years[0]}` : `${years[0]}`);

/** data/solutions.json: how many solutions each exam year has and the page that lists them. A year whose post is not built (urlOf gives '') is left out, so no link can be dead. */
export function solutionsIndex(manifest, urlOf) {
  const byExam = new Map();
  let updated = '';
  for (const [key, entry] of Object.entries(manifest.years || {})) {
    const [exam, y] = key.split('-'), rows = entry.subjects.flatMap((s) => s.papers).filter((p) => p.sol), url = rows.length ? urlOf(exam, Number(y)) : '';
    if (!url) continue;
    updated = [updated, newestDate(rows.map((p) => ({ sol: p.sol })))].sort().pop();
    (byExam.get(exam) || byExam.set(exam, []).get(exam)).push({ year: Number(y), solutions: rows.length, url });
  }
  const sum = (list) => list.reduce((n, x) => n + x.solutions, 0);
  const exams = SEARCH_ORDER.filter((x) => byExam.has(x)).map((exam) => { const years = byExam.get(exam).sort((a, b) => b.year - a.year); return { exam, solutions: sum(years), years }; });
  return { v: 1, updated, total: sum(exams), exams };
}

/* ---------------------------------------------------------------- html */
const crumbHtml = (items, e) => `<nav class="pp-crumbs" aria-label="Breadcrumb"><ol>${items.map((it, i) => (i === items.length - 1 ? `<li aria-current="page">${e(it[0])}</li>` : `<li><a href="${e(it[1])}">${e(it[0])}</a></li>`)).join('')}</ol></nav>`;

// a drawn sheet for the hero (decorative): the exam's colour, the exam, the year and the subject, with lines for text and a small QR-like mark
const sheetHtml = (exam, line1, year, e) => `<div class="pp-sheet pp-x-${e(exam)}" aria-hidden="true"><div class="pp-sheet-paper"><span class="pp-sheet-tag">${e(EXAMS[exam].abbr)}</span><span class="pp-sheet-year">${e(year)}</span><span class="pp-sheet-subj">${e(line1)}</span><i></i><i></i><i></i><i></i><i></i><i class="pp-sheet-short"></i><span class="pp-sheet-qr"></span></div></div>`;

/** "papers", "solutions" or "papers and solutions": what a list of pages holds. */
const holds = (pages) => { const p = pages.some((x) => x.count.papers), s = pages.some((x) => x.count.solutions); return p && s ? 'papers and solutions' : s ? 'solutions' : 'papers'; };

function chips(list, e) {
  return `<ul class="pp-chips">${list.map(([label, href, current]) => `<li>${current ? `<span class="pp-chip-link is-current" aria-current="page">${e(label)}</span>` : `<a class="pp-chip-link pp-chip-link--ink" href="${e(href)}">${e(label)}</a>`}</li>`).join('')}</ul>`;
}

const root = (ctx, exam, extra = '') => `<div class="pp pp--page pp-x-${ctx.e(exam)}" data-pp data-pdf-base="${ctx.e(ctx.pdfBase)}" data-view-base="${ctx.e(ctx.viewBase)}" data-trust="${ctx.e((ctx.trust || []).join(' '))}"${extra}>`;

export function subjectYearHtml(page, ctx, hub) {
  const { e, u } = ctx;
  const ex = EXAMS[page.exam];
  const meta = subjectYearMeta(page);
  const tm = times(page);
  const multi = page.papers.length > 1;
  const kind = kindOf(page.count), { papers: nPapers, solutions: nSols } = page.count;
  const names = nameForms(page.name);
  const shortName = names[names.length - 1];
  const time = tm.length === 1 ? ['Time allowed', tm[0]] : null;
  const stat = kind === 'papers' ? [['Papers', nPapers], ['Pages', page.pages || '-'], time || ['Year', page.year]]
    : kind === 'solutions' ? [[nSols === 1 ? 'Solution' : 'Solutions', nSols], ['Pages', page.solutionPages || '-'], time || ['Year', page.year]]
      : [[nPapers === 1 ? 'Paper' : 'Papers', nPapers], [nSols === 1 ? 'Solution' : 'Solutions', nSols], time || ['Year', page.year]];
  const stats = stat.map(([l, v]) => `<div class="pp-stat"><dt>${e(l)}</dt><dd>${e(String(v))}</dd></div>`).join('');
  const lead = kind === 'solutions'
    ? `${plural(nSols, 'solution', 'solutions')} by Mayobe Bros to the ${page.year} ${multi ? 'papers' : 'paper'} of the ${ex.name} (${ex.who}). ${nSols === 1 ? 'It goes through the paper' : 'Each one goes through its paper'} question by question. The question ${multi ? 'papers are' : 'paper is'} not on the site yet.`
    : kind !== 'papers' ? `${plural(nPapers, 'question paper', 'question papers')} from the ${ex.name} (${ex.who}), ${page.year}, and ${plural(nSols, 'solution', 'solutions')} by Mayobe Bros. Choose one to read it on this page, in the paper viewer.`
      : `${plural(page.papers.length, 'paper', 'papers')}${page.pages ? `, ${plural(page.pages, 'page', 'pages')} in all` : ''}, from the ${ex.name} (${ex.who}), ${page.year}. ${multi ? 'Choose a paper to read it' : 'Read it'} on this page, in the paper viewer.`;

  const crumbs = [['Past papers', ctx.labelHref], [ex.abbr, ctx.sectionHref], [shortName, u(hub.path)], [String(page.year), '']];
  const title = `${page.name} ${page.year}`;
  const readWhat = kind === 'solutions' ? (nSols === 1 ? 'solution' : 'solutions') : kind === 'papers' ? 'paper' : nPapers === 1 && nSols === 1 ? 'paper and its solution' : `${nPapers === 1 ? 'paper' : 'papers'} and ${nSols === 1 ? 'solution' : 'solutions'}`;
  const unsolved = page.papers.filter((p) => p.file && !p.sol).map((p) => p.chip);
  const note = noteHtml(page.count, kind === 'papers' ? `This is the question paper only. Solutions are not published yet. ${SOURCE_LINE}` : SOURCE_LINE, e, unsolved.length ? `There is no solution here for ${joinList(unsolved)}. ` : '');

  // the facts and the instructions come straight from each paper
  const factBlocks = page.papers.map((p) => {
    const f = p.facts || {};
    const pairs = [
      ['Pages', p.pages ? String(p.pages) : ''], ['Language', f.lang === 'sw' ? 'Kiswahili' : f.lang === 'en' ? 'English' : ''],
      ['Time allowed', f.time || ''], ['Date and session', f.date || ''], ['Subject code', f.code || ''],
      ['Sections', f.sections?.length ? f.sections.join(', ') : ''], ['Questions', f.questions ? String(f.questions) : ''], ['Marks', f.marks ? String(f.marks) : ''],
    ].filter(([, v]) => v);
    const ins = insOf(p);
    if (pairs.length < 2 && !ins.length) return '';
    return `<article class="pp-fact">${multi ? `<h3 class="pp-fact-h">${e(p.chip)}</h3>` : ''}<dl class="pp-facts">${pairs.map(([k, v]) => `<div><dt>${e(k)}</dt><dd>${e(v)}</dd></div>`).join('')}</dl>${ins.length ? `<h3 class="pp-fact-sub">Instructions printed on the paper</h3><ol class="pp-ins">${ins.map((x) => `<li>${e(x)}</li>`).join('')}</ol>` : ''}</article>`;
  }).filter(Boolean).join('');

  // about the solution(s): only what the data says (pages, date) and what is true of every one of them
  const solved = page.papers.filter((p) => p.sol), dates = [...new Set(solved.map((p) => newestDate([{ sol: p.sol }])).filter(Boolean))].sort();
  const solPairs = [
    ...solved.map((p) => [multi ? p.chip : 'Pages', multi ? plural(p.sol.pages, 'page', 'pages') : String(p.sol.pages)]),
    ...(dates.length ? [['Published', dates.length === 1 ? longDate(dates[0]) : `${longDate(dates[0])} to ${longDate(dates[dates.length - 1])}`]] : []),
  ];
  const aboutSolutions = solved.length ? `<section class="pp-block" aria-labelledby="sol"><h2 id="sol" class="pp-h2">About the ${solved.length === 1 ? 'solution' : 'solutions'}</h2><article class="pp-fact"><dl class="pp-facts">${solPairs.map(([k, v]) => `<div><dt>${e(k)}</dt><dd>${e(v)}</dd></div>`).join('')}</dl><p class="pp-fact-p">${solved.length === 1 ? 'The solution goes through the paper' : 'Each solution goes through its paper'} question by question and marks each answer. ${e(SOLUTIONS_LINE)}</p><p class="pp-fact-p">Found a mistake? <a href="${e(ctx.contactHref)}">Tell us on the contact page</a>.</p></article></section>` : '';

  const other = hub.years.filter((y) => y.year !== page.year).sort((a, b) => Math.abs(a.year - page.year) - Math.abs(b.year - page.year) || b.year - a.year).slice(0, 10).sort((a, b) => b.year - a.year);
  const otherYears = other.length ? `<section class="pp-block" aria-labelledby="oy"><h2 id="oy" class="pp-h2">More ${e(ex.abbr)} ${e(shortName)} ${holds(other)}</h2>${chips(other.map((y) => [String(y.year), u(y.path)]), e)}${hub.years.length > other.length + 1 ? `<p class="pp-more"><a href="${e(u(hub.path))}">All ${hub.years.length} years of ${e(ex.abbr)} ${e(shortName)} ${ic('arrow', 'pp-ico')}</a></p>` : ''}</section>` : '';
  const sameYear = ctx.sameYear.filter((s) => s.slug !== page.slug);
  const yearHolds = holds([page, ...sameYear]);
  const yearLink = `<p class="pp-more"><a href="${e(ctx.yearPostHref)}">All ${e(ex.abbr)} ${page.year} ${yearHolds === 'solutions' ? yearHolds : `past ${yearHolds}`} ${ic('arrow', 'pp-ico')}</a></p>`;
  const otherSubjects = sameYear.length ? `<section class="pp-block" aria-labelledby="os"><h2 id="os" class="pp-h2">Other ${e(ex.abbr)} ${page.year} ${holds(sameYear)}</h2>${chips(sameYear.map((s) => [nameForms(s.name).slice(-1)[0], u(s.path)]), e)}${yearLink}</section>` : yearLink;

  return `${root(ctx, page.exam, ` data-ctx="${e(`NECTA ${ex.abbr} ${page.year}`)}"`)}
<section class="pp-hero pp-hero--sheet"><div class="pp-wrap pp-hero-grid">
<div class="pp-hero-copy">
${crumbHtml(crumbs, e)}
<p class="pp-eyebrow"><span>${e(ex.name)}</span></p>
<h1 class="pp-h1">${e(meta.h1)}</h1>
<p class="pp-lead">${e(lead)}</p>
<dl class="pp-stats" aria-label="${kind === 'papers' ? 'This paper' : 'This page'} in numbers">${stats}</dl>
</div>
${sheetHtml(page.exam, shortName, page.year, e)}
</div></section>
<section class="pp-body"><div class="pp-wrap pp-narrow">
<section class="pp-block" aria-labelledby="rp"><h2 id="rp" class="pp-h2">Read the ${e(title)} ${readWhat}</h2>
<div class="pp-card pp-card--solo" id="s-${e(page.slug)}">${paperRows(page.papers, page.name, e, { lang: true })}</div>
${note}
<noscript><p class="pp-noscript">Turn on JavaScript to read the ${readWhat} on this page.</p></noscript>
</section>
${factBlocks ? `<section class="pp-block" aria-labelledby="pf"><h2 id="pf" class="pp-h2">About this paper</h2>${factBlocks}</section>` : ''}
${aboutSolutions}
${otherYears}
${otherSubjects}
</div></section>
</div>`;
}

export function subjectHubHtml(hub, ctx) {
  const { e, u } = ctx;
  const ex = EXAMS[hub.exam];
  const meta = subjectHubMeta(hub);
  const names = nameForms(hub.name);
  const shortName = names[names.length - 1];
  const pages = hub.years.reduce((n, y) => n + y.pages, 0);
  const kind = kindOf(hub.count), nSols = hub.count.solutions, sols = plural(nSols, 'solution', 'solutions'), solvedYears = yearsText(hub.solutionYears);
  const span = hub.first === hub.last ? `${hub.first}` : `${hub.first} to ${hub.last}`;
  const lead = kind === 'solutions' ? `${sols} by Mayobe Bros to the ${ex.name} (${ex.who}) papers of ${solvedYears}. Each one goes through its paper question by question. The question papers are not on the site yet.`
    : kind !== 'papers' ? `${plural(hub.papers, 'paper', 'papers')} in ${plural(hub.paperYears.length, 'year', 'years')}, ${spanOf(hub.paperYears)}, from the ${ex.name} (${ex.who}), and ${sols} by Mayobe Bros for ${solvedYears}. Each one opens on this page, in the paper viewer.`
      : `${plural(hub.papers, 'paper', 'papers')} in ${plural(hub.years.length, 'year', 'years')}, ${span}, from the ${ex.name} (${ex.who}). Open a year to read the paper on this page, in the paper viewer.`;
  const solPages = hub.years.reduce((n, y) => n + y.solutionPages, 0);
  const stats = [['Years', hub.years.length], ...(kind === 'papers' ? [['Papers', hub.papers], ['Pages', pages]] : kind === 'solutions' ? [['Solutions', nSols], ['Pages', solPages]] : [['Papers', hub.papers], ['Solutions', nSols]])].map(([l, v]) => `<div class="pp-stat"><dt>${e(l)}</dt><dd>${e(v.toLocaleString('en-US'))}</dd></div>`).join('');
  const crumbs = [['Past papers', ctx.labelHref], [ex.abbr, ctx.sectionHref], [shortName, '']];
  const cards = hub.years.map((y) => {
    const tm = times(y);
    return `<li class="pp-card" data-ctx="${e(`NECTA ${ex.abbr} ${y.year}`)}" id="y-${y.year}"><div class="pp-card-head"><h2 class="pp-card-title"><a class="pp-card-link" href="${e(u(y.path))}">${e(ex.abbr)} ${y.year}</a></h2><span class="pp-count">${e([countText(y.count), tm.length === 1 && !y.count.solutions ? tm[0] : ''].filter(Boolean).join(' · '))}</span></div>${paperRows(y.papers, hub.name, e, { lang: true })}</li>`;
  }).join('\n');
  const others = ctx.otherSubjects.slice(0, 40);
  const moreSubjects = others.length ? `<section class="pp-block" aria-labelledby="oss"><h2 id="oss" class="pp-h2">More ${e(ex.abbr)} subjects</h2>${chips(others.map((s) => [nameForms(s.name).slice(-1)[0], u(s.path)]), e)}<p class="pp-more"><a href="${e(ctx.sectionHref)}">All ${e(ex.abbr)} past papers ${ic('arrow', 'pp-ico')}</a></p></section>` : '';
  return `${root(ctx, hub.exam)}
<section class="pp-hero pp-hero--sheet"><div class="pp-wrap pp-hero-grid">
<div class="pp-hero-copy">
${crumbHtml(crumbs, e)}
<p class="pp-eyebrow"><span>${e(ex.name)}</span></p>
<h1 class="pp-h1">${e(meta.h1)}</h1>
<p class="pp-lead">${e(lead)}</p>
<dl class="pp-stats" aria-label="This subject in numbers">${stats}</dl>
</div>
${sheetHtml(hub.exam, shortName, hub.last === hub.first ? hub.last : `${hub.first}-${String(hub.last).slice(2)}`, e)}
</div></section>
<section class="pp-body"><div class="pp-wrap">
<ul class="pp-grid pp-grid--years">
${cards}
</ul>
${noteHtml(hub.count, SOURCE_LINE, e)}
${moreSubjects}
</div></section>
</div>`;
}
