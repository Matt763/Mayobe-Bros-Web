// The pages under /past-papers/: one page for every exam + subject + year (the QR code on each paper leads to it) and one hub for every exam + subject
// (all its years). Pure functions: no file or network access, everything inserted is escaped. The data is content/papers-manifest.json (format v2,
// docs/past-papers-publishing.md); every sentence on these pages comes from that data (page counts, and the time, sections and instructions read from
// the paper's own text). Nothing is said about solutions, answers or marking schemes: there are none.
//
//   buildPaperPages(manifest) -> { hubs: [...], pages: [...], byExamYear: Map }
//   subjectYearHtml(page, ctx) / subjectHubHtml(hub, ctx) -> string for inside <main id="main">
//   subjectYearMeta(page) / subjectHubMeta(hub) -> { title, h1, description, indexable, ... }
//
// ctx: { u, e, pdfBase, viewBase, trust, siblingsHref, yearPostHref, sectionHref, labelHref, categoryHref }
import { EXAMS, ic } from './papers-app.mjs';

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
const dayOf = (d) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : '');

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
        exam, slug: s.slug, name: s.name, year, path: pagePath(exam, s.slug, year), papers: s.papers,
        pages: s.papers.reduce((n, p) => n + (p.pages || 0), 0),
        updated: s.papers.map((p) => dayOf(p.date)).filter(Boolean).sort().pop() || '',
      };
      subjects.get(hk).years.push(page);
      pages.push(page);
      (byExamYear.get(key) || byExamYear.set(key, []).get(key)).push(page);
    }
  }
  for (const h of subjects.values()) {
    h.years.sort((a, b) => b.year - a.year);
    h.first = h.years[h.years.length - 1].year; h.last = h.years[0].year;
    h.papers = h.years.reduce((n, p) => n + p.papers.length, 0);
    h.updated = h.years.map((p) => p.updated).filter(Boolean).sort().pop() || '';
  }
  for (const list of byExamYear.values()) list.sort((a, b) => collator.compare(a.name, b.name));
  return { hubs: [...subjects.values()].sort((a, b) => collator.compare(a.exam + a.name, b.exam + b.name)), pages, byExamYear };
}

/* ---------------------------------------------------------------- facts read from the papers */
const times = (page) => [...new Set(page.papers.map((p) => p.facts?.time).filter(Boolean))];
const insOf = (p) => (p.facts?.ins || []).filter((x) => typeof x === 'string' && x.length >= 12);
/** How many different things the paper itself tells us (pages, language, time, date, code, sections, question count, marks, printed instructions). */
export const factCount = (p) => {
  const f = p.facts || {};
  return [p.pages, f.lang, f.time, f.date, f.code, f.sections && f.sections.length, f.questions, f.marks, insOf(p).length >= 2].filter(Boolean).length;
};
/**
 * A subject-year page is worth indexing when its best paper gives at least four facts, one of them the time or the printed instructions (SEO research
 * 2026-11-29: a page that only repeats its siblings is a thin page; it stays noindex, follow and out of the sitemap until the facts arrive). `indexFrom`
 * (site.config.json pastPapers.indexFrom) lets the owner start with the newest years: older years are noindex until it is lowered.
 */
export const isRich = (page, indexFrom = 0) => page.year >= (Number(indexFrom) || 0) && page.papers.some((p) => factCount(p) >= 4 && (p.facts?.time || insOf(p).length >= 2));

/* ---------------------------------------------------------------- titles and descriptions
   Patterns from the SEO research (docs/past-papers-publishing.md, "Search engines"): the subject leads on a subject page, the exam leads on a hub or a year,
   the year comes last, the level is said in words (Form Four), and nothing is ever said about answers, solutions or marking schemes. */
// Swahili words people search with (owner's request 2026-11-29: Swahili and English keywords in the titles)
export const SW = { csee: 'Kidato cha Nne', acsee: 'Kidato cha Sita', ftna: 'Kidato cha Pili', psle: 'Darasa la Saba', qt: 'Qualifying Test', gatce: 'Ualimu', dsee: 'Ualimu', dtee: 'Ualimu' };
export const SOURCE_LINE = 'Source: examination paper set by the National Examinations Council of Tanzania (NECTA), retyped by Mayobe Bros. Copyright NECTA.';
const firstFit = (cands, max) => cands.find((c) => c.length <= max) || cands[cands.length - 1];
const PRIORITY = ['Physics', 'Chemistry', 'Biology', 'Basic Mathematics', 'Mathematics', 'English', 'Kiswahili', 'History', 'Geography'];

/** Title, description and excerpt of an exam-year post (its heading stays "NECTA CSEE PAST PAPERS 2025 | MAYOBE BROS"). dataset = { subjects: [{name}], papers, nSubjects } */
export function yearPostMeta(exam, year, dataset) {
  const ex = EXAMS[exam];
  const title = firstFit([`${ex.abbr} ${year} Past Papers | Mitihani ya Zamani ${SW[exam]}`, `${ex.abbr} ${year} Past Papers | Mitihani ya Zamani`, `${ex.abbr} ${year} Past Papers: All Subjects (${ex.who}, NECTA)`, `${ex.abbr} ${year} Past Papers: All Subjects (${ex.who})`, `${ex.abbr} ${year} Past Papers: All Subjects`, `${ex.abbr} ${year} Past Papers`], 60);
  const names = dataset.subjects.map((s) => nameForms(s.name).slice(-1)[0]);
  const lead = PRIORITY.filter((n) => names.includes(n)).slice(0, 2);
  const eg = (lead.length === 2 ? lead : names.slice(0, 2));
  const inc = eg.length === 2 ? `, including ${eg[0]} and ${eg[1]}` : eg.length === 1 ? `, including ${eg[0]}` : '';
  const sub = plural(dataset.nSubjects, 'subject', 'subjects');
  const tries = [
    `${plural(dataset.papers, 'NECTA question paper', 'NECTA question papers')} for ${ex.abbr} ${year} in ${sub}${inc}. Soma mtandaoni. Questions only, no answers.`,
    `${plural(dataset.papers, 'NECTA question paper', 'NECTA question papers')} for ${ex.abbr} ${year} in ${sub}. Open each online. Questions only, no answers.`,
    `NECTA ${ex.abbr} ${year} question papers in ${sub}. Open each paper online. Questions only, no answers.`,
  ];
  const description = tries.find((d) => d.length >= 70 && d.length <= 160) || tries[2];
  return { title, description, excerpt: description };
}

export function subjectYearMeta(page, opts = {}) {
  const ex = EXAMS[page.exam];
  const forms = nameForms(page.name);
  const make = (name) => [`${name} ${page.year} Past Paper | Mtihani wa Zamani ${ex.abbr} ${SW[page.exam]}`, `${name} ${page.year} Past Paper | Mtihani ${ex.abbr} ${SW[page.exam]}`, `${name} ${page.year} Past Paper: ${ex.abbr} ${ex.who} (NECTA)`, `${name} ${page.year} Past Paper: ${ex.abbr} ${ex.who}`, `${name} ${page.year} Past Paper: ${ex.abbr}`, `${name} ${page.year} Past Paper`];
  // the first form of the name whose title fits in 60 characters; the shortest title of the last form is used even when longer (head() then drops the brand)
  const title = (() => { for (const f of forms) for (const c of make(f)) if (c.length <= 60) return c; return make(forms[forms.length - 1])[3]; })();
  const shown = forms[forms.length - 1];
  const h1 = `${page.name} ${page.year} Past Paper (${ex.abbr}, ${ex.who}) | Mtihani wa Zamani ${SW[page.exam]}`;
  const tm = times(page);
  const one = page.papers.length === 1 ? page.papers[0] : null;
  const f = one?.facts || {};
  const what = one ? `${one.chip && one.chip !== 'Paper' ? `${shown} ${one.chip}` : shown} paper` : `${shown} papers (${page.papers.map((p) => p.chip).join(', ')})`;
  const bits = [];
  if (tm.length === 1) bits.push(tm[0].toLowerCase().replace(/^(\d)/, '$1'));
  if (f.questions) bits.push(`${f.questions} questions${f.sections?.length > 1 ? ` in Sections ${f.sections[0]} to ${f.sections[f.sections.length - 1]}` : ''}`);
  else if (page.pages) bits.push(plural(page.pages, 'page', 'pages'));
  const tail = 'Soma mtandaoni. Question paper only, no answers.';
  const tries = [
    `Read the ${page.year} ${ex.abbr} ${what} online${bits.length ? `: ${bits.join(', ')}` : ''}. ${tail}`,
    `Read the ${page.year} ${ex.abbr} ${what} online. ${tail}`,
    `Read the ${page.year} ${ex.abbr} ${shown} paper online. ${tail}`,
  ];
  const description = tries.find((d) => d.length >= 70 && d.length <= 160) || tries[2].slice(0, 160);
  return { title, h1, description, indexable: isRich(page, opts.indexFrom) };
}
export function subjectHubMeta(hub) {
  const ex = EXAMS[hub.exam];
  const forms = nameForms(hub.name);
  const span = hub.first === hub.last ? `${hub.first}` : `${hub.first} to ${hub.last}`;
  const make = (name) => [`${ex.abbr} ${name} Past Papers ${span} | Mitihani ya Zamani ${SW[hub.exam]}`, `${ex.abbr} ${name} Past Papers | Mitihani ya Zamani ${SW[hub.exam]}`, `${ex.abbr} ${name} Past Papers ${span} (${ex.who}, NECTA)`, `${ex.abbr} ${name} Past Papers ${span} (${ex.who})`, `${ex.abbr} ${name} Past Papers ${span}`, `${ex.abbr} ${name} Past Papers`];
  const title = (() => { for (const f of forms) for (const c of make(f)) if (c.length <= 60) return c; return make(forms[forms.length - 1])[3]; })();
  const shown = forms[forms.length - 1];
  const h1 = `${ex.abbr} ${hub.name} Past Papers, ${span} | Mitihani ya Zamani ${SW[hub.exam]}`;
  const tries = [
    `All ${ex.abbr} ${shown} papers from ${span} in one list (${plural(hub.papers, 'paper', 'papers')}), each linked to its own page. Soma mtandaoni. Question papers only, no answers.`,
    `All ${ex.abbr} ${shown} papers from ${span}, each linked to its own page. Soma mtandaoni. Question papers only, no answers.`,
    `${ex.abbr} ${shown} past papers, each linked to its own page. Soma mtandaoni. Question papers only, no answers.`,
  ];
  const description = tries.find((d) => d.length >= 70 && d.length <= 160) || tries[2];
  return { title, h1, description, indexable: hub.years.length >= 3 };
}

/* ---------------------------------------------------------------- html */
const crumbHtml = (items, e) => `<nav class="pp-crumbs" aria-label="Breadcrumb"><ol>${items.map((it, i) => (i === items.length - 1 ? `<li aria-current="page">${e(it[0])}</li>` : `<li><a href="${e(it[1])}">${e(it[0])}</a></li>`)).join('')}</ol></nav>`;

// a drawn sheet for the hero (decorative): the exam's colour, the exam, the year and the subject, with lines for text and a small QR-like mark
const sheetHtml = (exam, line1, year, e) => `<div class="pp-sheet pp-x-${e(exam)}" aria-hidden="true"><div class="pp-sheet-paper"><span class="pp-sheet-tag">${e(EXAMS[exam].abbr)}</span><span class="pp-sheet-year">${e(year)}</span><span class="pp-sheet-subj">${e(line1)}</span><i></i><i></i><i></i><i></i><i></i><i class="pp-sheet-short"></i><span class="pp-sheet-qr"></span></div></div>`;

const viewButton = `<button type="button" class="pp-btn pp-btn--fill" data-act="open">${ic('eye', 'pp-ico pp-ico--btn')}<span>View paper</span></button>`;

function paperRow(p, title, e) {
  const bits = [p.pages ? plural(p.pages, 'page', 'pages') : '', p.facts?.time ? p.facts.time : '', p.facts?.lang === 'sw' ? 'Kiswahili' : ''].filter(Boolean).join(' · ');
  return `<li class="pp-row" data-t="${e(title)}" data-p="${e(p.file)}"${p.view ? ' data-v="1"' : ''} data-l="${e(p.chip)}"><div class="pp-row-name"><span class="pp-chip">${e(p.chip)}</span>${bits ? `<span class="pp-meta">${e(bits)}</span>` : ''}</div><div class="pp-actions">${viewButton}</div></li>`;
}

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
  const names = nameForms(page.name);
  const shortName = names[names.length - 1];
  const stat = [['Papers', page.papers.length], ['Pages', page.pages || '-'], [tm.length === 1 ? 'Time allowed' : 'Year', tm.length === 1 ? tm[0] : page.year]];
  const stats = stat.map(([l, v]) => `<div class="pp-stat"><dt>${e(l)}</dt><dd>${e(String(v))}</dd></div>`).join('');
  const lead = `${plural(page.papers.length, 'paper', 'papers')}${page.pages ? `, ${plural(page.pages, 'page', 'pages')} in all` : ''}, from the ${ex.name} (${ex.who}), ${page.year}. ${multi ? 'Choose a paper to read it' : 'Read it'} on this page, in the paper viewer.`;

  const crumbs = [['Past papers', ctx.labelHref], [ex.abbr, ctx.sectionHref], [shortName, u(hub.path)], [String(page.year), '']];
  const title = `${page.name} ${page.year}`;
  const rows = page.papers.map((p) => paperRow(p, `${page.name}${p.chip && p.chip !== 'Paper' ? ` · ${p.chip}` : ''}`, e)).join('');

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

  const other = hub.years.filter((y) => y.year !== page.year).sort((a, b) => Math.abs(a.year - page.year) - Math.abs(b.year - page.year) || b.year - a.year).slice(0, 10).sort((a, b) => b.year - a.year);
  const otherYears = other.length ? `<section class="pp-block" aria-labelledby="oy"><h2 id="oy" class="pp-h2">More ${e(ex.abbr)} ${e(shortName)} papers</h2>${chips(other.map((y) => [String(y.year), u(y.path)]), e)}${hub.years.length > other.length + 1 ? `<p class="pp-more"><a href="${e(u(hub.path))}">All ${hub.years.length} years of ${e(ex.abbr)} ${e(shortName)} ${ic('arrow', 'pp-ico')}</a></p>` : ''}</section>` : '';
  const sameYear = ctx.sameYear.filter((s) => s.slug !== page.slug);
  const otherSubjects = sameYear.length ? `<section class="pp-block" aria-labelledby="os"><h2 id="os" class="pp-h2">Other ${e(ex.abbr)} ${page.year} papers</h2>${chips(sameYear.map((s) => [nameForms(s.name).slice(-1)[0], u(s.path)]), e)}<p class="pp-more"><a href="${e(ctx.yearPostHref)}">All ${e(ex.abbr)} ${page.year} past papers ${ic('arrow', 'pp-ico')}</a></p></section>` : `<p class="pp-more"><a href="${e(ctx.yearPostHref)}">All ${e(ex.abbr)} ${page.year} past papers ${ic('arrow', 'pp-ico')}</a></p>`;

  return `${root(ctx, page.exam, ` data-ctx="${e(`NECTA ${ex.abbr} ${page.year}`)}"`)}
<section class="pp-hero pp-hero--sheet"><div class="pp-wrap pp-hero-grid">
<div class="pp-hero-copy">
${crumbHtml(crumbs, e)}
<p class="pp-eyebrow"><span>${e(ex.name)}</span></p>
<h1 class="pp-h1">${e(meta.h1)}</h1>
<p class="pp-lead">${e(lead)}</p>
<dl class="pp-stats" aria-label="This paper in numbers">${stats}</dl>
</div>
${sheetHtml(page.exam, shortName, page.year, e)}
</div></section>
<section class="pp-body"><div class="pp-wrap pp-narrow">
<section class="pp-block" aria-labelledby="rp"><h2 id="rp" class="pp-h2">Read the ${e(title)} paper</h2>
<div class="pp-card pp-card--solo" id="s-${e(page.slug)}"><ul class="pp-rows">${rows}</ul></div>
<p class="pp-note">This is the question paper only. Solutions are not published yet. ${e(SOURCE_LINE)}</p>
<noscript><p class="pp-noscript">Turn on JavaScript to read the paper on this page.</p></noscript>
</section>
${factBlocks ? `<section class="pp-block" aria-labelledby="pf"><h2 id="pf" class="pp-h2">About this paper</h2>${factBlocks}</section>` : ''}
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
  const span = hub.first === hub.last ? `${hub.first}` : `${hub.first} to ${hub.last}`;
  const lead = `${plural(hub.papers, 'paper', 'papers')} in ${plural(hub.years.length, 'year', 'years')}, ${span}, from the ${ex.name} (${ex.who}). Open a year to read the paper on this page, in the paper viewer.`;
  const stats = [['Years', hub.years.length], ['Papers', hub.papers], ['Pages', pages]].map(([l, v]) => `<div class="pp-stat"><dt>${e(l)}</dt><dd>${e(v.toLocaleString('en-US'))}</dd></div>`).join('');
  const crumbs = [['Past papers', ctx.labelHref], [ex.abbr, ctx.sectionHref], [shortName, '']];
  const cards = hub.years.map((y) => {
    const rows = y.papers.map((p) => paperRow(p, `${hub.name}${p.chip && p.chip !== 'Paper' ? ` · ${p.chip}` : ''}`, e)).join('');
    const tm = times(y);
    return `<li class="pp-card" data-ctx="${e(`NECTA ${ex.abbr} ${y.year}`)}" id="y-${y.year}"><div class="pp-card-head"><h2 class="pp-card-title"><a class="pp-card-link" href="${e(u(y.path))}">${e(ex.abbr)} ${y.year}</a></h2><span class="pp-count">${e([plural(y.papers.length, 'paper', 'papers'), tm.length === 1 ? tm[0] : ''].filter(Boolean).join(' · '))}</span></div><ul class="pp-rows">${rows}</ul></li>`;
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
<p class="pp-note">${e(SOURCE_LINE)}</p>
${moreSubjects}
</div></section>
</div>`;
}
