// The Red List check of the editor: what the IUCN Red List says about a species today, so a writer does not copy a status by
// hand. Reached as /v1/sites/<site>/iucn/verify by everyone who works on that website (it only reads).
//
//   POST /v1/iucn/verify { scientific: "Panthera leo" } -> { status, year, url, scientific }
//     status      NE DD LC NT VU EN CR EW EX ("NE": the Red List knows the species and has not assessed it)
//     year        the year the assessment was published, or null
//     url         the assessment's page on https://www.iucnredlist.org, or null
//     scientific  the name as the Red List writes it
//
// It asks the IUCN Red List API v4 with the key IUCN_API_TOKEN: the one the owner saved in the app (Settings > Connections,
// src/vault.js), else the Worker's own secret of that name. It is sent in the Authorization header and nowhere else: never in
// an answer, an error or a log. The assessment that counts is the latest global one (else the latest, else the newest).
// At most 8 seconds; a redirect is never followed. env.IUCN (tests and the dev server) answers in place of the internet.
// Errors: 422 invalid { fields: { scientific } }, 503 not_set_up (no IUCN_API_TOKEN), 404 not_found (the Red List has no such
// species), 502 bad_upstream (anything else: refused, no answer in time, an answer that is not the agreed one).
// askRedList(env, token, name) is the one question both this route and the test of a new key (src/vault-check.js) ask.
import { json, error, readJson, safeText } from './http.js';
import { requireSession } from './session.js';
import { limit } from './limits.js';
import { getSecret } from './vault.js';

const API = 'https://api.iucnredlist.org/api/v4/taxa/scientific_name';
const PAGE = 'https://www.iucnredlist.org/';
const TIMEOUT_MS = 8000;
const NAME_RE = /^[A-Z][a-z-]{1,40} [a-z-]{2,40}( [a-z-]{2,40})?$/;
const STATUSES = ['NE', 'DD', 'LC', 'NT', 'VU', 'EN', 'CR', 'EW', 'EX'];
// how assessments made before 2001 wrote three of today's categories
const OLDER = { 'LR/lc': 'LC', 'LR/nt': 'NT', 'LR/cd': 'NT' };

const isPlain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const yearOf = (a) => {
  const n = Number(a?.year_published);
  return Number.isInteger(n) && n >= 1950 && n <= 2200 ? n : null;
};
const isGlobal = (a) => Array.isArray(a.scopes) && a.scopes.some((s) => String(s?.code) === '1');

/** The assessment that counts, out of the Red List's list: the latest global one, else the latest, else the newest; or null. */
export function pickAssessment(list) {
  const all = (Array.isArray(list) ? list : []).filter(isPlain);
  const newest = (xs) => xs.reduce((best, a) => (best === null || (yearOf(a) ?? 0) > (yearOf(best) ?? 0) ? a : best), null);
  const latest = all.filter((a) => a.latest === true);
  return newest(latest.filter(isGlobal)) ?? newest(latest) ?? newest(all);
}

// One question to the Red List: { status, body } with the body parsed (null when it is not JSON). THROWS when there is no answer.
async function ask(env, url, token) {
  const f = env.IUCN?.fetch?.bind(env.IUCN) ?? fetch;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await f(url, { method: 'GET', redirect: 'manual', signal: ac.signal, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'mayobe-cms' } });
    const text = await res.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One lookup of a species ("Genus species" or "Genus species infra", already checked) with `token`: { status, body }, the body
 * parsed (null when it is not JSON). THROWS when there is no answer, or none in time. The token is in the Authorization header only.
 */
export function askRedList(env, token, name) {
  const [genus, species, infra] = name.split(' ');
  const query = `genus_name=${encodeURIComponent(genus)}&species_name=${encodeURIComponent(species)}${infra ? `&infra_name=${encodeURIComponent(infra)}` : ''}`;
  return ask(env, `${API}?${query}`, token);
}

/** Whether an answer of askRedList is the agreed one for a species the Red List has: a taxon and a list of assessments. */
export const isTaxonAnswer = (res) => res?.status === 200 && isPlain(res.body) && isPlain(res.body.taxon) && Array.isArray(res.body.assessments);

export async function iucnVerifyRoute(request, _m, env) {
  const { user } = await requireSession(env, request);
  await limit(env, user, 'read');
  const input = await readJson(request, 4096);
  const name = typeof input.scientific === 'string' ? input.scientific.replace(/\s+/g, ' ').trim() : '';
  if (!NAME_RE.test(name)) return json({ error: 'invalid', fields: { scientific: 'Write the scientific name as Genus species.' } }, 422);
  const token = (await getSecret(env, 'IUCN_API_TOKEN')).trim(); // the key saved in the app wins; the Worker's own still works
  if (!token || /\s/.test(token)) return error(503, 'not_set_up');
  let res;
  try {
    res = await askRedList(env, token, name);
  } catch {
    return error(502, 'bad_upstream'); // no answer, or none in time; what went wrong is not repeated (it could name the key)
  }
  if (res.status === 404) return error(404, 'not_found');
  if (!isTaxonAnswer(res)) return error(502, 'bad_upstream');
  const scientific = typeof res.body.taxon.scientific_name === 'string' && res.body.taxon.scientific_name.trim() ? safeText(res.body.taxon.scientific_name, 120) : name;
  const a = pickAssessment(res.body.assessments);
  if (!a) return json({ status: 'NE', year: null, url: null, scientific });
  const said = typeof a.red_list_category_code === 'string' ? a.red_list_category_code.trim() : '';
  const status = STATUSES.includes(said) ? said : OLDER[said];
  if (!status) return error(502, 'bad_upstream');
  let url = null;
  if (typeof a.url === 'string' && a.url.length <= 300 && a.url.startsWith(PAGE) && !/[\s<>"'\\]/.test(a.url)) {
    try {
      if (new URL(a.url).origin === 'https://www.iucnredlist.org') url = a.url;
    } catch {
      url = null;
    }
  }
  return json({ status, year: yearOf(a), url, scientific });
}
