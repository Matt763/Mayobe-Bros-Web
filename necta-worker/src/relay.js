// The way to NECTA. Cloudflare adds a CF-Worker header to what a Worker sends: from a Workflow it names the account, from a Worker reached
// through a route it names that route's website (measured 2026-12-25). So the Workflow asks mayobebros.com/necta-run/<run>/ask, and that asks NECTA.
//   GET ask   x-url: the page, x-holder: the worker that holds the run (a random name only the row and that worker know)
// The answer is always 200 with NECTA's own status in x-status. Without x-status it is not NECTA's answer, and counts as "no connection".
import { checkUrl, USER_AGENT, TIMEOUT_MS } from '../../scripts/lib/necta-fetch.mjs';
import { NECTA_HOSTS } from '../../scripts/lib/necta-exams.mjs';
import * as S from './state.js';

const no = (status) => new Response(null, { status, headers: { 'cache-control': 'no-store' } });

/** The Worker's side of the address. */
export async function relay(request, env, deps, id) {
  const holder = request.headers.get('x-holder');
  const run = holder && request.method === 'GET' ? await S.getRun(env, id) : null;
  if (!run || run.holder !== holder || run.state !== 'downloading') return no(404);
  let url;
  try { url = checkUrl(request.headers.get('x-url')); } catch { return no(404); }
  if (!NECTA_HOSTS.includes(url.hostname)) return no(404);
  let r;
  try { r = await deps.fetchImpl(url, { redirect: 'manual', headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' }, signal: AbortSignal.timeout(TIMEOUT_MS) }); } catch { return no(502); }
  const headers = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'x-status': String(r.status) };
  if (r.headers.has('location')) headers['x-location'] = r.headers.get('location');
  if (r.headers.has('retry-after')) headers['retry-after'] = r.headers.get('retry-after');
  return new Response(r.body, { headers });
}

/** The Workflow's side: a fetch() for the page fetcher. */
export const relayed = (site, id, holder, fetchImpl) => async (url, { signal } = {}) => {
  const r = await fetchImpl(`${site}/necta-run/${id}/ask`, { redirect: 'manual', headers: { 'x-holder': holder, 'x-url': String(url) }, signal });
  const status = Number(r.headers.get('x-status'));
  if (r.status !== 200 || !(status >= 200 && status <= 599)) throw new Error('the request did not come through');
  const headers = new Headers();
  if (r.headers.has('retry-after')) headers.set('retry-after', r.headers.get('retry-after'));
  if (r.headers.has('x-location')) headers.set('location', r.headers.get('x-location'));
  return new Response([204, 205, 304].includes(status) ? null : r.body, { status, headers });
};
