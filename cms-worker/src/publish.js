// Publish, unpublish and delete: each is ONE commit on main, made with expectedHeadOid and checked by guardChange()
// right before it is sent. Owner and admin only. Results and past-papers posts (front matter app:) are never written.
//
// Publish re-checks everything against the head it commits on (the draft may be days old): the live file has not
// changed since the draft started (409 live_changed), the slug is free (no other post file, no post's aliases, no
// other open draft), checkPost passes (422 invalid) and the build's warnings have a reason (422 reason_needed).
// When GitHub says the head moved, the whole check runs again on the new head, once; a second move is 409 try_again.
// A draft is claimed ('publishing') before any GitHub call, so two publishes of the same draft make one commit.
import { json, error, readBytes, requireJsonType, safeText } from './http.js';
import { isWindowsReserved, pathReserved } from './reserved.js';
import { limit } from './limits.js';
import { requireSession } from './session.js';
import { audit } from './audit.js';
import { catalog, postIndex } from './catalog.js';
import { gh, HeadMoved } from './github.js';
import { authorEntry, nameKey } from './profile.js';
import { parseProfile } from './auth.js';
import { checkData, APP_SLUG_RE, blobOid, NOTICE_KEYS, PICTURE_PATH_RE, RESERVED_ALIASES, withoutNotice } from './drafts.js';
import { guardChange, guardSystemChange, resolveAuthor, STATS_RATE_PATH } from './guards.js';
import { checkMedia } from './media-spec.js';
import { eatDay } from './stats/cron.js';
import { parseFrontMatter } from '../../scripts/lib/frontmatter.mjs';
import { writeFrontMatter } from '../../scripts/lib/frontmatter-write.mjs';
import { checkPost, checkAuthor, lintable, SLUG_RE } from '../../scripts/lib/validate.mjs';
import { lintPost } from '../../scripts/lib/lint.mjs';

const JSON_LIMIT = 64 * 1024;
const REASON_MIN = 10; // characters a reason needs when the build would warn
const REASON_MAX = 500;
const STALE_CLAIM_MS = 2 * 60 * 1000; // a 'publishing' claim older than this (a Worker that died mid-way) can be taken again
const PRIVILEGED = ['owner', 'admin'];
const PICTURE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.webp$/;
const BODY_PICTURE_RE = /assets\/posts\/([a-z0-9]+(?:-[a-z0-9]+)*\.webp)/g;
const PICTURE_FIELDS = ['image', 'heroImage', 'emailImage'];

const enc = new TextEncoder();
// errors may echo what was typed (the build's messages do): no hidden characters, at most 300 characters each
const invalid = (errors, fields) => {
  const clean = errors.map((e) => safeText(e));
  return json(fields ? { error: 'invalid', errors: clean, fields } : { error: 'invalid', errors: clean }, 422);
};
const slugUsed = () => invalid(['That slug is already used.'], { slug: 'That slug is already used.' });
const aliasInvalid = () => invalid(['Alias is not valid.'], { aliases: 'Alias is not valid.' });
const aliasUsed = () => invalid(['That address is already used.'], { aliases: 'That address is already used.' });
const pictureTaken = (field) => invalid(['That picture belongs to another post.'], { [field]: 'That picture belongs to another post.' });
const local = (p) => String(p).replace(/^\//, '');
const listOf = (v) => (Array.isArray(v) ? v.map(String) : v ? [String(v)] : []);

export function b64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
export const textAddition = (path, text) => ({ path, contents: b64(enc.encode(text)) });

// GitHub or the site could not be reached: 503, never a stack or a token. HeadMoved and ready answers pass through.
export async function site(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Response || e instanceof HeadMoved) throw e;
    throw error(503, 'catalog_unavailable');
  }
}

// Runs attempt() and, when GitHub reports that the head moved, once more (attempt() reads the catalog itself, so the
// second run checks everything against the new head). A second move is 409 try_again.
export async function withRetry(attempt) {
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
  requireJsonType(request);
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

// The commit's first line: one line, no control, format or line-separator characters, at most 100 characters in all.
const HEADLINE_MAX = 100;
function headlineOf(verb, title) {
  const prefix = `${verb}: `;
  const clean = String(title).replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, ' ').trim();
  return prefix + [...clean].slice(0, HEADLINE_MAX - [...prefix].length).join('').trimEnd();
}

export function message(verb, title, user, reason) {
  const body = [`Published-by: ${displayName(user)} (${user.role})`];
  if (reason) body.push(`Reason: ${reason}`);
  return { headline: headlineOf(verb, title), body: body.join('\n') };
}

// Every guarded commit goes through here: guardChange, then one createCommitOnBranch on the head the checks used.
// files: path -> current text of each post file the commit replaces or deletes (the guard's pre-image).
// allow: what only one route may ask of the guard ({ categoriesEdit: true } from site-categories.js); nothing else is read from it.
export async function guardedCommit(env, c, msg, additions, deletions, files = {}, allow = {}) {
  try {
    guardChange(additions, deletions, { siteConfig: c.configText, categoriesText: c.categoriesText, files, categoriesEdit: allow.categoriesEdit === true });
  } catch {
    throw error(422, 'blocked');
  }
  return site(() => gh(env).commit({ ...msg, additions, deletions, expectedHeadOid: c.headOid }));
}

// ---------- system commits (the budget guard) ----------
// The one commit no person makes: the stats budget guard's content/stats-rate.json. guardSystemChange() allows exactly
// that file, alone, in the A5 shape, so this is not a general write path. No route calls it; it throws plain errors
// (a refused change is Error('blocked: ...') BEFORE any GitHub call; a moved head is HeadMoved) and never retries:
// the guard records the failure and its next cron run tries again.
export const SYSTEM_TRAILER = 'Published-by: budget guard (system)';

export async function systemCommit(env, { headline, reason }, additions, deletions, expectedHeadOid) {
  guardSystemChange(additions, deletions);
  const body = [SYSTEM_TRAILER];
  if (reason) body.push(`Reason: ${String(reason).replace(/\s+/g, ' ').trim()}`);
  return gh(env).commit({ headline, body: body.join('\n'), additions, deletions, expectedHeadOid });
}

// The sample-rate file as the guard writes it (one line + newline, like the file A5 created).
export function commitStatsRate(env, file, expectedHeadOid) {
  const text = `${JSON.stringify({ rate: file.rate, set: file.set, reason: file.reason })}\n`;
  return systemCommit(env, { headline: `Stats: sample rate ${file.rate}`, reason: file.reason }, [textAddition(STATS_RATE_PATH, text)], [], expectedHeadOid);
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

// The names under assets/video/ that the body's ::video lines show (the clip, its extra sizes and its captions).
const BODY_VIDEO_RE = /assets\/video\/([a-z0-9]+(?:-[a-z0-9]+)*\.(?:webm|mp4|vtt))/g;
const videoRefs = (body) => new Set([...String(body).matchAll(BODY_VIDEO_RE)].map((m) => m[1]));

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

// The post's author as published: a blank front-matter author is the draft's owner (the name is written into the
// file); a named author is the active team member with that name, or nobody. -> { name, user } (both may be null).
// The stats routes key a publisher's posts on user.id (drafts.published_author_id), never on the name.
async function publishedAuthor(env, row, data) {
  let user = null;
  let name = typeof data.author === 'string' && data.author.trim() ? data.author : null;
  if (!name) {
    user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(row.author_id).first();
    if (user) name = displayName(user);
  }
  if (name) user = await userByName(env, name);
  return { name, user };
}

// The live blob the person saw in a conflict and chose to publish over ("Use my version"): undefined when not sent.
// THROWS 400 bad_data for anything but a 40-hex blob id.
function baseOf(input) {
  if (input.baseBlob === undefined || input.baseBlob === null) return undefined;
  if (typeof input.baseBlob !== 'string' || !/^[0-9a-f]{40}$/.test(input.baseBlob)) throw error(400, 'bad_data');
  return input.baseBlob;
}

// "Publish as a new post": the person saw that the post this draft was started from is gone from the site and chose to
// put the draft out again at its slug. Only `true` counts; anything else but absence is 400 bad_data.
function asNewOf(input) {
  if (input.asNew === undefined || input.asNew === null) return false;
  if (input.asNew !== true) throw error(400, 'bad_data');
  return true;
}

/**
 * The dates a publish writes (owner, 2026-12-24): the day Publish is pressed, never the day the draft was written and never what
 * the draft says. `live`: the front matter of the post as the site has it (also one that was taken off for a while), or null for
 * a new post. `day`: today in Dar es Salaam.
 * New post: its date is today. A post published again: its first date stays and it is updated today, which the site shows as
 * "Updated <day>" (nothing when that is its first day). A first date that is missing, unreadable or still ahead is today.
 */
export function publishDates(live, day) {
  const first = typeof live?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(live.date) && live.date <= day ? live.date : day;
  return first < day ? { date: first, updated: day } : { date: day };
}

// What takes a post off the site (unpublishRoute): never part of a post that is being published, or it would stay off.
const OFF_KEYS = ['draft', ...NOTICE_KEYS];

// One publish try against the current head. Returns { commit, url, slug, authorId, authorName } or THROWS a ready Response or HeadMoved.
// ack: the live blob the person accepted after a 409 live_changed; when it is the live file now, it becomes the draft's
// base (kept, so a later try that fails for another reason does not show the same conflict again).
// asNew: the person chose "Publish as a new post" after a 409 with live: null; honoured only while the live file is
// really absent (then the draft becomes a new-post draft, kept, and every new-post check below applies).
async function publishOnce(env, user, row, reason, ack, asNew = false) {
  const c = await site(() => catalog(env));
  const draftData = JSON.parse(row.data_json);
  // the dates and the "off the site" marks are decided here at publish, so what the draft holds for them is not even checked
  const written = { ...draftData };
  for (const k of ['date', 'updated', ...OFF_KEYS]) delete written[k];
  const body = row.body;

  // 1. the live post is still the one the draft started from (or the one the person accepted)
  if (row.live_slug) {
    const liveOid = c.postFiles.get(row.live_slug) ?? null;
    if (asNew && liveOid === null) {
      await env.DB.prepare('UPDATE drafts SET live_slug = NULL, base_blob = NULL WHERE id = ?').bind(row.id).run();
      row.live_slug = null;
      row.base_blob = null;
    }
  }
  if (row.live_slug) {
    const liveOid = c.postFiles.get(row.live_slug) ?? null;
    if (ack && liveOid === ack && row.base_blob !== ack) {
      await env.DB.prepare('UPDATE drafts SET base_blob = ? WHERE id = ?').bind(ack, row.id).run();
      row.base_blob = ack;
    }
    if (liveOid !== row.base_blob) {
      const live = liveOid ? await liveAt(env, c, row.live_slug) : null;
      throw json({
        error: 'live_changed',
        live: live ? { data: withoutNotice(live.data), body: live.body, oid: live.oid } : null,
        draft: { data: draftData, body },
      }, 409);
    }
  }

  const draftOwner = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(row.author_id).first();
  // as every save checked it (known keys, strings, lists, booleans, hidden characters, links; never app:); the draft's AUTHOR
  // decides who may feature it, whoever presses Publish
  checkData(written, { role: draftOwner?.role ?? null });

  // 2. the slug
  const slug = row.slug;
  if (!slug || !SLUG_RE.test(slug)) throw invalid(['Slug is required.'], { slug: 'Slug is required.' });
  if (isWindowsReserved(slug)) throw invalid(['That slug is not available.'], { slug: 'That slug is not available.' });
  if (APP_SLUG_RE.test(slug)) {
    throw invalid(['Results and past papers pages are made by the site.'], { slug: 'Results and past papers pages are made by the site.' });
  }
  if (slug !== row.live_slug && c.postFiles.has(slug)) throw slugUsed();
  const otherDraft = await env.DB.prepare("SELECT 1 FROM drafts WHERE slug = ? AND id != ? AND status IN ('draft', 'publishing') LIMIT 1")
    .bind(slug, row.id).first();
  if (otherDraft) throw slugUsed();
  const index = await site(() => postIndex(env, c));
  const aliasOwner = new Map(); // alias -> slug of the post that lists it
  const pictureOwner = new Map(); // picture path -> slug of a post that uses it
  for (const [s, e] of index) {
    for (const a of e.a) if (!aliasOwner.has(a)) aliasOwner.set(a, s);
    if (s !== row.live_slug) for (const pp of e.p) if (!pictureOwner.has(pp)) pictureOwner.set(pp, s);
  }
  // a picture this post's own live version already uses stays allowed, even when another post shares it (two such
  // pairs exist on the site from before the CMS)
  if (row.live_slug) for (const pp of index.get(row.live_slug)?.p ?? []) pictureOwner.delete(pp);
  const owner = aliasOwner.get(slug);
  if (owner !== undefined && owner !== row.live_slug) throw slugUsed();

  // 3. the file as it will be written
  const livePost = row.live_slug ? await liveAt(env, c, row.live_slug) : null;
  const data = { ...written, ...publishDates(livePost?.data ?? null, eatDay(Date.now())) };
  const renamed = Boolean(row.live_slug) && slug !== row.live_slug;
  const typed = listOf(data.aliases);
  const reserved = new Set(RESERVED_ALIASES);
  for (const cat of Array.isArray(c.categories) ? c.categories : []) {
    if (typeof cat?.slug === 'string') reserved.add(cat.slug);
    for (const l of Array.isArray(cat?.labels) ? cat.labels : []) {
      if (typeof l?.slug === 'string') reserved.add(l.slug);
      for (const sec of Array.isArray(l?.sections) ? l.sections : []) if (typeof sec?.slug === 'string') reserved.add(sec.slug);
    }
  }
  if (typed.length > 10 || typed.some((a) => a === slug || !SLUG_RE.test(a) || reserved.has(a) || isWindowsReserved(a))) throw aliasInvalid();
  const aliases = [...new Set([...typed, ...(renamed ? [row.live_slug] : [])])].filter((a) => a !== slug);
  if (aliases.length) data.aliases = aliases;
  else delete data.aliases;
  // every alias (also the old slug of a rename) is an address only this post may hold
  const draftSlugs = new Set((await env.DB.prepare("SELECT slug FROM drafts WHERE id != ? AND slug != '' AND status IN ('draft', 'publishing')")
    .bind(row.id).all()).results.map((r) => r.slug));
  for (const a of aliases) {
    const holder = aliasOwner.get(a);
    if (APP_SLUG_RE.test(a) || draftSlugs.has(a)
      || (c.postFiles.has(a) && a !== row.live_slug) || (holder !== undefined && holder !== row.live_slug)) throw aliasUsed();
  }
  const author = await publishedAuthor(env, row, data);
  // a named author is an active team member, and a publisher's draft goes out only under the publisher's own name
  if (typeof draftData.author === 'string' && draftData.author.trim()) {
    if (!author.user) throw invalid(['Author must be a team member.'], { author: 'Author must be a team member.' });
    if (draftOwner?.role === 'publisher' && author.user.id !== draftOwner.id) {
      throw invalid(['A publisher can only publish under their own name.'], { author: 'A publisher can only publish under their own name.' });
    }
  }
  if (author.name) data.author = author.name;
  const authorUser = author.user;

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

  // one picture never goes on two posts: the picture fields, and every draft picture (by name or by identical bytes)
  for (const k of PICTURE_FIELDS) {
    if (data[k] && pictureOwner.has(local(data[k]))) throw pictureTaken(k);
  }
  // a picture field names one of this draft's uploads, a site picture no other post uses (pictureTaken above), or the value the live post already had
  const liveData = livePost?.data ?? {};
  for (const k of PICTURE_FIELDS) {
    const v = data[k];
    if (v === undefined || v === '') continue;
    const bad = (why) => invalid([`${k} ${why}`], { [k]: `Picture ${why}` });
    if (typeof v !== 'string' || !PICTURE_PATH_RE.test(v) || pathReserved(v)) throw bad('must be a WebP file in assets/.');
    const m = /^assets\/posts\/([^/]+)$/.exec(v);
    if (m && (media.has(m[1]) || c.assetNames.has(m[1]))) continue; // an upload of this draft, or a site picture no other post uses (checked above)
    if (row.live_slug && liveData[k] === v) continue;
    throw bad('must be one uploaded to this post.');
  }
  const uploads = new Map(); // name -> bytes of the draft pictures the post refers to
  for (const name of [...refs].sort()) {
    if (!media.has(name)) continue;
    const obj = await env.MEDIA.get(`drafts/${row.id}/${name}`);
    if (!obj) throw invalid([`picture not found: assets/posts/${name}`]);
    const bytes = new Uint8Array(await obj.arrayBuffer());
    const oid = await blobOid(bytes);
    const twins = [...c.assetOids].filter(([n, o]) => o === oid || n === name).map(([n]) => `assets/posts/${n}`);
    if (pictureOwner.has(`assets/posts/${name}`) || twins.some((t) => pictureOwner.has(t))) throw pictureTaken('image');
    uploads.set(name, { bytes, oid });
  }

  // 4b. the post's own video files (assets/video/<name>.webm|mp4|vtt): an upload of this draft, or a file already on the site
  const videos = new Map(); // name -> bytes of the draft videos the post refers to
  for (const name of [...videoRefs(body)].sort()) {
    const path = `assets/video/${name}`;
    if (media.has(name)) {
      const obj = await env.MEDIA.get(`drafts/${row.id}/${name}`);
      if (!obj) throw invalid([`video not found: ${path}`]);
      const bytes = new Uint8Array(await obj.arrayBuffer());
      if (!checkMedia(name.slice(name.lastIndexOf('.') + 1), bytes).ok) throw invalid([`video file is not valid: ${path}`]);
      const f = await site(() => gh(env).file(path, c.headOid));
      if (f && f.oid !== (await blobOid(bytes))) throw json({ error: 'picture_exists', name }, 409);
      if (!f) videos.set(name, bytes);
    } else if (!(await site(() => gh(env).file(path, c.headOid)))) {
      throw invalid([`video not found: ${path}`]);
    }
  }

  // 5. site.config.json (the author's entry) and the author's photo
  const additions = [];
  let config = c.config;
  let photo = null;
  if (authorUser && parseProfile(authorUser.profile_json)?.slug) {
    const entry = authorEntry(authorUser);
    let merged = { text: c.configText, photo: null };
    try {
      merged = resolveAuthor(c.configText, entry, authorUser.author_slug, { keepPhoto: !entry.photo });
    } catch { /* a config without an authors list is left alone; checkAuthor warns below */ }
    if (merged.text !== c.configText) {
      additions.push(textAddition('site.config.json', merged.text));
      config = JSON.parse(merged.text);
    }
    if (entry.photo && merged.photo && authorUser.photo_key) photo = { path: merged.photo, key: authorUser.photo_key };
  }

  // 6. warnings need a reason
  const warnings = [...checked.warnings];
  const aw = checkAuthor(data.author, config);
  if (aw) warnings.push(aw);
  warnings.push(...lintPost(lintable(data, body, { isHtml: false, localize })));
  if (warnings.length && [...reason].length < REASON_MIN) throw json({ error: 'reason_needed', warnings: warnings.map((w) => safeText(w)) }, 422);

  // 7. pictures: the draft's, never over a different file of the same name
  for (const [name, { bytes, oid }] of uploads) {
    const live = c.assetOids.get(name);
    if (live !== undefined && live !== oid) throw json({ error: 'picture_exists', name }, 409);
    if (live === undefined) additions.push({ path: `assets/posts/${name}`, contents: b64(bytes) });
  }
  for (const [name, bytes] of videos) additions.push({ path: `assets/video/${name}`, contents: b64(bytes) });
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
  const deletions = [];
  const files = {};
  if (renamed) {
    if (!livePost) throw error(409, 'try_again');
    deletions.push(`content/posts/${row.live_slug}.md`);
    files[`content/posts/${row.live_slug}.md`] = livePost.text;
  }
  // remembered before the commit: if the Worker stops after GitHub took it, the next try only marks the draft published
  await env.DB.prepare('UPDATE drafts SET pending_blob = ? WHERE id = ?').bind(await blobOid(enc.encode(text)), row.id).run();
  const commit = await guardedCommit(env, c, message('Publish', data.title, user, reason), additions, deletions, files);
  const url = `${env.SITE_ORIGIN}/post/${checked.cat.slug}/${checked.label ? `${checked.label.slug}/` : ''}${slug}/`;
  return { commit, url, slug, authorId: authorUser?.id ?? null, authorName: author.name };
}

// { commit, url, slug } when content/posts/<slug>.md at the head is the pending_blob written just before an earlier
// commit of this draft, else null. commit is then the current head (it contains that commit).
async function alreadyCommitted(env, row) {
  if (!row.pending_blob || !row.slug) return null;
  const c = await site(() => catalog(env));
  if (c.postFiles.get(row.slug) !== row.pending_blob) return null;
  const data = JSON.parse(row.data_json);
  const cat = typeof data.category === 'string' ? data.category : '';
  const label = typeof data.label === 'string' && data.label ? `${data.label}/` : '';
  const author = await publishedAuthor(env, row, data);
  return {
    commit: c.headOid, url: `${env.SITE_ORIGIN}/post/${cat}/${label}${row.slug}/`, slug: row.slug, recovered: true,
    authorId: author.user?.id ?? null, authorName: author.name,
  };
}

// POST /v1/drafts/:id/publish {reason?, baseBlob?, asNew?} -> {commit, url}. Owner and admin only. asNew: true = put the
// draft out as a new post when the post it came from is gone (see asNewOf). baseBlob: the live
// version's blob id from a 409 live_changed the person chose to publish over.
// 404 not_found; 409 already_published / busy (another publish of it is running) / not_open; 422 invalid {errors};
// 422 reason_needed {warnings}; 409 live_changed {live, draft}; 409 picture_exists {name}; 409 try_again.
export async function publishRoute(request, m, env) {
  const { user } = await requireSession(env, request, { roles: PRIVILEGED });
  await limit(env, user, 'publish');
  const input = await optionalJson(request);
  // the rev the reviewer saw (GET /v1/drafts/:id): required, so a draft changed after the review is never published
  if (!Number.isSafeInteger(input.rev) || input.rev < 1) throw error(400, 'bad_data');
  const reason = reasonOf(input);
  const ack = baseOf(input);
  const asNew = asNewOf(input);
  const id = m[1];
  const now = Date.now();
  const before = await env.DB.prepare('SELECT status, updated_at FROM drafts WHERE id = ?').bind(id).first();
  if (!before) return error(404, 'not_found');
  // the claim checks the rev itself: a save between the reviewer's read and this statement cannot slip through
  const claim = await env.DB.prepare(`UPDATE drafts SET status = 'publishing', updated_at = ?
    WHERE id = ? AND rev = ? AND (status = 'draft' OR (status = 'publishing' AND updated_at < ?))`).bind(now, id, input.rev, now - STALE_CLAIM_MS).run();
  if (!claim.meta?.changes) {
    const now2 = await env.DB.prepare('SELECT status, rev FROM drafts WHERE id = ?').bind(id).first();
    if (now2?.status === 'published') return error(409, 'already_published');
    if (now2?.status === 'publishing') return error(409, 'busy');
    if (now2?.status === 'draft' && now2.rev !== input.rev) return json({ error: 'draft_changed', rev: now2.rev }, 409);
    return error(409, 'not_open');
  }
  const row = await env.DB.prepare('SELECT * FROM drafts WHERE id = ?').bind(id).first();
  let done = null;
  try {
    // a stale claim taken over: if the head already holds exactly the file that publish was about to write, the commit
    // went through and only the bookkeeping was lost; mark the draft published, make no second commit
    if (before.status === 'publishing') done = await alreadyCommitted(env, row);
    if (!done) done = await withRetry(() => publishOnce(env, user, row, reason, ack, asNew));
  } finally {
    if (!done) {
      await env.DB.prepare("UPDATE drafts SET status = 'draft', updated_at = ? WHERE id = ? AND status = 'publishing'")
        .bind(before.updated_at, id).run();
    }
  }
  // published_author_id: the stats routes' publisher scope (by id, never by name); published_author: display only
  await env.DB.prepare("UPDATE drafts SET status = 'published', commit_oid = ?, updated_at = ?, published_author_id = ?, published_author = ? WHERE id = ?")
    .bind(done.commit, Date.now(), done.authorId ?? null, done.authorName ?? null, id).run();
  const detail = { commit: done.commit, slug: done.slug };
  if (reason) detail.reason = reason;
  if (done.recovered) detail.recovered = true;
  await audit(env, user.id, 'post.published', `post:${done.slug}`, detail);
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

// What an unpublish tells visitors: 'updating' and 'review' leave a notice page at the old address (the build writes it from
// the three front matter keys below), 'removed' leaves nothing (the old address answers 404, as before this existed).
export const UNPUBLISH_MODES = ['updating', 'review', 'removed'];
const NOTE_MAX = 140;
const HIDDEN_NOTE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

// {mode, note} from an unpublish request body. THROWS 400 bad_data / 422 invalid.
function unpublishOf(input) {
  const mode = input.mode === undefined || input.mode === null ? 'removed' : input.mode;
  if (typeof mode !== 'string' || !UNPUBLISH_MODES.includes(mode)) throw error(400, 'bad_data');
  if (input.note === undefined || input.note === null || input.note === '') return { mode, note: '' };
  if (typeof input.note !== 'string' || HIDDEN_NOTE.test(input.note.replace(/\s/g, ' '))) throw error(400, 'bad_data');
  const note = input.note.replace(/\s+/g, ' ').trim();
  if (/[<>]/.test(note)) throw invalid(['Note cannot hold < or >.'], { note: 'Note cannot hold < or >.' });
  if ([...note].length > NOTE_MAX) throw invalid(['Note is too long.'], { note: `Note can have at most ${NOTE_MAX} characters.` });
  return { mode, note };
}

// The file with "draft: true" in its front matter and every other byte as it was, or null when there is no front matter (plus the notice keys of `marks`, see above).
export function withDraftTrue(text, marks = null) {
  const m = /^(﻿?---[ \t]*(\r?\n))([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/.exec(text);
  if (!m) return null;
  const nl = m[2];
  let fm = m[3];
  if (/^[ \t]*draft[ \t]*:.*$/m.test(fm)) fm = fm.replace(/^[ \t]*draft[ \t]*:.*$/m, 'draft: true');
  else fm = `${fm}${nl}draft: true`;
  fm = fm.replace(/^[ \t]*unpublished(?:Note|At)?[ \t]*:.*(?:\r?\n|$)/gm, '').replace(/(?:\r?\n)+$/, '');
  if (marks && marks.mode !== 'removed') {
    fm += `${nl}unpublished: ${marks.mode}`;
    if (marks.note) fm += `${nl}unpublishedNote: '${marks.note.replace(/'/g, "''")}'`;
    fm += `${nl}unpublishedAt: ${marks.at}`;
  }
  return m[1] + fm + m[4] + text.slice(m[0].length);
}

// POST /v1/posts/:slug/unpublish {reason?} -> {commit}. Sets draft: true (the build leaves the post out).
// 404 not_found; 403 read_only; 409 not_live when it is already a draft; 409 try_again.
export async function unpublishRoute(request, m, env) {
  const { user } = await requireSession(env, request, { roles: PRIVILEGED });
  await limit(env, user, 'publish');
  const input = await optionalJson(request);
  const reason = reasonOf(input);
  const marks = { ...unpublishOf(input), at: eatDay(Date.now()) };
  const slug = m[1];
  const commit = await withRetry(async () => {
    const c = await site(() => catalog(env));
    const live = await changeable(env, c, slug);
    if (live.data.draft === true) throw error(409, 'not_live');
    const text = withDraftTrue(live.text, marks);
    if (text === null || parseFrontMatter(text).data.draft !== true || parseFrontMatter(text).body !== live.body) throw error(422, 'blocked');
    const title = typeof live.data.title === 'string' && live.data.title ? live.data.title : slug;
    const path = `content/posts/${slug}.md`;
    return guardedCommit(env, c, message('Unpublish', title, user, reason), [textAddition(path, text)], [], { [path]: live.text });
  });
  await audit(env, user.id, 'post.unpublished', `post:${slug}`, { commit, mode: marks.mode, ...(reason ? { reason } : {}) });
  return json({ commit });
}

// DELETE /v1/posts/:slug {reason?} -> {commit}. Removes the post file and the pictures that are only its own:
// a picture the post shows (picture fields or body) is deleted only when its name starts with the post's slug, it is
// on the site, no other post uses it (data/post-index.json "p"), and no open draft mentions it. When the index cannot
// be used (unreadable, or too far behind the head) every picture is kept. 404 not_found; 403 read_only; 409 try_again.
export async function deleteRoute(request, m, env) {
  const { user } = await requireSession(env, request, { roles: PRIVILEGED });
  await limit(env, user, 'publish');
  const reason = reasonOf(await optionalJson(request));
  const slug = m[1];
  let pictures = [];
  const commit = await withRetry(async () => {
    const c = await site(() => catalog(env));
    const live = await changeable(env, c, slug);
    pictures = [];
    let index = null;
    try {
      index = await postIndex(env, c);
    } catch (e) {
      if (e instanceof HeadMoved) throw e; // anything else: keep every picture
    }
    if (index) {
      const used = new Set();
      for (const [s, e] of index) if (s !== slug) for (const pp of e.p) used.add(pp);
      for (const name of [...pictureRefs(live.data, live.body)].sort()) {
        if (!(name === `${slug}.webp` || name.startsWith(`${slug}-`)) || !c.assetNames.has(name)) continue;
        if (used.has(`assets/posts/${name}`)) continue;
        const inDraft = await env.DB.prepare(`SELECT 1 FROM drafts WHERE status IN ('draft', 'publishing')
          AND (instr(data_json, ?) > 0 OR instr(body, ?) > 0) LIMIT 1`).bind(name, name).first();
        if (inDraft) continue;
        pictures.push(name);
      }
    }
    const title = typeof live.data.title === 'string' && live.data.title ? live.data.title : slug;
    const deletions = [`content/posts/${slug}.md`, ...pictures.map((n) => `assets/posts/${n}`)];
    return guardedCommit(env, c, message('Delete', title, user, reason), [], deletions, { [`content/posts/${slug}.md`]: live.text });
  });
  const detail = { commit, pictures };
  if (reason) detail.reason = reason;
  await audit(env, user.id, 'post.deleted', `post:${slug}`, detail);
  return json({ commit });
}
