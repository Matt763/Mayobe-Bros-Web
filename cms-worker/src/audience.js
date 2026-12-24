// The audience of a website, from Cloudflare Web Analytics, asked when the screen opens (nothing is stored: Cloudflare keeps
// about a month). GET /v1/sites/<site>/audience?range=week|month, owner and admin.
//   { connected: true, range, days: [{day, visits, views}], totals: {visits, views}, pages, referrers, countries, devices,
//     browsers: [{key, visits, views}], asOf }
//   { connected: false, why: 'no_key' | 'no_tag' | 'refused' | 'unreachable' }   (200: the screen says what is missing)
// The site tag is the site's own (SITES entry "cwaSiteTag", never the first website's CWA_SITE_TAG). Without one it is looked
// up once in the account's Web Analytics sites by the website's host name, and remembered while the Worker lives.
// That list needs the "Account Settings Read" permission, which a key made for figures ("Account Analytics Read") lacks: refused there,
// the figures are asked for by the website's address instead.
// One answer per website and range is kept for 5 minutes. Figures are Cloudflare's own (sampled; bots left out).
import { json, error } from './http.js';
import { requireSession } from './session.js';
import { withVault } from './vault.js';
import { limit } from './limits.js';
import { CF_API, GRAPHQL_URL, credentials, timedFetchText } from './stats/cf.js';

const TAG_RE = /^[0-9a-f]{32}$/;
const RANGES = { week: 7, month: 30 };
const KEEP_MS = 5 * 60 * 1000;
const KEEP_OFF_MS = 60 * 1000; // "not connected" is asked again after a minute, not on every press
const DAY_MS = 86_400_000;
const TOP = 12;
const DIMS = { pages: 'requestPath', referrers: 'refererHost', countries: 'countryName', devices: 'deviceType', browsers: 'userAgentBrowser' };

// `hosts`: null asks by the site tag ($siteTag), a list asks by the website's own addresses
export const audienceQuery = (hosts = null) => {
  const FILTER = `{ ${hosts ? `requestHost_in: ${JSON.stringify(hosts)}` : 'siteTag: $siteTag'}, bot: 0, datetime_geq: $start, datetime_lt: $end }`;
  return `query Audience($accountTag: string!, ${hosts ? '' : '$siteTag: string!, '}$start: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      days: rumPageloadEventsAdaptiveGroups(limit: 40, filter: ${FILTER}, orderBy: [date_ASC]) { count sum { visits } dimensions { date } }
${Object.entries(DIMS).map(([name, dim]) => `      ${name}: rumPageloadEventsAdaptiveGroups(limit: ${TOP}, filter: ${FILTER}, orderBy: [count_DESC]) { count sum { visits } dimensions { key: ${dim} } }`).join('\n')}
    }
  }
}`;
};

const tags = new Map(); // "<account>|<host>" -> site tag
const answers = new Map(); // "<site>|<range>" -> { at, data }
export function resetAudienceCache() {
  tags.clear();
  answers.clear();
}

class Off extends Error {
  constructor(why) {
    super(why);
    this.why = why;
  }
}

const cfFetch = (env) => env.CLOUDFLARE?.fetch?.bind(env.CLOUDFLARE) ?? fetch;
async function ask(env, url, init) {
  let res;
  try {
    res = await timedFetchText(env, cfFetch(env), url, init, 'cwa_failed');
  } catch {
    throw new Off('unreachable');
  }
  if (res.status === 401 || res.status === 403) throw new Off('refused');
  let body = null;
  try {
    body = JSON.parse(res.text);
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

const hostOf = (origin) => {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return '';
  }
};
const bare = (h) => h.replace(/^www\./, '');

/** The Web Analytics site tag of the website: its own setting, else found by host name in the account. Throws Off. */
async function siteTag(env, account, token) {
  const own = typeof env.SITE_CWA_TAG === 'string' ? env.SITE_CWA_TAG.trim().toLowerCase() : '';
  if (TAG_RE.test(own)) return own;
  const host = hostOf(env.SITE_ORIGIN);
  if (!host) throw new Off('no_tag');
  const key = `${account}|${host}`;
  if (tags.has(key)) return tags.get(key);
  const { status, body } = await ask(env, `${CF_API}/accounts/${account}/rum/site_info/list?per_page=100`, {
    method: 'GET', headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'mayobe-cms' },
  });
  if (status !== 200 || !Array.isArray(body?.result)) throw new Off(status === 200 ? 'no_tag' : 'refused');
  const usable = body.result.filter((s) => typeof s?.site_tag === 'string' && TAG_RE.test(s.site_tag));
  const low = (x) => (typeof x === 'string' ? x.toLowerCase() : '');
  const hosts = (s) => [low(s?.host), ...(Array.isArray(s?.rules) ? s.rules.map((r) => low(r?.host)) : [])].filter(Boolean);
  // the site's own host first (as written, then without "www."); the zone's name only when no entry names a host of it,
  // so another property of the same zone (a blog on its own host) is never taken for this website
  const hit = usable.find((s) => hosts(s).includes(host))
    ?? usable.find((s) => hosts(s).map(bare).includes(bare(host)))
    ?? usable.find((s) => !hosts(s).length && bare(low(s?.ruleset?.zone_name)) === bare(host));
  if (!hit) throw new Off('no_tag');
  tags.set(key, hit.site_tag);
  return hit.site_tag;
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Cloudflare's answer as the app's: every day of the range (a day with nothing is 0), the lists by views. */
export function shapeAudience(acc, range, now) {
  const n = RANGES[range];
  const byDay = new Map();
  for (const g of Array.isArray(acc?.days) ? acc.days : []) {
    const d = g?.dimensions?.date;
    if (typeof d === 'string') byDay.set(d, { visits: num(g?.sum?.visits), views: num(g?.count) });
  }
  const days = [];
  for (let i = n - 1; i >= 0; i--) {
    const day = utcDay(now - i * DAY_MS);
    days.push({ day, ...(byDay.get(day) ?? { visits: 0, views: 0 }) });
  }
  const list = (name) => (Array.isArray(acc?.[name]) ? acc[name] : [])
    .map((g) => ({ key: typeof g?.dimensions?.key === 'string' ? g.dimensions.key.slice(0, 300) : '', visits: num(g?.sum?.visits), views: num(g?.count) }))
    .filter((r) => r.views > 0 || r.visits > 0)
    .slice(0, TOP);
  const out = { connected: true, range, days, totals: { visits: days.reduce((a, d) => a + d.visits, 0), views: days.reduce((a, d) => a + d.views, 0) }, asOf: now };
  for (const name of Object.keys(DIMS)) out[name] = list(name);
  return out;
}

export async function audienceRoute(request, _m, env0) {
  const { user } = await requireSession(env0, request, { roles: ['owner', 'admin'] });
  await limit(env0, user, 'read');
  const range = new URL(request.url).searchParams.get('range') ?? 'week';
  if (!Object.prototype.hasOwnProperty.call(RANGES, range)) return error(400, 'bad_range');
  const now = Date.now();
  const cacheKey = `${env0.SITE_ID}|${range}`;
  const kept = answers.get(cacheKey);
  if (kept && now - kept.at < (kept.data.connected ? KEEP_MS : KEEP_OFF_MS)) return json(kept.data);

  // the keys the owner saved in Settings > Connections count too; the first website's own tag is never used here
  const env = { ...(await withVault(env0)), SITE_CWA_TAG: env0.SITE_CWA_TAG, SITE_ORIGIN: env0.SITE_ORIGIN };
  let data;
  try {
    let account;
    let token;
    try {
      ({ account, token } = credentials(env, 'cwa_failed'));
    } catch {
      throw new Off('no_key');
    }
    let tag = null;
    let refused = null;
    try {
      tag = await siteTag(env, account, token);
    } catch (e) {
      if (!(e instanceof Off) || e.why !== 'refused') throw e;
      refused = e;
    }
    const host = hostOf(env.SITE_ORIGIN);
    const hosts = tag ? null : [...new Set([host, bare(host)])];
    const start = `${utcDay(now - (RANGES[range] - 1) * DAY_MS)}T00:00:00Z`;
    const end = new Date(now).toISOString().replace(/\.\d+Z$/, 'Z');
    const { status, body } = await ask(env, GRAPHQL_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'mayobe-cms' },
      body: JSON.stringify({ query: audienceQuery(hosts), variables: { accountTag: account, ...(tag ? { siteTag: tag } : {}), start, end } }),
    });
    const accounts = body?.data?.viewer?.accounts;
    if (status !== 200 || (Array.isArray(body?.errors) && body.errors.length)) throw refused ?? new Off('unreachable');
    if (!Array.isArray(accounts) || !accounts.length) throw new Off('refused');
    data = shapeAudience(accounts[0], range, now);
  } catch (e) {
    if (!(e instanceof Off)) throw e;
    data = { connected: false, why: e.why };
  }
  answers.set(cacheKey, { at: now, data });
  return json(data);
}
