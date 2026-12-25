// Changes to the LIVE exam list (registry.json) and the live sitemap indexes: one exam in, or one exam out, and never any other lost.
export const okList = (r) => !!r && r.v === 1 && Array.isArray(r.exams) && r.exams.length > 0 && r.exams.every((e) => e && /^[a-z]+-\d{4}$/.test(e.id) && e.key);

/** The exams of `before` that `after` does not hold. Nothing may be uploaded while this is not empty. */
export const lostExams = (before, after) => before.exams.map((e) => e.id).filter((id) => !after.exams.some((e) => e.id === id));

/**
 * The LIVE exam list with one exam added (or replaced). buildRegistry() lists only the folders on this computer; on a new machine that is one
 * exam, and uploading that list would take every other exam off the site. So a run always starts from the live list.
 */
export function mergeRegistry(live, entry) {
  if (!okList(live)) throw new Error('The live exam list could not be read');
  if (!okList({ v: 1, exams: [entry] })) throw new Error('The new entry of the exam list is not complete');
  const next = { ...live, exams: [...live.exams.filter((e) => e.id !== entry.id), entry].sort((a, b) => (a.id < b.id ? -1 : 1)) };
  const lost = lostExams(live, next);
  if (lost.length) throw new Error(`The new exam list would lose ${lost.join(', ')}`);
  return next;
}

/** The live exam list without one exam ("Take off the site"). Every other entry stays exactly as it is. */
export function removeExam(live, id) {
  if (!okList(live)) throw new Error('The live exam list could not be read');
  const next = { ...live, exams: live.exams.filter((e) => e.id !== id) };
  if (!next.exams.length) throw new Error('The exam list would be empty');
  return next;
}

const LINE = /[ \t]*<sitemap>\s*<loc>([^<]+)<\/loc>[\s\S]*?<\/sitemap>\r?\n?/g;
const lines = (xml) => [...xml.matchAll(LINE)].map((m) => ({ line: m[0], loc: m[1] }));
const isOf = (id) => { if (!/^[a-z]+-\d{4}$/.test(id)) throw new Error('bad exam'); return new RegExp(`/sitemap-(?:schools-|hubs-)?${id}-\\d+\\.xml$`); };
/** A live sitemap index with this exam's lines taken from `made`: an index that was prepared where only this exam's data exists knows no others. */
export function addToIndex(live, made, id) {
  const mine = isOf(id), rest = dropFromIndex(live, id), add = lines(made).filter((l) => mine.test(l.loc)).map((l) => (l.line.endsWith('\n') ? l.line : `${l.line}\n`)).join('');
  const end = rest.lastIndexOf('</sitemapindex>');
  const next = rest.slice(0, end) + (end && rest[end - 1] !== '\n' ? '\n' : '') + add + rest.slice(end);
  const have = new Set(lines(next).map((l) => l.loc)), lost = lines(live).filter((l) => !mine.test(l.loc) && !have.has(l.loc));
  if (lost.length) throw new Error(`The sitemap index would lose ${lost.length} files`);
  return next;
}
export function dropFromIndex(live, id) {
  if (!/<sitemapindex[\s>][\s\S]*<\/sitemapindex>/.test(live)) throw new Error('The live sitemap index could not be read');
  const mine = isOf(id);
  return live.replace(LINE, (line, loc) => (mine.test(loc) ? '' : line));
}
