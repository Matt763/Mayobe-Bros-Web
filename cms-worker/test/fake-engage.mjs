// A fake of the engage Worker's comment admin routes, for the DEV server only (cms-worker/dev.mjs --comments) and the app's
// end-to-end tests. It holds a few comments in memory, answers the feed, the inbox and the actions the way worker/src/comment-feed.js
// and worker/src/index.js do, and keeps a commenter name and email on every comment so a test can prove neither reaches the app.
// Nothing here is reachable from the Worker's own code (cms-worker/src never imports it) and nothing leaves this computer.
//
// It also fakes the newsletter's admin routes (the subscribers of the website): the list, the feed of who is new, adding by
// hand and unsubscribing or removing one person, the way both websites' readers' Workers answer them. `opts.token` is the
// token it expects (each website has its own), `opts.team` the name its team replies carry, `opts.people` the first
// subscribers ([email, status, source] each).
//
// And the figures per post (GET /v1/admin/post-stats?limit=): the approved comments it holds and a few made-up reactions
// (`opts.reactions`: { <slug>: { like, amazed, sad, angry } }), most reactions first. setPostStats(body) makes it answer with
// `body` instead (any value, for the tests of a wrong answer); setPostStats(null) brings its own answer back.
//
// And who is reading now (GET /v1/admin/live): three readers on the posts and a month of finished days. setLive(body, status)
// answers `body` instead (status 404 is a readers' Worker that does not count yet); setLive(null) brings its own back.
export const DEV_ENGAGE_TOKEN = 'dev-engage-token-not-real';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_PEOPLE = [
  ['amina.reader@example.com', 'active', 'site'],
  ['baraka@example.org', 'active', 'site'],
  ['chiku@example.net', 'active', 'manual'],
  ['dav@example.com', 'pending', 'site'],
  ['gone@example.com', 'unsubscribed', 'site'],
];

export function createFakeEngage(slugs = ['dev-post-one', 'dev-post-two'], opts = {}) {
  const TOKEN = opts.token ?? DEV_ENGAGE_TOKEN;
  const TEAM = opts.team ?? 'Mayobe Bros Team';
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
  add({ slug: answered.slug, status: 'approved', body: 'The next intake opens in October.', parent: answered.id, team: true, name: TEAM, email: 'team@example.com', created: t0 + 300_000 });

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

  // ---------- the newsletter's subscribers ----------
  let nextPerson = 1;
  const people = [];
  const mails = []; // the "you are subscribed" messages a hand-added address got (the address only)
  let mailLeft = opts.mailLeft ?? 1000; // what is left of the day's sending limit
  const person = (email, status = 'active', source = 'site', at = Date.now()) => {
    const row = { id: nextPerson++, email, status, source, at, confirmedAt: status === 'pending' ? null : at, unsubscribedAt: status === 'unsubscribed' ? at : null, token: 'unsubscribe-token-never-sent', ip: '198.51.100.7' };
    people.push(row);
    return row;
  };
  (opts.people ?? DEFAULT_PEOPLE).forEach(([email, status, source], i) => person(email, status, source, t0 - (10 - i) * 86_400_000));
  const tally = () => ({ active: people.filter((x) => x.status === 'active').length, pending: people.filter((x) => x.status === 'pending').length, unsubscribed: people.filter((x) => x.status === 'unsubscribed').length });
  const shown = (x) => ({ id: x.id, email: x.email, status: x.status, source: x.source, at: x.at, confirmedAt: x.confirmedAt, unsubscribedAt: x.unsubscribedAt, token: x.token, ip: x.ip });

  function newsletter(u, method, init) {
    const path = u.pathname.slice('/v1/admin/newsletter'.length);
    if (method === 'GET' && path === '/people') {
      const view = u.searchParams.get('view') || 'active';
      if (!['active', 'pending', 'unsubscribed', 'all'].includes(view)) return json(400, { error: 'bad_request' });
      const q = (u.searchParams.get('q') || '').toLowerCase();
      const before = int(u.searchParams.get('before'), Infinity, 1e15);
      const limit = Math.min(100, Math.max(1, int(u.searchParams.get('limit'), 50, 100)));
      const pick = people.filter((x) => x.id < before && (view === 'all' || x.status === view) && (!q || x.email.toLowerCase().includes(q))).sort((a, b) => b.id - a.id);
      const page = pick.slice(0, limit);
      return json(200, { view, rows: page.map(shown), next: pick.length > limit ? page[page.length - 1].id : null, counts: tally() });
    }
    if (method === 'GET' && path === '/feed') {
      const raw = u.searchParams.get('since');
      const latest = Date.now();
      if (raw === null) return json(200, { latest, fresh: 0, total: tally().active, counts: tally() });
      if (!/^[0-9]{1,15}$/.test(raw)) return json(400, { error: 'bad_request' });
      const since = Number(raw);
      const fresh = people.filter((x) => x.status === 'active' && x.source === 'site' && x.confirmedAt > since && x.confirmedAt <= latest).length;
      return json(200, { latest, fresh, total: tally().active, counts: tally() });
    }
    if (method === 'POST' && path === '/add') {
      let b;
      try {
        b = JSON.parse(init.body || '{}');
      } catch {
        return json(400, { error: 'bad_request' });
      }
      if (!Array.isArray(b.emails) || b.emails.length < 1 || b.emails.length > 50 || typeof b.welcome !== 'boolean' || !['manual', 'import'].includes(b.source)) return json(400, { error: 'bad_request' });
      if (b.welcome && b.emails.length > 5) return json(400, { error: 'too_many_for_mail' });
      const results = [];
      for (const raw of b.emails) {
        const email = typeof raw === 'string' ? raw.trim() : '';
        if (!EMAIL_RE.test(email) || email.length > 254) { results.push({ email: String(raw).slice(0, 254), outcome: 'invalid', mail: 'none' }); continue; }
        const was = people.find((x) => x.email.toLowerCase() === email.toLowerCase());
        let outcome = 'added';
        if (was?.status === 'active') outcome = 'already';
        else if (was?.status === 'unsubscribed' && b.again !== true) outcome = 'unsubscribed';
        else if (was?.status === 'unsubscribed') outcome = 'resubscribed';
        else if (was?.status === 'pending') outcome = 'confirmed';
        let mail = 'none';
        if (outcome === 'added' || outcome === 'confirmed' || outcome === 'resubscribed') {
          const now = Date.now();
          if (was) Object.assign(was, { status: 'active', source: b.source, confirmedAt: now, unsubscribedAt: null });
          else person(email, 'active', b.source, now);
          if (b.welcome) {
            if (mailLeft > 0) { mailLeft -= 1; mails.push(email); mail = 'sent'; }
            else mail = 'skipped';
          }
        }
        results.push({ email, outcome, mail });
      }
      return json(200, { results, mailed: results.filter((r) => r.mail === 'sent').length, notMailed: results.filter((r) => r.mail === 'skipped').length });
    }
    const one = path.match(/^\/people\/([0-9]+)$/);
    if (method === 'POST' && one) {
      let b;
      try {
        b = JSON.parse(init.body || '{}');
      } catch {
        return json(400, { error: 'bad_request' });
      }
      const i = people.findIndex((x) => x.id === Number(one[1]));
      if (i < 0) return json(404, { error: 'not_found' });
      if (b.action === 'unsubscribe') Object.assign(people[i], { status: 'unsubscribed', unsubscribedAt: Date.now() });
      else if (b.action === 'remove') people.splice(i, 1);
      else return json(400, { error: 'bad_request' });
      return json(200, { ok: true });
    }
    return json(404, { error: 'not_found' });
  }

  // ---------- comments and reactions per post ----------
  const reactions = opts.reactions ?? Object.fromEntries(slugs.map((s, i) => [s, { like: 24 - i * 9, amazed: 7 - i * 2, sad: i, angry: i === 0 ? 1 : 0 }]));
  let postStatsOverride = null;
  let liveOverride = null;
  const liveNow = () => ({
    now: 3,
    last30: 9,
    today: 41,
    pages: [{ path: '/animals/mammals/lion/', readers: 2 }, { path: '/', readers: 1 }],
    days: Array.from({ length: 30 }, (_, i) => ({ day: new Date(Date.now() + 3 * 3600000 - (30 - i) * 86400000).toISOString().slice(0, 10), readers: 20 + ((i * 7) % 23) })),
    views: {
      today: 128,
      pages: [{ path: '/animals/mammals/lion/', views: 61 }, { path: '/', views: 40 }],
      days: Array.from({ length: 30 }, (_, i) => ({ day: new Date(Date.now() + 3 * 3600000 - (30 - i) * 86400000).toISOString().slice(0, 10), views: 90 + ((i * 11) % 47) })),
    },
  });
  function postStats(limit) {
    const bySlug = new Map();
    const of = (slug) => {
      if (!bySlug.has(slug)) bySlug.set(slug, { slug, comments: 0, like: 0, amazed: 0, sad: 0, angry: 0 });
      return bySlug.get(slug);
    };
    for (const c of comments) if (c.status === 'approved' && !c.team) of(c.slug).comments += 1;
    for (const [slug, r] of Object.entries(reactions)) Object.assign(of(slug), { like: r.like ?? 0, amazed: r.amazed ?? 0, sad: r.sad ?? 0, angry: r.angry ?? 0 });
    const sum = (r) => r.like + r.amazed + r.sad + r.angry;
    const all = [...bySlug.values()].sort((a, b) => sum(b) - sum(a) || b.comments - a.comments);
    const totals = { comments: 0, like: 0, amazed: 0, sad: 0, angry: 0 };
    for (const r of all) for (const k of Object.keys(totals)) totals[k] += r[k];
    return { totals, posts: all.slice(0, limit) };
  }

  const log = [];
  async function fetch(url, init = {}) {
    const u = new URL(String(url));
    const method = (init.method || 'GET').toUpperCase();
    log.push(`${method} ${u.pathname}`);
    if (String(init.headers?.Authorization ?? '') !== `Bearer ${TOKEN}`) return json(401, { error: 'unauthorized' });
    if (u.pathname.startsWith('/v1/admin/newsletter/')) return newsletter(u, method, init);
    if (method === 'GET' && u.pathname === '/v1/admin/post-stats') {
      if (postStatsOverride !== null) return json(200, postStatsOverride.body);
      return json(200, postStats(Math.min(200, Math.max(1, int(u.searchParams.get('limit'), 50, 200)))));
    }
    if (method === 'GET' && u.pathname === '/v1/admin/live') {
      return liveOverride !== null ? json(liveOverride.status, liveOverride.body) : json(200, liveNow());
    }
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
      const r = add({ slug: parent.slug, status: 'approved', body: b.body, parent: parent.id, team: true, name: TEAM, email: 'team@example.com' });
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
    /** The answer of the figures per post from now on (any value); null brings the fake's own answer back. */
    setPostStats(body) {
      postStatsOverride = body === null ? null : { body };
    },
    /** The answer of who is reading from now on (any value and status); null brings the fake's own answer back. */
    setLive(body, status = 200) {
      liveOverride = body === null ? null : { body, status };
    },
    /** Someone subscribed on the website and confirmed just now (the notice, the bell and the page's moment). Answers the id. */
    subscribe(email = `reader${nextPerson}@example.com`) {
      return person(email, 'active', 'site', Date.now()).id;
    },
    people: () => people.map((x) => ({ id: x.id, email: x.email, status: x.status, source: x.source })),
    mails,
    log,
    state: () => comments.map((c) => ({ id: c.id, status: c.status, team: c.team, parent: c.parent })),
  };
}
