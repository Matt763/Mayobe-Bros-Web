// "Send my profile to the website": POST /v1/me/site. Saving a profile (PUT /v1/me/profile, PUT /v1/me/photo) keeps it on
// this server only; this route is what puts the person's author entry and picture on the live site, in ONE commit on
// main made like a post's (guardChange, expectedHeadOid, one retry when the head moved). The app calls it right after a
// save, and again whenever the person presses "Send to the website" (a failed send never loses the saved profile).
//
// Who: an owner or admin sends at once when their author page already exists (they are linked to a site author), they
// have published a post, or they are the owner. A publisher's details wait for the first post an admin publishes for
// them (publish.js writes the entry then), so a route answer of { state: 'waits' } is not an error.
// What: site.config.json "authors" (the person's entry only, every other byte as it was), and assets/img/authors/<slug>.webp
// when the picture on the server differs from the one on the site. A person with no picture of their own keeps the one
// the site has (the app cannot remove a picture, so nothing here removes one either).
// Answers: { state: 'published', commit } | { state: 'unchanged' } | { state: 'waits', why }.
// 409 no_profile, 409 try_again (the head moved twice), 422 blocked, 503 catalog_unavailable.
import { DEFAULT_SITE, maySite } from './sites.js';
import { json, error } from './http.js';
import { limit } from './limits.js';
import { requireSession } from './session.js';
import { audit } from './audit.js';
import { catalog } from './catalog.js';
import { gh } from './github.js';
import { authorEntry } from './profile.js';
import { parseProfile } from './auth.js';
import { blobOid } from './drafts.js';
import { resolveAuthor } from './guards.js';
import { guardedCommit, site, withRetry, textAddition, b64, message } from './publish.js';

const PRIVILEGED = ['owner', 'admin'];

// Is this person's author page (or their right to have one) already part of the site?
async function mayPublishNow(env, user, c) {
  if (user.role === 'owner') return true;
  if (user.author_slug && c.authors.some((a) => a && a.slug === user.author_slug)) return true;
  const posted = await env.DB.prepare("SELECT 1 FROM drafts WHERE published_author_id = ? AND status = 'published' LIMIT 1").bind(user.id).first();
  return Boolean(posted);
}

async function attempt(env, user, profile) {
  const c = await site(() => catalog(env));
  if (!(await mayPublishNow(env, user, c))) return { state: 'waits', why: 'no_page_yet' };

  const entry = authorEntry(user);
  let merged;
  try {
    merged = resolveAuthor(c.configText, entry, user.author_slug, { keepPhoto: !entry.photo });
  } catch {
    throw error(503, 'catalog_unavailable'); // a site.config.json without an authors list cannot take an entry
  }
  const additions = [];
  if (merged.text !== c.configText) additions.push(textAddition('site.config.json', merged.text));

  // the picture: only the person's own, and only when it differs from the one the head already holds
  if (entry.photo && merged.photo && user.photo_key) {
    const obj = await env.MEDIA.get(user.photo_key);
    if (obj) {
      const bytes = new Uint8Array(await obj.arrayBuffer());
      const live = await site(() => gh(env).file(merged.photo, c.headOid));
      if (!live || live.oid !== (await blobOid(bytes))) additions.push({ path: merged.photo, contents: b64(bytes) });
    }
  }
  if (!additions.length) return { state: 'unchanged', slug: merged.slug };

  const commit = await guardedCommit(env, c, message('Profile', profile.name, user, ''), additions, []);
  return { state: 'published', commit, slug: merged.slug };
}

export async function siteSyncRoute(request, _m, env) {
  const { user } = await requireSession(env, request);
  const profile = parseProfile(user.profile_json);
  if (!profile?.slug || typeof profile.name !== 'string') return error(409, 'no_profile');
  if (!PRIVILEGED.includes(user.role)) return json({ state: 'waits', why: 'publisher' });
  // the author page is the first website's: nothing is written there for someone who does not work on it
  if (!maySite(user, DEFAULT_SITE)) return json({ state: 'waits', why: 'no_page_yet' });
  await limit(env, user, 'publish');
  const out = await withRetry(() => attempt(env, user, profile));
  if (out.state === 'published') await audit(env, user.id, 'profile.published', `user:${user.id}`, { commit: out.commit });
  return json(out);
}
