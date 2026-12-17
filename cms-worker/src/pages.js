// The texts of the site's own pages from the app (Phase E of docs/superpowers/specs/2026-12-15-site-sync-design.md).
//
//   GET /v1/pages          -> { pages: [{ slug, title, kind, tier, canEdit, why?, rev }], reasonMin }
//   GET /v1/pages/:slug    -> { slug, title, tier, canEdit, why?, head, body, rev, reasonMin }
//   PUT /v1/pages/:slug    { body, rev, reason?, pictures?: [{ name, bytes }] }
//                          -> { state: 'published', commit, slug } | { state: 'unchanged', slug }
//
// The registry (pages-schema.js PAGES) says what every file of content/pages/ is. A save is ONE guarded commit on main that
// replaces content/pages/<slug>.html, with the front matter block as it was (byte for byte) and the new body, plus the page
// pictures the body uses (assets/img/pages/<name>.webp, each checked by media-spec.js). guards.js checks the same rules again as
// the last line of defence. `rev` is the git blob id of the live file when the form was opened; another value is
// 409 live_changed with the live body.
// Who: owner and admin may open the list; a legal page is changed by the owner only and always needs a reason of 10+ characters;
// a status page is never changed. The server decides; the app only hides what it would refuse.
// Audit: action page.updated with the slug, the role, the length of the reason and the commit; never any text.
// Errors: 400 bad_request / bad_slug, 403 forbidden / not_editable, 404 not_found, 409 live_changed / picture_in_use / try_again,
// 422 invalid { errors, rules } / reason_needed / picture_invalid, 503 catalog_unavailable.
import { json, error, readJson } from './http.js';
import { limit } from './limits.js';
import { requireSession } from './session.js';
import { audit } from './audit.js';
import { catalog } from './catalog.js';
import { graphql } from './github.js';
import { parseFrontMatter } from '../../scripts/lib/frontmatter.mjs';
import { checkMedia } from './media-spec.js';
import { blobOid } from './drafts.js';
import {
  PAGES, PAGE_SLUGS, PAGE_SLUG, TIER_ROLES, REASON_MIN, PICTURE_DIR, LEGAL_WHY,
  pageTier, mayEditPage, pagePath, splitPage, checkPageBody, pagePicturesIn,
} from './pages-schema.js';
import { guardedCommit, site, withRetry, textAddition, message, b64 } from './publish.js';

const BODY_MAX = 1_400_000; // 200 KB of text and three pictures of 250 KB as base64
const REASON_MAX = 500;
const PICTURES_MAX = 3;

const blobsQuery = (n) => {
  const vars = Array.from({ length: n }, (_, i) => `, $e${i}: String!`).join('');
  const fields = Array.from({ length: n }, (_, i) => `f${i}: object(expression: $e${i}) { ... on Blob { oid text isBinary } }`).join(' ');
  return `query Blobs($owner: String!, $name: String!${vars}) { repository(owner: $owner, name: $name) { ${fields} } }`;
};

// The files at one commit: [{ oid, text } | null, ...] in the order of `paths`.
async function readFiles(env, headOid, paths) {
  const vars = { owner: env.GH_OWNER, name: env.GH_REPO };
  paths.forEach((p, i) => { vars[`e${i}`] = `${headOid}:${p}`; });
  const d = await graphql(env, blobsQuery(paths.length), vars);
  const repo = d?.repository;
  if (!repo) throw new Error('no repository');
  return paths.map((_p, i) => {
    const o = repo[`f${i}`];
    return o && typeof o.oid === 'string' ? { oid: o.oid, text: typeof o.text === 'string' ? o.text : null } : null;
  });
}

const reasonOf = (v) => {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw error(400, 'bad_request');
  return v.replace(/\s+/g, ' ').trim();
};

function access(slug, role) {
  const tier = pageTier(slug);
  return { tier, canEdit: mayEditPage(slug, role), why: tier === 'status' ? PAGES[slug].why : tier === 'legal' && !TIER_ROLES.legal.includes(role) ? LEGAL_WHY : undefined };
}

export async function listPagesRoute(request, _m, env) {
  const { user } = await requireSession(env, request, { roles: ['owner', 'admin'] });
  await limit(env, user, 'publish');
  const c = await site(() => catalog(env));
  const files = await site(() => readFiles(env, c.headOid, PAGE_SLUGS.map(pagePath)));
  const pages = [];
  PAGE_SLUGS.forEach((slug, i) => {
    const f = files[i];
    if (!f || f.text === null) return; // a registry entry whose file is gone is not listed
    const { data } = parseFrontMatter(f.text);
    const a = access(slug, user.role);
    pages.push({ slug, title: String(data.title ?? slug), kind: String(data.kind ?? ''), tier: a.tier, canEdit: a.canEdit, ...(a.why ? { why: a.why } : {}), rev: f.oid });
  });
  return json({ pages, reasonMin: REASON_MIN });
}

export async function getPageRoute(request, m, env) {
  const slug = m[1];
  const { user } = await requireSession(env, request, { roles: ['owner', 'admin'] });
  if (!PAGE_SLUG.test(slug) || pageTier(slug) === null) return error(404, 'not_found');
  const a = access(slug, user.role);
  if (a.tier === 'status') return error(403, 'not_editable');
  await limit(env, user, 'publish');
  const c = await site(() => catalog(env));
  const [f] = await site(() => readFiles(env, c.headOid, [pagePath(slug)]));
  const parts = f && f.text !== null ? splitPage(f.text) : null;
  if (!parts) return error(404, 'not_found');
  const { data } = parseFrontMatter(f.text);
  return json({ slug, title: String(data.title ?? slug), tier: a.tier, canEdit: a.canEdit, ...(a.why ? { why: a.why } : {}), head: parts.head, body: parts.body, rev: f.oid, reasonMin: REASON_MIN });
}

function decodePicture(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  if (typeof p.name !== 'string' || !new RegExp(`^[a-z0-9]+(?:-[a-z0-9]+)*\\.webp$`).test(p.name) || p.name.length > 80) return null;
  if (typeof p.bytes !== 'string' || p.bytes.length > 400_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(p.bytes)) return null;
  try {
    return { name: p.name, bytes: Uint8Array.from(atob(p.bytes), (ch) => ch.charCodeAt(0)) };
  } catch {
    return null;
  }
}

async function attempt(env, user, slug, input, reason) {
  const c = await site(() => catalog(env));
  const path = pagePath(slug);
  const [f] = await site(() => readFiles(env, c.headOid, [path]));
  const live = f && f.text !== null ? splitPage(f.text) : null;
  if (!f || !live) throw error(404, 'not_found');
  if (input.rev !== f.oid) return { conflict: { body: live.body, rev: f.oid } };

  const checked = checkPageBody(live.body, input.body);
  if (!checked.ok) return { invalid: checked.errors };

  // pictures: each is a real WebP the body uses, and no name is taken by a different picture
  const used = new Set(pagePicturesIn(input.body));
  const additions = [];
  for (const p of input.pictures) {
    const bad = (why) => ({ pictureBad: why });
    if (!used.has(p.name)) return bad(`The picture ${p.name} is not used in the text.`);
    const ok = checkMedia('page', p.bytes);
    if (!ok.ok) return bad(`The picture ${p.name} cannot be used (${ok.error}).`);
    const target = `${PICTURE_DIR}/${p.name}`;
    const [now] = await site(() => readFiles(env, c.headOid, [target])).catch(() => [null]);
    const oid = await blobOid(p.bytes);
    if (now && now.oid !== oid) return { taken: p.name };
    if (!now) additions.push({ path: target, contents: b64(p.bytes) });
  }

  if (input.body === live.body && !additions.length) return { state: 'unchanged' };
  const text = live.head + input.body;
  const all = [textAddition(path, text), ...additions];
  const { data } = parseFrontMatter(f.text);
  const commit = await guardedCommit(env, c, message('Page', String(data.title ?? slug), user, reason), all, [], { [path]: f.text });
  return { state: 'published', commit };
}

export async function putPageRoute(request, m, env) {
  const slug = m[1];
  const { user } = await requireSession(env, request, { roles: ['owner', 'admin'] });
  if (!PAGE_SLUG.test(slug) || pageTier(slug) === null) return error(404, 'not_found');
  if (pageTier(slug) === 'status') return error(403, 'not_editable');
  if (!mayEditPage(slug, user.role)) return error(403, 'forbidden');
  const b = await readJson(request, BODY_MAX);
  if (typeof b.body !== 'string' || typeof b.rev !== 'string' || b.rev.length > 64) return error(400, 'bad_request');
  if (b.pictures !== undefined && (!Array.isArray(b.pictures) || b.pictures.length > PICTURES_MAX)) return error(400, 'bad_request');
  const pictures = [];
  for (const p of b.pictures ?? []) {
    const d = decodePicture(p);
    if (!d) return error(400, 'bad_request');
    pictures.push(d);
  }
  const reason = reasonOf(b.reason);
  if ([...reason].length > REASON_MAX) return json({ error: 'invalid', errors: ['Reason is too long.'], fields: { reason: 'Reason is too long.' } }, 422);
  if (pageTier(slug) === 'legal' && [...reason].length < REASON_MIN) return json({ error: 'reason_needed', min: REASON_MIN }, 422);
  await limit(env, user, 'publish');
  const out = await withRetry(() => attempt(env, user, slug, { body: b.body, rev: b.rev, pictures }, reason));
  if (out.conflict) return json({ error: 'live_changed', live: out.conflict }, 409);
  if (out.invalid) return json({ error: 'invalid', errors: out.invalid.map((e) => e.message), rules: out.invalid.map((e) => e.rule) }, 422);
  if (out.pictureBad) return json({ error: 'picture_invalid', message: out.pictureBad }, 422);
  if (out.taken) return json({ error: 'picture_in_use', name: out.taken }, 409);
  if (out.state === 'published') {
    await audit(env, user.id, 'page.updated', `page:${slug}`, { slug, role: user.role, reasonLength: [...reason].length, commit: out.commit });
  }
  return json(out.state === 'published' ? { state: 'published', commit: out.commit, slug } : { state: 'unchanged', slug });
}
