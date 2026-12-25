// The rehearsal only: the publisher as it is, and in front of it a small website: /results/ from the real results server, the rest from the built copy.
import real, { Publish } from '../src/index.js';
export { Publish };
export default {
  scheduled: real.scheduled,
  async fetch(request, env) {
    const u = new URL(request.url), b = { w: env.WORK, r: env.RESULTS }[u.searchParams.get('b')], key = u.searchParams.get('k');
    if (u.pathname === '/__put') { await b.put(key, await request.arrayBuffer()); return new Response('ok'); }
    if (u.pathname === '/__get') { const o = await b.get(key); return o ? new Response(o.body) : new Response('', { status: 404 }); }
    if (u.pathname === '/__list') { const r = await b.list({ prefix: key || '', cursor: u.searchParams.get('c') || undefined }); return Response.json({ o: r.objects.map((x) => [x.key, x.etag]), c: r.truncated ? r.cursor : '' }); }
    if (u.pathname.startsWith('/results')) return env.PAGES.fetch(new Request(`https://mayobebros.com${u.pathname}`, { headers: request.headers, redirect: 'manual' }));
    return fetch(`${env.HOME}/site${u.pathname}`);
  },
};
