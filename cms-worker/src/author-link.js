// Which author page of the website is this account? An invited person is linked by the owner's invitation (their email or
// name matches an author in site.config.json). The OWNER is not invited, so no entry matches: the first profile send then
// made a second author ("Mclean") next to the existing one ("Mclean Mbaga", the name every article carries), and the real
// author page never changed (found 2026-12-15). These two routes let the owner choose the existing page once.
//   GET /v1/me/authors -> { linked: slug | null, authors: [{ slug, name, taken }] }   (owner only)
//   PUT /v1/me/author-page { authorSlug } -> { linked, name }                          (owner only)
// A page another account holds is refused. The profile's address becomes the page's address (the site never changes an
// author's address). Linking changes nothing on the website by itself: the next profile send writes into that page.
import { json, error, readJson } from './http.js';
import { requireSession } from './session.js';
import { parseProfile } from './auth.js';
import { catalog } from './catalog.js';
import { audit } from './audit.js';

const SMALL = 1024;
const isPlain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

async function authorPages(env, user) {
  let c;
  try {
    c = await catalog(env);
  } catch {
    throw error(503, 'catalog_unavailable');
  }
  const { results } = await env.DB.prepare('SELECT author_slug FROM users WHERE author_slug IS NOT NULL AND id != ?').bind(user.id).all();
  const held = new Set(results.map((r) => r.author_slug));
  const authors = c.authors
    .filter((a) => isPlain(a) && typeof a.slug === 'string' && typeof a.name === 'string')
    .map((a) => ({ slug: a.slug, name: a.name, taken: held.has(a.slug) }));
  return authors;
}

async function owner(env, request) {
  const { user } = await requireSession(env, request);
  if (user.role !== 'owner') throw error(403, 'forbidden');
  return user;
}

export async function authorPagesRoute(request, _m, env) {
  const user = await owner(env, request);
  const authors = await authorPages(env, user);
  const mine = authors.find((a) => a.slug === user.author_slug);
  return json({ linked: mine ? mine.slug : null, authors });
}

export async function authorLinkRoute(request, _m, env) {
  const user = await owner(env, request);
  const body = await readJson(request, SMALL);
  if (!isPlain(body) || Object.keys(body).some((k) => k !== 'authorSlug') || typeof body.authorSlug !== 'string') return error(400, 'bad_request');
  const authors = await authorPages(env, user);
  const page = authors.find((a) => a.slug === body.authorSlug);
  if (!page) return json({ error: 'invalid', fields: { authorSlug: 'That author page is not on the website.' } }, 422);
  if (page.taken) return json({ error: 'invalid', fields: { authorSlug: 'Another account already uses that author page.' } }, 422);

  // the profile's address follows the page (the profile text itself is left as the person wrote it)
  const profile = parseProfile(user.profile_json);
  const next = profile ? JSON.stringify({ ...profile, slug: page.slug }) : user.profile_json ?? null;
  try {
    await env.DB.prepare('UPDATE users SET author_slug = ?, slug = ?, profile_json = ? WHERE id = ?').bind(page.slug, page.slug, next, user.id).run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e?.message))) return json({ error: 'invalid', fields: { authorSlug: 'That address is already taken by another account.' } }, 422);
    throw e;
  }
  await audit(env, user.id, 'profile.linked', `user:${user.id}`, { slug: page.slug });
  return json({ linked: page.slug, name: page.name });
}
