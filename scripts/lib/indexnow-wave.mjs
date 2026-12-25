// The next wave of result pages for Bing, Yahoo, DuckDuckGo and Yandex (IndexNow), shared by scripts/indexnow-results.mjs and the publisher
// (necta-publish/). State: { files: { <sitemap file>: { lastmod, sent, total } }, sent }. Newest exam-year first, inside a year what was published last.
export const LIMIT = 10000;
const locs = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}>\\s*<loc>([^<]+)</loc>(?:\\s*<lastmod>([^<]+)</lastmod>)?`, 'g'))].map((m) => ({ loc: m[1].replace(/&amp;/g, '&'), lastmod: m[2] || '' }));
const yearOf = (f) => Number((/-(\d{4})-\d+\.xml$/.exec(f.loc) || [0, 0])[1]);

export async function sitemapFiles(get, origin) {
  return locs(await get(`${origin}/results/sitemap.xml`), 'sitemap').sort((a, b) => yearOf(b) - yearOf(a) || (b.lastmod > a.lastmod) - (b.lastmod < a.lastmod));
}
/** { wave, state: the state after this wave was accepted, files }. A file whose lastmod changed starts again; one that grew goes on where it stopped. */
export async function nextWave({ get, origin, state, limit = LIMIT }) {
  const files = await sitemapFiles(get, origin), next = { ...state, files: { ...state.files } }, wave = [];
  let touched = 0;
  for (const f of files) {
    if (wave.length >= limit) break;
    const old = state.files[f.loc], s = old && old.lastmod === f.lastmod ? { ...old } : { lastmod: f.lastmod, sent: 0, total: 0 };
    if (!f.loc.startsWith(`${origin}/`)) throw new Error('an address is not on this website');
    const urls = locs(await get(f.loc), 'url').map((x) => x.loc), take = urls.slice(s.sent, s.sent + (limit - wave.length));
    if (take.some((u) => !u.startsWith(`${origin}/`))) throw new Error('an address is not on this website');
    next.files[f.loc] = { ...s, total: urls.length, sent: s.sent + take.length };
    if (take.length) { wave.push(...take); touched++; }
  }
  return { wave, touched, files, state: next };
}
export const send = ({ fetchImpl, origin, key, urls }) => fetchImpl('https://api.indexnow.org/indexnow', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ host: new URL(origin).host, key, keyLocation: `${origin}/${key}.txt`, urlList: urls }) });
