// Once a day, and right after an exam went live: the next 10,000 result pages for Bing and the others. The state lies in the private bucket
// (indexnow/state.json); it began as a copy of the owner's .indexnow-results-state.json. Without a state nothing is sent.
import { nextWave, send } from '../../scripts/lib/indexnow-wave.mjs';

const KEY = 'indexnow/state.json', DAY = 24 * 3600e3, AGAIN = 3600e3;
export async function wave(env, deps) {
  const now = deps.now();
  // marked before it is sent: two clocks at once cannot send the same wave
  const p = await env.DB.prepare('SELECT sent_at FROM necta_publisher WHERE id = 1').first();
  if (!p || p.sent_at > now - DAY) return;
  // not while an exam is on its way in or out: its addresses may be gone tomorrow
  if (await env.DB.prepare("SELECT 1 AS x FROM necta_runs WHERE state IN ('publishing', 'taking off') OR (state = 'needs attention' AND step != '') LIMIT 1").first()) return;
  const o = await env.WORK.get(KEY);
  if (!o || !(await env.DB.prepare('UPDATE necta_publisher SET sent_at = ? WHERE id = 1 AND sent_at = ?').bind(now, p.sent_at).run()).meta.changes) return;
  try {
    const get = async (u) => { const r = await deps.fetchImpl(u, { headers: { 'user-agent': 'mayobebros-indexnow-results' }, signal: AbortSignal.timeout(30e3) }); if (!r.ok) throw new Error(`the sitemap answered ${r.status}`); return r.text(); };
    const state = JSON.parse(await o.text()), posts = [];
    for (const r of (await env.DB.prepare("SELECT exam, ended_at FROM necta_runs WHERE state = 'live' ORDER BY id DESC LIMIT 5").all()).results) if (r.ended_at > Date.parse(state.sent || 0)) posts.push(`${env.SITE}/post/educational/results/necta-${r.exam.replace('-', '-results-')}/`);
    const w = await nextWave({ get, origin: env.SITE, state, limit: 10000 - posts.length }), urls = [...posts, ...w.wave];
    if (!urls.length) return;
    const r = await send({ fetchImpl: deps.fetchImpl, origin: env.SITE, key: env.INDEXNOW_KEY, urls });
    if (r.status !== 200 && r.status !== 202) throw new Error(`IndexNow answered ${r.status}`);
    await env.WORK.put(KEY, JSON.stringify({ ...w.state, sent: new Date(now).toISOString() }, null, 1));
    console.log(`necta: ${urls.length} addresses sent to IndexNow`);
  } catch (e) {
    await env.DB.prepare('UPDATE necta_publisher SET sent_at = ? WHERE id = 1 AND sent_at = ?').bind(now - DAY + AGAIN, now).run(); // again in an hour
    throw e;
  }
}
