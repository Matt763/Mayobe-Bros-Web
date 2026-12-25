// The list of schools of one exam-year from NECTA's index pages. No files and no network here: `page(url)` gives a page's text. Used by the
// importer (scripts/necta-import.mjs) and by the downloader on Cloudflare (necta-worker/).
import { parseExamIndex, parseRegions, parseDistricts, parseSchools } from './necta-parse.mjs';
import { parseFtnaIndex, parseSfnaRegions, parseSfnaDistricts, parseSfnaSchools } from './necta-parse-ftna-sfna.mjs';
import { parseFtnaOldIndex, parseSfnaOldRegions, parseSfnaOldDistricts, parseSfnaOldSchools } from './necta-parse-ftna-sfna-old.mjs';
import { parseDiplomaIndex, parseQtPage } from './necta-parse-diploma.mjs';
import { parseLegacyIndex } from './necta-parse-legacy.mjs';
import { parsePsleOldSchools } from './necta-parse-psle-old.mjs';

/** The place of a page inside its exam's folder at NECTA: its name in every store. */
export function relOf(def, url) {
  const u = new URL(url), base = new URL(def.indexUrl).pathname.replace(/[^/]*$/, '');
  return u.pathname.startsWith(base) ? u.pathname.slice(base.length) : '_other' + u.pathname;
}

/** { list: [{ code, name, region, district, url, rec? }], issues } in NECTA's own order. */
export async function readList(def, page, note) {
  const issues = [];
  let list = [];
  if (def.family === 'qt') {
    // the whole year is one page: parse every centre now; the loop below only writes them (no further requests)
    const q = parseQtPage(await page(def.indexUrl));
    issues.push(...q.issues);
    list = q.centres.map((c) => ({ code: c.code, name: c.name, region: '', district: '', url: def.indexUrl, rec: c }));
  } else if (def.kind === 'secondary') {
    const r = (def.family === 'ftna' ? (def.oldNational ? parseFtnaOldIndex : parseFtnaIndex) : def.family === 'diploma' ? parseDiplomaIndex : def.legacy ? parseLegacyIndex : parseExamIndex)(await page(def.indexUrl));
    issues.push(...r.issues);
    list = r.centres.map((c) => ({ code: c.code, name: c.name, region: '', district: '', url: new URL(c.href, def.indexUrl).href }));
  } else {
    const seen = new Set();
    const root = await page(def.indexUrl);
    const [regionsOf, districtsOf, schoolsOf] = def.family === 'sfna' ? (def.oldNational ? [parseSfnaOldRegions, parseSfnaOldDistricts, parseSfnaOldSchools] : [parseSfnaRegions, parseSfnaDistricts, parseSfnaSchools]) : [parseRegions, parseDistricts, def.oldPsle ? parsePsleOldSchools : parseSchools];
    for (const reg of regionsOf(root)) {
      const regUrl = new URL(reg.href, def.indexUrl).href;
      for (const d of districtsOf(await page(regUrl))) {
        const dUrl = new URL(d.href, regUrl).href;
        for (const s of schoolsOf(await page(dUrl))) {
          if (seen.has(s.code)) { issues.push(`duplicate school ${s.code}`); continue; }
          seen.add(s.code);
          list.push({ code: s.code, name: s.name, region: reg.name, district: d.name, url: new URL(s.href, dUrl).href });
        }
      }
      if (note) note(`region ${reg.name}: ${list.length} schools so far`);
    }
  }
  return { list, issues };
}
