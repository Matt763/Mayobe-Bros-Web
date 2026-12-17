// The comment feed and inbox for the admin app (through the CMS Worker). Both are read-only and sit behind the ADMIN_TOKEN routes of
// src/index.js:
//
//   GET /v1/admin/comments/feed?since=<id>&limit=<n>   comments newer than `since`, id ascending, at most 50 (any status). With no `since`
//                                                      it is a baseline: no rows, only `latest` and the counts.
//   GET /v1/admin/comments/inbox?view=pending|needs_reply|all&before=<id>&limit=<n>   the list for the Comments screen, newest first
//
// Every row is { id, slug, status, reasons, at, excerpt, isReply, isQuestion, needsReply } and nothing else: never the commenter's
// name, email, address or visitor id. The excerpt is the first 160 characters with control and format characters removed.
// "Needs reply" is the rule scripts/qa-sync.mjs uses for a published Q&A: a published top-level comment that is not the team's own,
// reads like a question (src/question.js) and has no published Team reply. Team rows are left out of both lists (the team's own words
// are not news to the team).
import { looksLikeQuestion } from './question.js';

export const FEED_MAX = 50;
export const EXCERPT = 160;
const SCAN = 200; // rows looked at in one step when a filter has to read the text
const WAITING_SCAN = 500; // the most published comments read to count the questions still waiting

const NO_TEAM_REPLY = "NOT EXISTS (SELECT 1 FROM comments r WHERE r.parent_id = c.id AND r.team = 1 AND r.status = 'approved')";
const COLS = `c.id, c.slug, c.parent_id, c.status, c.flag, c.created, c.body, c.team, ${NO_TEAM_REPLY} AS unanswered`;

export const excerptOf = (body) => {
  const t = String(body ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  return [...t].slice(0, EXCERPT).join('');
};

// The reasons the screen held a comment, as a short list of words (the same words the held-comment email shows).
const reasonsOf = (flag) => String(flag || '').split(',').map((x) => x.trim().toLowerCase().replace(/[^a-z0-9 _-]/g, '')).filter(Boolean).slice(0, 8);

export function rowOf(r) {
  const top = r.parent_id == null;
  const isQuestion = top && !r.team && r.status !== 'deleted' && looksLikeQuestion(r.body);
  return {
    id: Number(r.id),
    slug: String(r.slug),
    status: String(r.status),
    reasons: r.status === 'pending' || r.status === 'spam' ? reasonsOf(r.flag) : [],
    at: Number(r.created) || 0,
    excerpt: excerptOf(r.body),
    isReply: !top,
    isQuestion,
    needsReply: isQuestion && r.status === 'approved' && !!r.unanswered,
  };
}

const intOf = (v, def, min, max) => {
  const n = v === null || v === '' ? NaN : Number(v);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : def;
};

// What is waiting: held comments, and published questions with no Team reply (the newest WAITING_SCAN published comments are read).
async function waiting(env) {
  const [pending, latest, open] = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) AS n FROM comments WHERE status = 'pending' AND team = 0"),
    env.DB.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM comments'),
    env.DB.prepare(`SELECT c.body FROM comments c WHERE c.status = 'approved' AND c.parent_id IS NULL AND c.team = 0 AND ${NO_TEAM_REPLY} ORDER BY c.id DESC LIMIT ${WAITING_SCAN}`),
  ]);
  return {
    pending: Number(pending.results?.[0]?.n) || 0,
    latest: Number(latest.results?.[0]?.id) || 0,
    needsReply: (open.results || []).filter((r) => looksLikeQuestion(r.body)).length,
  };
}

export async function commentFeed(env, url) {
  const w = await waiting(env);
  const counts = { pending: w.pending, needsReply: w.needsReply };
  const raw = url.searchParams.get('since');
  if (raw === null || raw === '') return { rows: [], latest: w.latest, more: false, counts }; // a baseline
  const since = intOf(raw, 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = intOf(url.searchParams.get('limit'), FEED_MAX, 1, FEED_MAX);
  const got = await env.DB.prepare(`SELECT ${COLS} FROM comments c WHERE c.id > ? AND c.team = 0 AND c.status != 'deleted' ORDER BY c.id ASC LIMIT ?`).bind(since, limit + 1).all();
  const rows = got.results || [];
  const more = rows.length > limit;
  return { rows: rows.slice(0, limit).map(rowOf), latest: w.latest, more, counts };
}

const VIEWS = ['pending', 'needs_reply', 'all'];

export async function commentInbox(env, url) {
  const view = VIEWS.includes(url.searchParams.get('view')) ? url.searchParams.get('view') : 'pending';
  const limit = intOf(url.searchParams.get('limit'), FEED_MAX, 1, FEED_MAX);
  const before = intOf(url.searchParams.get('before'), Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER);
  const where = {
    pending: "c.status = 'pending' AND c.team = 0",
    needs_reply: `c.status = 'approved' AND c.parent_id IS NULL AND c.team = 0 AND ${NO_TEAM_REPLY}`,
    all: "c.status IN ('pending', 'approved', 'spam') AND c.team = 0",
  }[view];
  const w = await waiting(env);
  const counts = { pending: w.pending, needsReply: w.needsReply };
  if (view !== 'needs_reply') {
    const got = await env.DB.prepare(`SELECT ${COLS} FROM comments c WHERE ${where} AND c.id < ? ORDER BY c.id DESC LIMIT ?`).bind(before, limit + 1).all();
    const rows = got.results || [];
    const page = rows.slice(0, limit);
    return { view, rows: page.map(rowOf), next: rows.length > limit ? page.at(-1).id : null, counts };
  }
  // A question is told from its text, so the rows are read in steps and filtered here.
  const out = [];
  let cursor = before;
  let next = null;
  while (out.length < limit) {
    const got = await env.DB.prepare(`SELECT ${COLS} FROM comments c WHERE ${where} AND c.id < ? ORDER BY c.id DESC LIMIT ?`).bind(cursor, SCAN).all();
    const rows = got.results || [];
    for (const r of rows) {
      cursor = r.id;
      if (!looksLikeQuestion(r.body)) continue;
      if (out.length === limit) { next = out.at(-1).id; break; }
      out.push(rowOf(r));
    }
    if (next !== null || rows.length < SCAN) break;
    if (out.length === limit) { next = out.at(-1).id; break; } // the step was full: there may be more, an empty next page is harmless
  }
  return { view, rows: out, next, counts };
}
