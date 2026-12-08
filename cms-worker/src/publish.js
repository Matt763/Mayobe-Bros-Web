// Publish, unpublish and delete: each is ONE commit on main, made with expectedHeadOid and checked by guardChange()
// right before it is sent. Owner and admin only. Results and past-papers posts (front matter app:) are never written.
//
// Publish re-checks everything against the head it commits on (the draft may be days old): the live file has not
// changed since the draft started (409 live_changed), the slug is free (no other post file, no post's aliases, no
// other open draft), checkPost passes (422 invalid) and the build's warnings have a reason (422 reason_needed).
// When GitHub says the head moved, the whole check runs again on the new head, once; a second move is 409 try_again.
// A draft is claimed ('publishing') before any GitHub call, so two publishes of the same draft make one commit.
import { json, error, readBytes } from './http.js';
import { requireSession } from './session.js';
import { audit } from './audit.js';
import { catalog } from './catalog.js';
import { gh, graphql, HeadMoved } from './github.js';
import { authorEntry, nameKey } from './profile.js';
import { parseProfile } from './auth.js';
import { checkData, APP_SLUG_RE, blobOid } from './drafts.js';
import { guardChange, mergeAuthor } from './guards.js';
import { parseFrontMatter } from '../../scripts/lib/frontmatter.mjs';
import { writeFrontMatter } from '../../scripts/lib/frontmatter-write.mjs';
import { checkPost, checkAuthor, lintable, SLUG_RE } from '../../scripts/lib/validate.mjs';
import { lintPost } from '../../scripts/lib/lint.mjs';

const JSON_LIMIT = 64 * 1024;
const REASON_MIN = 10; // characters a reason needs when the build would warn
const REASON_MAX = 500;
const STALE_CLAIM_MS = 2 * 60 * 1000; // a 'publishing' claim older than this (a Worker that died mid-way) can be taken again
const ALIAS_BATCH = 40; // post files read per GitHub query when their aliases are not cached yet
const ALIAS_MAX_BATCHES = 15; // 600 files: keeps a cold publish well under 45 subrequests
const PRIVILEGED = ['owner', 'admin'];
const PICTURE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.webp$/;
const BODY_PICTURE_RE = /assets\/posts\/([a-z0-9]+(?:-[a-z0-9]+)*\.webp)/g;
const PICTURE_FIELDS = ['image', 'heroImage', 'emailImage'];

const enc = new TextEncoder();
const invalid = (errors, fields) => json(fields ? { error: 'invalid', errors, fields } : { error: 'invalid', errors }, 422);
const slugUsed = () => invalid(['That slug is already used.'], { slug: 'That slug is already used.' });
const local = (p) => String(p).replace(/^\//, '');
const listOf = (v) => (Array.isArray(v) ? v.map(String) : v ? [String(v)] : []);

function b64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const textAddition = (path, text) => ({ path, contents: b64(enc.encode(text)) });

// GitHub or the site could not be reached: 503, never a stack or a token. HeadMoved and ready answers pass through.
async function site(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Response || e instanceof HeadMoved) throw e;
    throw error(503, 'catalog_unavailable');
  }
}

// Runs attempt() and, when GitHub reports that the head moved, once more (attempt() reads the catalog itself, so the
// second run checks everything against the new head). A second move is 409 try_again.
async function withRetry(attempt) {
  for (let n = 0; ; n++) {
    try {
      return await attempt();
    } catch (e) {
      if (!(e instanceof HeadMoved)) throw e;
      if (n >= 1) throw error(409, 'try_again');
    }
  }
}

// An optional JSON body ({reason?}); no body is {}. THROWS 413 / 400 like readJson.
async function optionalJson(request) {
  const bytes = await readBytes(request, JSON_LIMIT);
  if (!bytes.byteLength) return {};
  let v;
  try {
    v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw error(400, 'bad_json');
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw error(400, 'bad_json');
  return v;
}

// The reason on one line ('' when none). THROWS 400 bad_data for a wrong type, 422 for one that is too long.
function reasonOf(input) {
  if (input.reason === undefined || input.reason === null) return '';
  if (typeof input.reason !== 'string') throw error(400, 'bad_data');
  const r = input.reason.replace(/\s+/g, ' ').trim();
  if ([...r].length > REASON_MAX) throw invalid(['Reason is too long.'], { reason: `Reason can have at most ${REASON_MAX} characters.` });
  return r;
}

const displayName = (user) => {
  const p = parseProfile(user.profile_json);
  return typeof p?.name === 'string' && p.name ? p.name : user.name;
};

function message(verb, title, user, reason) {
  const body = [`Published-by: ${displayName(user)} (${user.role})`];
  if (reason) body.push(`Reason: ${reason}`);
  return { headline: `${verb}: ${title}`, body: body.join('\n') };
}

// Every guarded commit goes through here: guardChange, then one createCommitOnBranch on the head the checks used.
async function guardedCommit(env, c, msg, additions, deletions) {
  try {
    guardChange(additions, deletions, { siteConfig: c.configText });
  } catch {
    throw error(422, 'blocked');
  }
  return site(() => gh(env).commit({ ...msg, additions, deletions, expectedHeadOid: c.headOid }));
}

// ---------- aliases of every post ----------

const blobsQuery = (n) => {
  const vars = Array.from({ length: n }, (_, i) => `, $e${i}: String!`).join('');
  const fields = Array.from({ length: n }, (_, i) => `f${i}: object(expression: $e${i}) { ... on Blob { oid text } }`).join(' ');
  return `query Blobs($owner: String!, $name: String!${vars}) { repository(owner: $owner, name: $name) { ${fields} } }`;
};

// Map alias -> slug of the post that lists it, for every post file at c.headOid. The aliases of a file are cached in
// D1 by its blob id; only files not seen before are read, ALIAS_BATCH per GitHub query. A site with more unseen files
// than ALIAS_MAX_BATCHES can read in one request answers 503 alias_warmup after caching what it read (the next try
// goes on from there).
async function allAliases(env, c) {
  const { results } = await env.DB.prepare('SELECT oid, aliases_json FROM post_aliases').all();
  const known = new Map(results.map((r) => [r.oid, r.aliases_json]));
  const missing = [...c.postFiles].filter(([, oid]) => !known.has(oid));
  const batches = [];
  for (let i = 0; i < missing.length; i += ALIAS_BATCH) batches.push(missing.slice(i, i + ALIAS_BATCH));
  for (const batch of batches.slice(0, ALIAS_MAX_BATCHES)) {
    const vars = { owner: env.GH_OWNER, name: env.GH_REPO };
    batch.forEach(([slug], i) => { vars[`e${i}`] = `${c.headOid}:content/posts/${slug}.md`; });
    const d = await site(() => graphql(env, blobsQuery(batch.length), vars));
    const rows = [];
    batch.forEach(([, oid], i) => {
      const o = d?.repository?.[`f${i}`];
      if (!o || o.oid !== oid) return;
      const aliases = typeof o.text === 'string' ? listOf(parseFrontMatter(o.text).data.aliases) : [];
      const v = JSON.stringify(aliases);
      known.set(oid, v);
      rows.push(env.DB.prepare('INSERT OR IGNORE INTO post_aliases (oid, aliases_json) VALUES (?, ?)').bind(oid, v));
    });
    if (rows.length) await env.DB.batch(rows);
  }
  if (batches.length > ALIAS_MAX_BATCHES) throw error(503, 'alias_warmup');
  const out = new Map();
  for (const [slug, oid] of c.postFiles) {
    let list = [];
    try {
      list = JSON.parse(known.get(oid) ?? '[]');
    } catch { /* an unreadable row counts as no aliases */ }
    for (const a of list) if (!out.has(a)) out.set(a, slug);
  }
  return out;
}

// ---------- publish ----------

// The names under assets/posts/ that a post shows: its picture fields and every assets/posts/<name>.webp in the body.
function pictureRefs(data, body) {
  const names = new Set();
  for (const k of PICTURE_FIELDS) {
    const m = /^assets\/posts\/([^/]+)$/.exec(local(data[k] ?? ''));
    if (m && PICTURE_RE.test(m[1])) names.add(m[1]);
  }
  for (const m of String(body).matchAll(BODY_PICTURE_RE)) names.add(m[1]);
  return names;
}

// The build's localizeHtml for this site (basePath ''): relative picture addresses become root-absolute, so lint
// messages read exactly as the build's.
const localize = (html) => html.replace(/<img\b([^>]*?)\ssrc="(?!https?:|\/\/|data:|\/)([^"]+)"([^>]*)>/gi, (_m, pre, src, post) => `<img${pre} src="/${src}"${post}>`);

async function liveAt(env, c, slug) {
  const f = await site(() => gh(env).file(`content/posts/${slug}.md`, c.headOid));
  if (!f || typeof f.text !== 'string') return null;
  const { data, body } = parseFrontMatter(f.text);
  return { data, body, oid: f.oid, text: f.text };
}

async function userByName(env, name) {
  const key = nameKey(name);
  if (!key) return null;
  return env.DB.prepare('SELECT * FROM users WHERE name_key = ? AND active = 1').bind(key).first();
}

// One publish try against the current head. Returns { commit, url, slug } or THROWS a ready Response or HeadMoved.
async function publishOnce(env, user, row, reason) {
  const c = await site(() => catalog(env));
  const draftData = JSON.parse(row.data_json);
  const body = row.body;

  // 1. the live post is still the one the draft started from
  if (row.live_slug) {
    const liveOid = c.postFiles.get(row.live_slug) ?? null;
    if (liveOid !== row.base_blob) {
      const live = liveOid ? await liveAt(env, c, row.live_slug) : null;
      throw json({
        error: 'live_changed',
        live: live ? { data: live.data, body: live.body, oid: live.oid } : null,
        draft: { data: draftData, body },
      }, 409);
    }
  }

  checkData(draftData); // as every save checked it (known keys, strings, lists, booleans; never app:)

  // 2. the slug
  const slug = row.slug;
  if (!slug || !SLUG_RE.test(slug)) throw invalid(['Slug is required.'], { slug: 'Slug is required.' });
  if (APP_SLUG_RE.test(slug)) {
    throw invalid(['Results and past papers pages are made by the site.'], { slug: 'Results and past papers pages are made by the site.' });
  }
  if (slug !== row.live_slug && c.postFiles.has(slug)) throw slugUsed();
  const otherDraft = await env.DB.prepare("SELECT 1 FROM drafts WHERE slug = ? AND id != ? AND status IN ('draft', 'publishing') LIMIT 1")
    .bind(slug, row.id).first();
  if (otherDraft) throw slugUsed();
  const aliasOwner = (await allAliases(env, c)).get(slug);
  if (aliasOwner !== undefined && aliasOwner !== row.live_slug) throw slugUsed();

  // 3. the file as it will be written
  const data = { ...draftData };
  const renamed = Boolean(row.live_slug) && slug !== row.live_slug;
  const aliases = [...new Set([...listOf(data.aliases), ...(renamed ? [row.live_slug] : [])])].filter((a) => a !== slug);
  if (aliases.length) data.aliases = aliases;
  else delete data.aliases;
  let authorUser = null;
  if (typeof data.author !== 'string' || !data.author.trim()) {
    authorUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(row.author_id).first();
    if (authorUser) data.author = displayName(authorUser);
  }
  if (typeof data.author === 'string' && data.author.trim()) authorUser = await userByName(env, data.author);

  // 4. the build's checks
  const media = new Map((await env.DB.prepare('SELECT name FROM draft_media WHERE draft_id = ?').bind(row.id).all()).results.map((m) => [m.name, true]));
  const elsewhere = new Set();
  for (const k of PICTURE_FIELDS) {
    const p = local(data[k] ?? '');
    if (!/^assets\//.test(p) || /^assets\/posts\/[^/]+$/.test(p)) continue;
    const f = await site(() => gh(env).file(p, c.headOid));
    if (f) elsewhere.add(p);
  }
  const exists = (rel) => {
    const m = /^assets\/posts\/([^/]+)$/.exec(rel);
    return m ? c.assetNames.has(m[1]) || media.has(m[1]) : elsewhere.has(rel);
  };
  const seen = new Map([...c.postFiles.keys()].filter((s) => s !== row.live_slug).map((s) => [s, `${s}.md`]));
  const checked = checkPost(data, body, {
    file: `${slug}.md`, categories: Array.isArray(c.categories) ? c.categories : [], seen, exists, now: Date.now(),
    papersYears: {}, resultsDataset: () => null, config: c.config,
  });
  const errors = [...checked.errors];
  const refs = pictureRefs(data, body);
  for (const name of refs) {
    if (!c.assetNames.has(name) && !media.has(name) && !errors.some((e) => e.includes(name))) errors.push(`picture not found: assets/posts/${name}`);
  }
  if (errors.length) throw invalid(errors);

  // 5. site.config.json (the author's entry) and the author's photo
  const additions = [];
  let config = c.config;
  let photo = null;
  if (authorUser && parseProfile(authorUser.profile_json)?.slug) {
    const entry = authorEntry(authorUser);
    let merged = c.configText;
    try {
      merged = mergeAuthor(c.configText, entry, authorUser.author_slug);
    } catch { /* a config without an authors list is left alone; checkAuthor warns below */ }
    if (merged !== c.configText) {
      additions.push(textAddition('site.config.json', merged));
      config = JSON.parse(merged);
    }
    if (entry.photo && authorUser.photo_key) photo = { path: entry.photo, key: authorUser.photo_key };
  }

  // 6. warnings need a reason
  const warnings = [...checked.warnings];
  const aw = checkAuthor(data.author, config);
  if (aw) warnings.push(aw);
  warnings.push(...lintPost(lintable(data, body, { isHtml: false, localize })));
  if (warnings.length && [...reason].length < REASON_MIN) throw json({ error: 'reason_needed', warnings }, 422);

  // 7. pictures: the draft's, never over a different file of the same name
  for (const name of [...refs].sort()) {
    if (!media.has(name)) continue;
    const obj = await env.MEDIA.get(`drafts/${row.id}/${name}`);
    if (!obj) throw invalid([`picture not found: assets/posts/${name}`]);
    const bytes = new Uint8Array(await obj.arrayBuffer());
    const live = c.assetOids.get(name);
    const oid = await blobOid(bytes);
    if (live !== undefined && live !== oid) throw json({ error: 'picture_exists', name }, 409);
    if (live === undefined) additions.push({ path: `assets/posts/${name}`, contents: b64(bytes) });
  }
  if (photo) {
    const obj = await env.MEDIA.get(photo.key);
    if (obj) {
      const bytes = new Uint8Array(await obj.arrayBuffer());
      const f = await site(() => gh(env).file(photo.path, c.headOid));
      if (!f || f.oid !== (await blobOid(bytes))) additions.push({ path: photo.path, contents: b64(bytes) });
    }
  }

  // 8. the commit
  let text;
  try {
    text = writeFrontMatter(data, body);
  } catch {
    throw invalid(['The front matter could not be written.']);
  }
  additions.push(textAddition(`content/posts/${slug}.md`, text));
  const deletions = renamed ? [`content/posts/${row.live_slug}.md`] : [];
  const commit = await guardedCommit(env, c, message('Publish', data.title, user, reason), additions, deletions);
  const url = `${env.SITE_ORIGIN}/post/${checked.cat.slug}/${checked.label ? `${checked.label.slug}/` : ''}${slug}/`;
  return { commit, url, slug };
}

// POST /v1/drafts/:id/publish {reason?} -> {commit, url}. Owner and admin only.
// 404 not_found; 409 already_published / busy (another publish of it is running) / not_open; 422 invalid {errors};
// 422 reason_needed {warnings}; 409 live_changed {live, draft}; 409 picture_exists {name}; 409 try_again.
export async function publishRoute(request, m, env) {
  const { user } = await requireSession(env, request, { roles: PRIVILEGED });
  const reason = reasonOf(await optionalJson(request));
  const id = m[1];
  const now = Date.now();
  const before = await env.DB.prepare('SELECT status, updated_at FROM drafts WHERE id = ?').bind(id).first();
  if (!before) return error(404, 'not_found');
  const claim = await env.DB.prepare(`UPDATE drafts SET status = 'publishing', updated_at = ?
    WHERE id = ? AND (status = 'draft' OR (status = 'publishing' AND updated_at < ?))`).bind(now, id, now - STALE_CLAIM_MS).run();
  if (!claim.meta?.changes) {
    const s = (await env.DB.prepare('SELECT status FROM drafts WHERE id = ?').bind(id).first())?.status;
    if (s === 'published') return error(409, 'already_published');
    if (s === 'publishing') return error(409, 'busy');
    return error(409, 'not_open');
  }
  const row = await env.DB.prepare('SELECT * FROM drafts WHERE id = ?').bind(id).first();
  let done = null;
  try {
    done = await withRetry(() => publishOnce(env, user, row, reason));
  } finally {
    if (!done) {
      await env.DB.prepare("UPDATE drafts SET status = 'draft', updated_at = ? WHERE id = ? AND status = 'publishing'")
        .bind(before.updated_at, id).run();
    }
  }
  await env.DB.prepare("UPDATE drafts SET status = 'published', commit_oid = ?, updated_at = ? WHERE id = ?")
    .bind(done.commit, Date.now(), id).run();
  await audit(env, user.id, 'post.published', `post:${done.slug}`, reason ? { commit: done.commit, slug: done.slug, reason } : { commit: done.commit, slug: done.slug });
  return json({ commit: done.commit, url: done.url });
}

// ---------- unpublish and delete ----------

// The live post for an unpublish or delete at c.headOid. THROWS 404 not_found, 403 read_only for app: posts.
async function changeable(env, c, slug) {
  if (!SLUG_RE.test(slug) || !c.postFiles.has(slug)) throw error(404, 'not_found');
  const live = await liveAt(env, c, slug);
  if (!live) throw error(404, 'not_found');
  if (live.data.app !== undefined) throw error(403, 'read_only');
  return live;
}

// The file with "draft: true" in its front matter and every other byte as it was, or null when there is no front matter.
function withDraftTrue(text) {
  const m = /^(﻿?---[ \t]*(\r?\n))([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/.exec(text);
  if (!m) return null;
  const nl = m[2];
  let fm = m[3];
  if (/^[ \t]*draft[ \t]*:.*$/m.test(fm)) fm = fm.replace(/^[ \t]*draft[ \t]*:.*$/m, 'draft: true');
  else fm = `${fm}${nl}draft: true`;
  return m[1] + fm + m[4] + text.slice(m[0].length);
}

// POST /v1/posts/:slug/unpublish {reason?} -> {commit}. Sets draft: true (the build leaves the post out).
// 404 not_found; 403 read_only; 409 not_live when it is already a draft; 409 try_again.
export async function unpublishRoute(request, m, env) {
  const { user } = await requireSession(env, request, { roles: PRIVILEGED });
  const reason = reasonOf(await optionalJson(request));
  const slug = m[1];
  const commit = await withRetry(async () => {
    const c = await site(() => catalog(env));
    const live = await changeable(env, c, slug);
    if (live.data.draft === true) throw error(409, 'not_live');
    const text = withDraftTrue(live.text);
    if (text === null || parseFrontMatter(text).data.draft !== true || parseFrontMatter(text).body !== live.body) throw error(422, 'blocked');
    const title = typeof live.data.title === 'string' && live.data.title ? live.data.title : slug;
    return guardedCommit(env, c, message('Unpublish', title, user, reason), [textAddition(`content/posts/${slug}.md`, text)], []);
  });
  await audit(env, user.id, 'post.unpublished', `post:${slug}`, reason ? { commit, reason } : { commit });
  return json({ commit });
}

// DELETE /v1/posts/:slug {reason?} -> {commit}. Removes the post file and the pictures that are only its own:
// a picture the post shows (picture fields or body) is deleted only when its name starts with the post's slug, it is
// on the site, no other post shows it as its card picture in search.json, and no open draft mentions it. When
// search.json cannot be read every picture is kept. 404 not_found; 403 read_only; 409 try_again.
export async function deleteRoute(request, m, env) {
  const { user } = await requireSession(env, request, { roles: PRIVILEGED });
  const reason = reasonOf(await optionalJson(request));
  const slug = m[1];
  let pictures = [];
  const commit = await withRetry(async () => {
    const c = await site(() => catalog(env));
    const live = await changeable(env, c, slug);
    pictures = [];
    if (c.titles.size) {
      for (const name of [...pictureRefs(live.data, live.body)].sort()) {
        if (!(name === `${slug}.webp` || name.startsWith(`${slug}-`)) || !c.assetNames.has(name)) continue;
        const path = `assets/posts/${name}`;
        const shownElsewhere = [...c.titles].some(([s, t]) => s !== slug && typeof t.i === 'string' && local(t.i) === path);
        if (shownElsewhere) continue;
        const inDraft = await env.DB.prepare(`SELECT 1 FROM drafts WHERE status IN ('draft', 'publishing')
          AND (live_slug IS NULL OR live_slug != ?) AND (instr(data_json, ?) > 0 OR instr(body, ?) > 0) LIMIT 1`).bind(slug, name, name).first();
        if (inDraft) continue;
        pictures.push(name);
      }
    }
    const title = typeof live.data.title === 'string' && live.data.title ? live.data.title : slug;
    const deletions = [`content/posts/${slug}.md`, ...pictures.map((n) => `assets/posts/${n}`)];
    return guardedCommit(env, c, message('Delete', title, user, reason), [], deletions);
  });
  const detail = { commit, pictures };
  if (reason) detail.reason = reason;
  await audit(env, user.id, 'post.deleted', `post:${slug}`, detail);
  return json({ commit });
}
