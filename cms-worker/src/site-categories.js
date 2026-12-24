// Categories and labels from the app: the settings group "categories" (answered through site-settings.js, so it speaks exactly
// like every other group).
//
//   GET /v1/site/settings                 -> groups.categories = { label, values: { categories: [...] }, rev, stepUp: false, limits, counts }
//   PUT /v1/site/settings/categories      { values: { categories: [...] }, rev }
//        -> { state: 'published', commit, group: 'categories', added: [{ category, slug, name }] } | { state: 'unchanged', group }
//
// The file is content/categories.json. What changes, and what never does, is said in categories-schema.js: the description of a
// category, label or section, the short menu name of an entry that has one, and a new label at the end of a category (its
// address made from its name by the site's own rule). A save is ONE guarded commit on main holding that one file, written in
// the file's own text (every other byte as it was); guards.js checks the commit again, and takes this kind of change from this
// route alone. A label with no article is not shown on the site until its first article (site.config.json "showEmptyTopics":
// false); it is offered in the editor as soon as the commit is made.
// Who: owner and admin. Errors: 400 bad_request, 403 forbidden, 409 live_changed { live, rev } / try_again,
// 422 invalid { fields } / blocked, 503 catalog_unavailable.
import { json, error } from './http.js';
import { audit } from './audit.js';
import { catalog, liveAliases } from './catalog.js';
import { sha256Hex } from './crypto.js';
import { applyCategoryEdits } from './guards.js';
import { RESERVED_ALIASES } from './drafts.js';
import { CATEGORY_LIMITS, readCategories, checkCategories } from './categories-schema.js';
import { guardedCommit, site, withRetry, textAddition, message } from './publish.js';

export const CATEGORIES_GROUP = 'categories';
export const CATEGORIES_LABEL = 'Categories and labels';
export const CATEGORIES_ROLES = Object.freeze(['owner', 'admin']);
const FILE = 'content/categories.json';

const revOf = (values) => sha256Hex(JSON.stringify(values)).then((h) => h.slice(0, 32));

// Live articles by address ("educational", "educational/study-tips"), from the deployed search index (it names a post's category
// and label). An address that is not there has none yet, so its page is not shown.
function countsOf(c) {
  const counts = {};
  const list = Array.isArray(c.categories) ? c.categories : [];
  for (const t of c.titles.values()) {
    const cat = list.find((x) => x && x.name === t.c);
    if (!cat || typeof cat.slug !== 'string') continue;
    counts[cat.slug] = (counts[cat.slug] ?? 0) + 1;
    const label = Array.isArray(cat.labels) ? cat.labels.find((x) => x && x.name === t.l) : null;
    if (label && typeof label.slug === 'string') counts[`${cat.slug}/${label.slug}`] = (counts[`${cat.slug}/${label.slug}`] ?? 0) + 1;
  }
  return counts;
}

/** The group as GET /v1/site/settings shows it. */
export async function categoriesView(c) {
  const values = readCategories(c.categories);
  return { label: CATEGORIES_LABEL, values, rev: await revOf(values), stepUp: false, limits: CATEGORY_LIMITS, counts: countsOf(c) };
}

async function attempt(env, user, input, rev) {
  const c = await site(() => catalog(env));
  const now = readCategories(c.categories);
  const live = await revOf(now);
  if (rev !== live) return { conflict: now, rev: live };
  // an address a new label may not take: the site's own folders and pages, and every live post and its old addresses
  const taken = new Set(c.postFiles.keys());
  for (const list of (await liveAliases(env, c)).values()) for (const a of list) taken.add(a);
  const { texts, labels, fields } = checkCategories(input, c.categories, { reserved: RESERVED_ALIASES, taken });
  if (Object.keys(fields).length) return { invalid: fields };
  if (!texts.length && !labels.length) return { state: 'unchanged' };
  let text;
  try {
    text = applyCategoryEdits(c.categoriesText, { texts, labels });
  } catch {
    throw error(503, 'catalog_unavailable');
  }
  const commit = await guardedCommit(env, c, message('Settings', CATEGORIES_LABEL, user, ''), [textAddition(FILE, text)], [], {}, { categoriesEdit: true });
  return { state: 'published', commit, texts: texts.length, added: labels.map((l) => ({ category: l.category, slug: l.entry.slug, name: l.entry.name })) };
}

/** PUT /v1/site/settings/categories, after site-settings.js checked the session, the role, the body's shape and the budget. */
export async function putCategories(env, user, values, rev) {
  const out = await withRetry(() => attempt(env, user, values, rev));
  if (out.conflict) return json({ error: 'live_changed', live: out.conflict, rev: out.rev }, 409);
  if (out.invalid) return json({ error: 'invalid', fields: out.invalid }, 422);
  if (out.state !== 'published') return json({ state: 'unchanged', group: CATEGORIES_GROUP });
  // ids and counts only: never a text
  await audit(env, user.id, 'site.settings', `settings:${CATEGORIES_GROUP}`, {
    group: CATEGORIES_GROUP, texts: out.texts, labels: out.added.map((a) => `${a.category}/${a.slug}`), commit: out.commit,
  });
  return json({ state: 'published', commit: out.commit, group: CATEGORIES_GROUP, added: out.added });
}
