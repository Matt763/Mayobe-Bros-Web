// A fake of the engage Worker's comment admin routes, for the DEV server only (cms-worker/dev.mjs --comments) and the app's
// end-to-end tests. It holds a few comments in memory, answers the feed, the inbox and the actions the way worker/src/comment-feed.js
// and worker/src/index.js do, and keeps a commenter name and email on every comment so a test can prove neither reaches the app.
// Nothing here is reachable from the Worker's own code (cms-worker/src never imports it) and nothing leaves this computer.
export const DEV_ENGAGE_TOKEN = 'dev-engage-token-not-real';

export function createFakeEngage(slugs = ['dev-post-one', 'dev-post-two']) {
  let nextId = 100;
  const t0 = Date.now() - 3_600_000;
  const comments = [];
  const add = (c) => {
    const row = { id: nextId++, slug: slugs[0], status: 'pending', flag: '', body: '', parent: null, team: false, name: 'Jane Reader', email: 'jane.reader@example.com', created: Date.now(), ...c };
    comments.push(row);
    return row;
  };
  add({ slug: slugs[0], status: 'pending', flag: 'link', body: 'Visit my page for free offers https://example.com/offer', name: 'Spammy Sam', email: 'sam@example.com', created: t0 });
  add({ slug: slugs[1] ?? slugs[0], status: 'pending', flag: 'profanity', body: 'This is a rude comment that was held for review.', name: 'Rude Rita', email: 'rita@example.com', created: t0 + 60_000 });
  add({ slug: slugs[0], status: 'pending', flag: '', body: 'Great guide, thank you for explaining the combinations so clearly.', name: 'Kind Kelvin', email: 'kelvin@example.com', created: t0 + 120_000 });
  add({ slug: slugs[0], status: 'approved', body: 'How do I apply for the loan if I finished form six last year?', name: 'Asker Amina', email: 'amina@example.com', created: t0 + 180_000 });
  const answered = add({ slug: slugs[1] ?? slugs[0], status: 'approved', body: 'When does the next intake open?', name: 'Asker Ali', email: 'ali@example.com', created: t0 + 240_000 });
  add({ slug: answered.slug, status: 'approved', body: 'The next intake opens in October.', parent: answered.id, team: true, name: 'Mayobe Bros Team', email: 'team@example.com', created: t0 + 300_000 });

  const isQuestion = (b) => /\?/.test(b);
  const unanswered = (c) => c.status === 'approved' && !c.parent && !c.team && isQuestion(c.body) && !comments.some((x) => x.parent === c.id && x.team && x.status === 'approved');
  const visible = (c) => c.status !== 'deleted' && !c.team;
  const row = (c) => ({
    id: c.id,
    slug: c.slug,
    status: c.status,
    reasons: c.flag ? c.flag.split(',') : [],
    at: c.created,
    excerpt: c.body.slice(0, 160),
    isReply: !!c.parent,
    isQuestion: isQuestion(c.body),
    needsReply: unanswered(c),
  });
  const counts = () => ({ pending: comments.filter((c) => c.status === 'pending' && !c.team).length, needsReply: comments.filter(unanswered).length });
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const int = (v, d, max) => {
    const n = Number(v);
    return v !== null && v !== '' && Number.isInteger(n) && n >= 0 ? Math.min(n, max) : d;
  };

  const log = [];
  async function fetch(url, init = {}) {
    const u = new URL(String(url));
    const method = (init.method || 'GET').toUpperCase();
    log.push(`${method} ${u.pathname}`);
    if (String(init.headers?.Authorization ?? '') !== `Bearer ${DEV_ENGAGE_TOKEN}`) return json(401, { error: 'unauthorized' });
    if (method === 'GET' && u.pathname === '/v1/admin/stats-day') {
      // the cron's nightly engagement call (rollup.js engageDay): an empty, well-formed day, so a dev cron never logs a failure
      const day = u.searchParams.get('day');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) return json(400, { error: 'day must be one YYYY-MM-DD date.' });
      return json(200, { source: 'engage', day, tz: 'Africa/Dar_es_Salaam', comments: [], reactions: [], signups: { confirmed: 0, unsubscribed: 0 }, reads: { utcDay: day, rows: [] } });
    }
    if (method === 'GET' && u.pathname === '/v1/admin/comments/feed') {
      const latest = Math.max(0, ...comments.map((c) => c.id));
      if (u.searchParams.get('since') === null) return json(200, { rows: [], latest, more: false, counts: counts() });
      const since = int(u.searchParams.get('since'), 0, 1e15);
      const limit = Math.min(50, Math.max(1, int(u.searchParams.get('limit'), 50, 50)));
      const all = comments.filter((c) => c.id > since && visible(c)).sort((a, b) => a.id - b.id);
      const rows = all.slice(0, limit).map(row);
      return json(200, { rows, latest, more: all.length > limit, counts: counts() });
    }
    if (method === 'GET' && u.pathname === '/v1/admin/comments/inbox') {
      const view = u.searchParams.get('view') || 'pending';
      const before = int(u.searchParams.get('before'), Infinity, 1e15);
      const limit = Math.min(50, Math.max(1, int(u.searchParams.get('limit'), 30, 50)));
      const pick = comments.filter((c) => c.id < before && visible(c) && (view === 'all' || (view === 'pending' ? c.status === 'pending' : unanswered(c)))).sort((a, b) => b.id - a.id);
      const page = pick.slice(0, limit);
      return json(200, { view, rows: page.map(row), next: pick.length > limit ? page[page.length - 1].id : null, counts: counts() });
    }
    const act = u.pathname.match(/^\/v1\/admin\/comments\/([0-9]+)$/);
    if (method === 'POST' && act) {
      const c = comments.find((x) => x.id === Number(act[1]));
      let b = {};
      try {
        b = JSON.parse(init.body || '{}');
      } catch {
        return json(400, { error: 'bad_request' });
      }
      if (!c) return json(404, { error: 'not_found' });
      if (c.status === 'deleted') return json(409, { error: 'deleted' });
      const to = { approve: 'approved', spam: 'spam', delete: 'deleted' }[b.action];
      if (!to) return json(400, { error: 'bad_request' });
      c.status = to;
      return json(200, { ok: true });
    }
    if (method === 'POST' && u.pathname === '/v1/admin/reply') {
      let b = {};
      try {
        b = JSON.parse(init.body || '{}');
      } catch {
        return json(400, { error: 'bad_request' });
      }
      const parent = comments.find((x) => x.id === b.parent);
      if (!parent) return json(404, { error: 'not_found' });
      if (parent.status !== 'approved' || typeof b.body !== 'string' || b.body.length < 2 || b.body.length > 1500) return json(400, { error: 'bad_request' });
      const r = add({ slug: parent.slug, status: 'approved', body: b.body, parent: parent.id, team: true, name: 'Mayobe Bros Team', email: 'team@example.com' });
      return json(201, { comment: { id: r.id } });
    }
    return json(404, { error: 'not_found' });
  }

  return {
    fetch,
    /** A new held comment as if a reader had just written it (the notice and the bell tests). */
    arrive(c = {}) {
      return add({ status: 'pending', body: 'A brand new comment from a reader.', name: 'Newcomer Nia', email: 'nia@example.com', ...c }).id;
    },
    counts,
    log,
    state: () => comments.map((c) => ({ id: c.id, status: c.status, team: c.team, parent: c.parent })),
  };
}
